import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"

import { makeApiRoutes } from "../../erp/runtime/api/mod.ts"
import {
  AuthorizationCapabilities,
  EmergencyAction,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { issuerAt, publishIssuer } from "../support/oidc-issuer.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const issuer = issuerAt("login.example.test")

const HttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

const decodeActions = Schema.decodeUnknownEffect(Schema.Array(EmergencyAction))

// ADR-0245.
it.live.skipIf(databaseUrl === undefined)(
  "keeps each request that a person makes with emergency access, without what they searched for",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { roles, emergencies, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "helper",
        ])

        const admin = as(people.admin)
        yield* allow(people.admin, Object.values(AuthorizationCapabilities))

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

        const send = Effect.fnUntraced(function* (sub: keyof typeof people, path: string) {
          yield* Effect.promise(
            () => client`insert into identity.external_subject_mappings
              (issuer, subject, user_account_id)
              values (${issuer.issuerUrl}, ${sub}, ${people[sub]}) on conflict do nothing`,
          )
          const token = yield* signToken({ sub })

          return yield* Effect.promise(() =>
            handler(
              new Request(`http://localhost${path}`, {
                headers: { authorization: `Bearer ${token}`, "x-tenant-id": tenantId },
              }),
            ),
          )
        })

        const readers = yield* roles.create({
          ...admin,
          name: "Pembaca",
          capabilities: [AuthorizationCapabilities.roleRead],
        })

        assert.strictEqual((yield* send("helper", "/roles")).status, 403)

        const { grant } = yield* emergencies.give({
          ...admin,
          roleId: readers.id,
          userAccountId: people.helper,
          hours: 1,
          reason: "Memeriksa peran",
        })

        assert.strictEqual((yield* send("helper", "/roles?search=rahasia")).status, 200)
        assert.strictEqual((yield* send("helper", "/access-policy")).status, 200)

        const listed = yield* send("admin", `/emergency-access/${grant.id}/actions`)
        const actions = yield* decodeActions(yield* Effect.promise(() => listed.json()))
        assert.deepStrictEqual(
          actions.map(({ method, path }) => [method, path]),
          [
            ["GET", "/roles"],
            ["GET", "/access-policy"],
          ],
        )
      }),
    ),
  { timeout: 120_000 },
)
