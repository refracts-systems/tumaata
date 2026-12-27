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

const normal = issuerAt("login.example.test")
const emergency = issuerAt("emergency.example.test")

const configuration: TumaataRuntimeConfiguration = {
  deploymentProfile: "entry",
  authentication: { profile: "oidc", ...normal, emergency },
}

const HttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

const SessionBody = Schema.Struct({
  memberships: Schema.Array(Schema.Struct({ tenantId: Schema.String })),
})

// ADR-0239.
it.live.skipIf(databaseUrl === undefined)(
  "sends people to the emergency issuer in an outage, and keeps them to the tenant that let them in",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, tenantId, people, allow } = yield* accessFixture(client, [
          "admin",
          "finance",
        ])

        yield* allow(people.finance, [AuthorizationCapabilities.roleRead])

        const otherId = "01980000-0000-7000-8000-000000000001"
        yield* Effect.promise(async () => {
          await client`insert into auth.tenants (id, slug) values (${otherId}, 'other')`
          await client`insert into "authorization".emergency_accounts
            (tenant_id, user_account_id, issuer, subject, reason, designated_by, accepted_at)
            values (${tenantId}, ${people.finance}, ${emergency.issuerUrl}, 'key-1', 'CFO',
              ${people.admin}, now())`
        })
        yield* authorization.addMember({ tenantId: otherId, userAccountId: people.finance })
        yield* authorization.grant({
          tenantId: otherId,
          userAccountId: people.finance,
          capability: AuthorizationCapabilities.roleRead,
        })

        const signToken = yield* publishIssuer(emergency)
        const authorizationHeader = `Bearer ${yield* signToken({ sub: "key-1" })}`

        const { handler } = yield* Effect.acquireRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              makeApiRoutes(client, configuration).pipe(Layer.provide(HttpServices)),
              { disableLogger: true },
            ),
          ),
          ({ dispose }) => Effect.promise(dispose),
        )

        const get = (path: string, tenant?: string) => {
          const request = new Request(`http://localhost${path}`, {
            headers: { authorization: authorizationHeader },
          })

          if (tenant !== undefined) request.headers.set("x-tenant-id", tenant)

          return Effect.promise(() => handler(request))
        }

        const config = yield* get("/auth/config")
        assert.include(yield* Effect.promise(() => config.text()), emergency.issuerUrl)

        const statuses = yield* Effect.forEach([tenantId, otherId, "not-an-id"], (tenant) =>
          Effect.map(get("/roles", tenant), ({ status }) => status),
        )

        assert.deepStrictEqual(statuses, [200, 401, 401])

        const session = yield* get("/auth/session")

        const body = yield* Schema.decodeUnknownEffect(SessionBody)(
          yield* Effect.promise(() => session.json()),
        )

        assert.deepStrictEqual(
          body.memberships.map((membership) => membership.tenantId),
          [tenantId],
        )
      }),
    ),
  { timeout: 120_000 },
)
