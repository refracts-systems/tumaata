import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"

import { makeApiRoutes } from "../../erp/runtime/api/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { makeKey } from "../support/application-key.ts"
import { issuerAt, publishIssuer } from "../support/oidc-issuer.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const issuer = issuerAt("applications.example.test")

const HttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

const Refusal = Schema.Struct({ code: Schema.String, capabilities: Schema.Array(Schema.String) })

// ADR-0311, beside the people of an identity provider, as the API composes them.
it.live.skipIf(databaseUrl === undefined)(
  "installs an application over HTTP and lets it in for what was approved",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, people, allow } = yield* accessFixture(client, ["admin"])

        yield* allow(people.admin, [
          AuthorizationCapabilities.tenantMembershipRead,
          AuthorizationCapabilities.capabilityGrant,
        ])
        yield* Effect.promise(
          () => client`insert into identity.external_subject_mappings
            (issuer, subject, user_account_id) values (${issuer.issuerUrl}, 'admin', ${people.admin})`,
        )

        const signToken = yield* publishIssuer(issuer)

        const { handler } = yield* Effect.acquireRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              makeApiRoutes(client, {
                deploymentProfile: "entry",
                authentication: { profile: "oidc", ...issuer },
              }).pipe(Layer.provide(HttpServices)),
              { disableLogger: true },
            ),
          ),
          ({ dispose }) => Effect.promise(dispose),
        )

        const call = (token: string, path: string, body?: Schema.Json) =>
          Effect.promise(() =>
            handler(
              new Request(`http://localhost${path}`, {
                method: body === undefined ? "GET" : "POST",
                headers: {
                  authorization: `Bearer ${token}`,
                  "x-tenant-id": tenantId,
                  "content-type": "application/json",
                },
                ...(body === undefined ? undefined : { body: JSON.stringify(body) }),
              }),
            ),
          )

        const read = <A>(schema: Schema.Decoder<A>, response: Response) =>
          Effect.flatMap(
            Effect.promise(() => response.json()),
            Schema.decodeUnknownEffect(schema),
          )

        const admin = yield* signToken({ sub: "admin" })
        const key = yield* makeKey("a")

        const approvalOf = (scope: string) => ({
          manifest: {
            id: "kurir_cepat",
            version: "1.2.0",
            name: "Kurir Cepat",
            scopes: [scope],
            keys: [key.published],
          },
          approvedScopes: [],
          legalEntityIds: null,
          reason: "Kurir untuk pengiriman",
        })

        const tooMuch = yield* call(admin, "/applications", approvalOf("settlement.payment.make"))
        assert.strictEqual(tooMuch.status, 409)

        const refusal = yield* read(Refusal, tooMuch)
        assert.strictEqual(refusal.code, "ApplicationScopeNotOffered")
        assert.deepStrictEqual(refusal.capabilities, ["settlement.payment.make"])

        const approval = approvalOf("sales.customer.read")
        const installed = yield* call(admin, "/applications", approval)
        assert.strictEqual(installed.status, 201)

        const { id } = yield* read(Schema.Struct({ id: Schema.String }), installed)
        const token = yield* key.sign(id)

        const status = (path: string, body?: Schema.Json) =>
          Effect.map(call(token, path, body), (response) => response.status)

        assert.strictEqual(yield* status("/sales/customers"), 200)
        assert.strictEqual(yield* status("/sales/quotations"), 403)
        assert.strictEqual(yield* status("/applications"), 403)
        assert.strictEqual(yield* status("/applications", approval), 403)

        const history = yield* call(admin, "/rule-changes?rule=authorization.application")
        const changes = Schema.Array(Schema.Struct({ subject: Schema.String }))
        assert.deepStrictEqual(yield* read(changes, history), [{ subject: "kurir_cepat" }])

        const removal = { reason: "Ganti kurir" }
        const removed = yield* call(admin, `/applications/${id}/removal`, removal)
        assert.strictEqual(removed.status, 204)
        assert.strictEqual(yield* status("/sales/customers"), 401)
      }).pipe(Effect.scoped),
    ),
  60_000,
)
