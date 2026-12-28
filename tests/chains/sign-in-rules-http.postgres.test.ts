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
import { omitUndefined } from "../../framework/foundation/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { issuerAt, publishIssuer } from "../support/oidc-issuer.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { publishZitadelPolicies } from "../support/zitadel-policies.ts"

const databaseUrl = process.env["DATABASE_URL"]

const issuer = issuerAt("login.example.test")

const HttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

const SignInRulesBody = Schema.Struct({
  fixedBecause: Schema.NullOr(Schema.String),
  rules: Schema.Json,
  lastChange: Schema.NullOr(Schema.Struct({ changedBy: Schema.String })),
})

// ADR-0241.
it.live.skipIf(databaseUrl === undefined)(
  "lets an administrator decide on the second factor while the deployment has one tenant",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, tenantId, people, allow } = yield* accessFixture(client, [
          "admin",
          "helper",
        ])

        yield* allow(people.admin, [AuthorizationCapabilities.signInRulesConfigure])

        for (const name of ["admin", "helper"] as const) {
          yield* Effect.promise(
            () => client`insert into identity.external_subject_mappings
              (issuer, subject, user_account_id)
              values (${issuer.issuerUrl}, ${name}, ${people[name]})`,
          )
        }

        const signToken = yield* publishIssuer(issuer)
        const zitadel = yield* publishZitadelPolicies(issuer.issuerUrl)

        const serve = (zitadelRulesKey?: string) => {
          const configuration: TumaataRuntimeConfiguration = {
            deploymentProfile: "entry",
            authentication: { profile: "oidc", ...issuer, ...omitUndefined({ zitadelRulesKey }) },
          }

          return Effect.acquireRelease(
            Effect.sync(() =>
              HttpRouter.toWebHandler(
                makeApiRoutes(client, configuration).pipe(Layer.provide(HttpServices)),
                { disableLogger: true },
              ),
            ),
            ({ dispose }) => Effect.promise(dispose),
          )
        }

        const beside = yield* serve(zitadel.key)
        const elsewhere = yield* serve()

        const send = Effect.fnUntraced(function* (
          { handler }: typeof beside,
          sub: string,
          body?: Schema.Json,
        ) {
          const token = yield* signToken({ sub })

          return yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/sign-in-rules", {
                method: body === undefined ? "GET" : "PUT",
                headers: {
                  authorization: `Bearer ${token}`,
                  "x-tenant-id": tenantId,
                  "content-type": "application/json",
                },
                body: body === undefined ? null : JSON.stringify(body),
              }),
            ),
          )
        })

        const bodyOf = (response: Response) =>
          Effect.promise(() => response.json()).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(SignInRulesBody)),
          )

        const before = {
          fixedBecause: null,
          rules: { secondFactorRequired: false, maxFailedAttempts: 10, sessionHours: 8 },
          lastChange: null,
        }

        assert.deepStrictEqual(yield* bodyOf(yield* send(beside, "admin")), before)

        // ---- On, and what the change does not name stays as it was in ZITADEL.
        const on = { secondFactorRequired: true, maxFailedAttempts: 10 }
        const changed = yield* bodyOf(yield* send(beside, "admin", on))
        assert.deepStrictEqual(changed, {
          fixedBecause: null,
          rules: { ...on, sessionHours: 8 },
          lastChange: { changedBy: people.admin },
        })
        assert.deepStrictEqual(zitadel.policies.login, {
          allowUsernamePassword: true,
          forceMfa: true,
          passwordCheckLifetime: "28800s",
        })

        // ---- Off again, and no lock at all.
        const off = { secondFactorRequired: false, maxFailedAttempts: null }
        const open = yield* bodyOf(yield* send(beside, "admin", off))
        assert.deepStrictEqual(open.rules, { ...off, sessionHours: 8 })
        assert.strictEqual((yield* send(beside, "admin", off)).status, 200)

        // ---- Not without the capability, and not to a number that locks everybody out.
        const statusOf = (body: Schema.Json, sub = "admin") =>
          Effect.map(send(beside, sub, body), ({ status }) => status)

        assert.strictEqual(yield* statusOf(on, "helper"), 403)
        assert.notStrictEqual(yield* statusOf({ ...on, maxFailedAttempts: 1 }), 200)

        // ---- A change that ZITADEL did not take is not in the record.
        const changes = Effect.promise(
          () => client`select id from "authorization".sign_in_rule_changes`,
        )

        const recorded = (yield* changes).length
        zitadel.setDown(true)
        assert.strictEqual(yield* statusOf(on), 503)
        assert.strictEqual((yield* changes).length, recorded)
        zitadel.setDown(false)

        // ---- The customer's own provider keeps its rules itself.
        const own = yield* bodyOf(yield* send(elsewhere, "admin"))
        assert.deepStrictEqual([own.fixedBecause, own.rules], ["own_provider", null])
        assert.strictEqual((yield* send(elsewhere, "admin", on)).status, 409)

        // ---- A second tenant signs in by the same rules, so neither may change them for the other.
        const otherId = "01980000-0000-7000-8000-000000000001"
        yield* Effect.promise(
          () => client`insert into auth.tenants (id, slug) values (${otherId}, 'other')`,
        )
        yield* authorization.addMember({ tenantId: otherId, userAccountId: people.helper })
        const shared = yield* bodyOf(yield* send(beside, "admin"))
        assert.strictEqual(shared.fixedBecause, "shared_with_other_tenants")
        assert.strictEqual(yield* statusOf(on), 409)
        assert.strictEqual(zitadel.policies.login["forceMfa"], undefined)
      }),
    ),
  { timeout: 120_000 },
)
