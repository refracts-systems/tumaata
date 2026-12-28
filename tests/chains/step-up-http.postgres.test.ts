import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"

import { makeApiRoutes } from "../../erp/runtime/api/mod.ts"
import type { TumaataRuntimeConfiguration } from "../../erp/runtime/config.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { issuerAt, publishIssuer } from "../support/oidc-issuer.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const issuer = issuerAt("login.example.test")

const configurationWith = (stepUpRequired: boolean): TumaataRuntimeConfiguration => ({
  deploymentProfile: "entry",
  authentication: { profile: "oidc", ...issuer },
  stepUpRequired,
})

const HttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

const decodeCode = Schema.decodeUnknownEffect(Schema.Struct({ code: Schema.String }))

// ADR-0240, ADR-0169 decision 9.
it.live.skipIf(databaseUrl === undefined)(
  "asks for a fresh sign-in with a second factor before a sensitive action, for one access token",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, people, allow } = yield* accessFixture(client, ["admin", "helper"])

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleRead,
          AuthorizationCapabilities.capabilityGrant,
        ])
        yield* Effect.promise(
          () => client`insert into identity.external_subject_mappings
            (issuer, subject, user_account_id) values (${issuer.issuerUrl}, 'admin', ${people.admin})`,
        )

        const signToken = yield* publishIssuer(issuer)

        const serve = (required: boolean) =>
          Effect.acquireRelease(
            Effect.sync(() =>
              HttpRouter.toWebHandler(
                makeApiRoutes(client, configurationWith(required)).pipe(
                  Layer.provide(HttpServices),
                ),
                { disableLogger: true },
              ),
            ),
            ({ dispose }) => Effect.promise(dispose),
          )

        const strict = yield* serve(true)
        const lenient = yield* serve(false)

        const send = (
          { handler }: typeof strict,
          token: string,
          path: string,
          body?: Schema.Json,
        ) =>
          Effect.promise(() =>
            handler(
              new Request(`http://localhost${path}`, {
                method: body === undefined ? "GET" : "POST",
                headers: {
                  authorization: `Bearer ${token}`,
                  "x-tenant-id": tenantId,
                  "content-type": "application/json",
                },
                body: body === undefined ? null : JSON.stringify(body),
              }),
            ),
          )

        const codeOf = (response: Response) =>
          Effect.promise(() => response.json()).pipe(
            Effect.flatMap(decodeCode),
            Effect.map(({ code }) => code),
          )

        const access = yield* signToken({ sub: "admin", jti: "1" })
        const otherAccess = yield* signToken({ sub: "admin", jti: "2" })

        const grant = (server: typeof strict, token: string) =>
          send(server, token, "/capabilities", {
            userAccountId: people.helper,
            capability: AuthorizationCapabilities.roleRead,
          })

        // ---- Reading goes on; the sensitive action waits for the proof.
        assert.strictEqual((yield* send(strict, access, "/roles")).status, 200)
        const refused = yield* grant(strict, access)
        assert.deepStrictEqual([refused.status, yield* codeOf(refused)], [403, "step_up_required"])

        // ---- Only a fresh sign-in of the same person with a second factor is one.
        const now = Math.floor(Date.now() / 1_000)
        const idClaims = { aud: issuer.clientId, sub: "admin", auth_time: now, amr: ["pwd", "mfa"] }

        const prove = (claims: Readonly<Record<string, Schema.Json>>) =>
          signToken({ ...idClaims, ...claims }).pipe(
            Effect.flatMap((idToken) => send(strict, access, "/auth/step-up", { idToken })),
          )

        const reasonOf = (claims: Readonly<Record<string, Schema.Json>>) =>
          Effect.flatMap(prove(claims), codeOf)

        const rejected = [
          yield* reasonOf({ amr: ["pwd"] }),
          yield* reasonOf({ auth_time: now - 301 }),
          yield* reasonOf({ auth_time: now + 3_600 }),
          yield* reasonOf({ sub: "helper" }),
          yield* reasonOf({ aud: "another-application" }),
        ]

        assert.deepStrictEqual(rejected, [
          "step_up_single_factor",
          "step_up_not_fresh",
          "step_up_not_fresh",
          "step_up_other_person",
          "InvalidExternalAssertion",
        ])
        assert.strictEqual((yield* grant(strict, access)).status, 403)

        // ---- An ID token is no access token, also when the issuer names the API in it.
        const idToken = yield* signToken({ sub: "admin", at_hash: "hash" })
        assert.strictEqual((yield* send(strict, idToken, "/roles")).status, 401)

        // ---- The proof opens the action for this access token, and for minutes.
        assert.strictEqual((yield* prove({})).status, 200)
        assert.strictEqual((yield* grant(strict, otherAccess)).status, 403)
        assert.strictEqual((yield* grant(strict, access)).status, 204)

        yield* Effect.promise(
          () =>
            client`update auth.step_ups set authenticated_at = authenticated_at - interval '5 minutes'`,
        )
        const late = yield* grant(strict, access)
        assert.deepStrictEqual([late.status, yield* codeOf(late)], [403, "step_up_required"])

        // ---- A deployment that does not require it goes on as before: the capability is there already.
        assert.strictEqual((yield* grant(lenient, access)).status, 409)
      }),
    ),
  { timeout: 120_000 },
)
