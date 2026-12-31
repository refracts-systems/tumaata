import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import type * as Schema from "effect/Schema"

import { makeApiRoutes } from "../../erp/runtime/api/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { issuerAt, publishIssuer } from "../support/oidc-issuer.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const issuer = issuerAt("login.example.test")

const HttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

// ADR-0292.
it.live.skipIf(databaseUrl === undefined)(
  "names every part of a request that it cannot take, for a signed-in caller only",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, people, allow } = yield* accessFixture(client, ["admin"])
        yield* allow(people.admin, [AuthorizationCapabilities.roleRead])
        yield* Effect.promise(
          () => client`insert into identity.external_subject_mappings
            (issuer, subject, user_account_id) values (${issuer.issuerUrl}, 'admin', ${people.admin})`,
        )

        const signToken = yield* publishIssuer(issuer)
        const access = yield* signToken({ sub: "admin", jti: "1" })

        const { handler } = yield* Effect.acquireRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              makeApiRoutes(client, {
                deploymentProfile: "entry",
                authentication: { profile: "oidc", ...issuer },
                stepUpRequired: false,
              }).pipe(Layer.provide(HttpServices)),
              { disableLogger: true },
            ),
          ),
          ({ dispose }) => Effect.promise(dispose),
        )

        const send = (path: string, body?: Schema.Json, token = access) =>
          Effect.promise(async () => {
            const response = await handler(
              new Request(`http://localhost${path}`, {
                method: body === undefined ? "GET" : "POST",
                headers: {
                  authorization: `Bearer ${token}`,
                  "x-tenant-id": tenantId,
                  "content-type": "application/json",
                },
                body: body === undefined ? null : JSON.stringify(body),
              }),
            )

            return { status: response.status, body: await response.json() }
          })

        const order: Schema.Json = {
          customerId: "not-an-id",
          lines: [
            { itemId: uuidv7(), quantity: "1", unitPrice: "10.00" },
            { itemId: uuidv7(), quantity: "-4711", unitPrice: "10.00" },
            { quantity: "1", unitPrice: "ten" },
          ],
        }

        const refused = yield* send("/sales/orders", order)
        const { _tag, ...said } = refused.body
        assert.deepStrictEqual([refused.status, _tag], [400, "ApiInvalidRequest"])

        assert.deepStrictEqual(said, {
          code: "invalid_request",
          fields: [
            { path: ["customerId"], problem: "invalid" },
            { path: ["lines", 1, "quantity"], problem: "invalid" },
            { path: ["lines", 2, "itemId"], problem: "missing" },
            { path: ["lines", 2, "unitPrice"], problem: "invalid" },
          ],
        })

        // ---- The query and the address of a request are read the same way.
        const limited = yield* send("/sales/orders?limit=9000")
        assert.strictEqual(limited.status, 400)
        assert.deepStrictEqual(limited.body.fields, [{ path: ["limit"], problem: "invalid" }])

        const addressed = yield* send("/sales/orders/none")
        assert.deepStrictEqual(addressed.body.fields, [{ path: ["id"], problem: "invalid" }])

        // ---- Who is not signed in learns nothing about the request.
        assert.strictEqual((yield* send("/sales/orders", order, "forged")).status, 401)
      }),
    ),
  { timeout: 60_000 },
)
