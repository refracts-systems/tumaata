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

const eventKey = "whpk_uWKK13PfwqyOgrqT0OrWKcS2uVD7e89+oUKnkoPjx7w="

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
                applicationEventKeys: [eventKey],
              }).pipe(Layer.provide(HttpServices)),
              { disableLogger: true },
            ),
          ),
          ({ dispose }) => Effect.promise(dispose),
        )

        const call = (
          token: string,
          path: string,
          body?: Schema.Json,
          method = body === undefined ? "GET" : "POST",
        ) =>
          Effect.promise(() =>
            handler(
              new Request(`http://localhost${path}`, {
                method,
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

        // An application has no session when it checks an event (ADR-0312).
        const keys = yield* Effect.promise(() =>
          handler(new Request("http://localhost/applications/event-keys")),
        )

        assert.deepStrictEqual(yield* read(Schema.Array(Schema.String), keys), [eventKey])

        const deliveries = yield* call(admin, `/applications/${id}/deliveries?status=given_up`)
        assert.deepStrictEqual(yield* read(Schema.Array(Schema.Unknown), deliveries), [])
        assert.strictEqual(yield* status(`/applications/${id}/deliveries`), 403)
        assert.strictEqual(
          (yield* call(admin, `/applications/deliveries/${id}/again`, {})).status,
          404,
        )

        const unread = yield* call(admin, "/applications", {
          ...approval,
          manifest: {
            ...approval.manifest,
            listens: ["sales.order.confirmed@1"],
            deliverTo: "https://kurir.example.com/events",
          },
        })

        const Unread = Schema.Struct({ code: Schema.String, events: Schema.Array(Schema.String) })
        assert.deepStrictEqual(yield* read(Unread, unread), {
          code: "ApplicationEventNeedsScope",
          events: ["sales.order.confirmed@1"],
        })

        // What it reports, with its own key (ADR-0315).
        const courier = yield* call(admin, "/applications", {
          ...approval,
          manifest: {
            ...approval.manifest,
            id: "kurir_lapor",
            scopes: ["sales.order.read", "application_reports.report.record"],
            reports: [
              {
                kind: "shipment",
                words: { id: "Resi", en: "Shipment" },
                about: ["sales.order"],
                flow: "order_to_cash",
              },
            ],
          },
        })

        const courierId = (yield* read(Schema.Struct({ id: Schema.String }), courier)).id
        const Code = Schema.Struct({ code: Schema.String })

        const report = (method: string, path: string, body: Schema.JsonObject) =>
          Effect.gen(function* () {
            const response = yield* call(yield* key.sign(courierId), path, body, method)

            return [response.status, (yield* read(Code, response)).code]
          })

        const shipment = { kind: "shipment", number: "KC/1", asOf: "2027-01-01T03:00:00.000Z" }
        const about = { about: { type: "sales.order", id }, state: "Dikirim" }

        assert.deepStrictEqual(
          yield* report("PUT", "/application-reports", { ...shipment, ...about }),
          [404, "ReportAboutNotFound"],
        )
        assert.deepStrictEqual(
          yield* report("PUT", "/application-reports", { ...shipment, ...about, kind: "parcel" }),
          [409, "ReportKindNotDeclared"],
        )
        assert.deepStrictEqual(yield* report("POST", "/application-reports/withdrawal", shipment), [
          404,
          "ReportNotFound",
        ])

        const history = yield* call(admin, "/rule-changes?rule=authorization.application")
        const changes = Schema.Array(Schema.Struct({ subject: Schema.String }))
        assert.deepStrictEqual(yield* read(changes, history), [
          { subject: "kurir_lapor" },
          { subject: "kurir_cepat" },
        ])

        const removal = { reason: "Ganti kurir" }
        const removed = yield* call(admin, `/applications/${id}/removal`, removal)
        assert.strictEqual(removed.status, 204)
        assert.strictEqual(yield* status("/sales/customers"), 401)
      }).pipe(Effect.scoped),
    ),
  60_000,
)
