import { assert, it } from "@effect/vitest"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"

import { TumaataApi } from "../../erp/runtime/api/api.ts"
import { makeApiRoutes } from "../../erp/runtime/api/mod.ts"
import { runExtensionMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { ForPeople } from "../../framework/modules/http/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { makeKey } from "../support/application-key.ts"
import { issuerAt, publishIssuer } from "../support/oidc-issuer.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const issuer = issuerAt("people.example.test")

const HttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

const id = uuidv7()
const day = "2027-01-02"

const ofEntity = `?legalEntityId=${id}`
const quantity = "1"

type Input = { readonly query?: string; readonly body?: Schema.Json }

/** What these need to get as far as the check of a capability; the others need nothing. */
const inputs = {
  "GET /billing/documents": { query: ofEntity },
  "GET /billing/open-items": { query: `${ofEntity}&side=receivable&asOf=${day}` },
  "GET /documents/chain": { query: `?documentType=sales.order&documentId=${id}` },
  "GET /documents/correspondents": { query: "?email=rina@toko.test" },
  "GET /documents/lookup": { query: "?number=SO-1" },
  "GET /documents/search": { query: `${ofEntity}&text=toko` },
  "GET /documents/customers/:id/position": { query: ofEntity },
  "POST /documents/references": { body: { references: [{ type: "sales.order", id }] } },
  "POST /parties": { body: { kind: "organization", name: "Toko" } },
  "POST /parties/:id/addresses": {
    body: { purpose: "billing", line1: "Jalan 1", city: "Solo", countryCode: "ID" },
  },
  "POST /parties/:id/contacts": { body: { name: "Rina" } },
  "POST /procurement/purchase-orders": {
    body: {
      supplierAccountId: id,
      currency: "IDR",
      lines: [{ itemId: id, quantity, unitPrice: "1" }],
    },
  },
  "POST /procurement/purchase-orders/:id/dates": { body: { kind: "promised", dueOn: day } },
  "GET /procurement/due-arrivals": { query: `${ofEntity}&until=${day}` },
  "POST /product/products": { body: { code: "K1", name: "Kertas", type: "stockable" } },
  "POST /product/products/:id/changes": { body: { name: "Kertas", reason: "Salah ketik" } },
  "POST /sales/customers": { body: { name: "Toko", email: "toko@example.test" } },
  "POST /sales/party-customers": {
    body: { partyRelationshipId: id, email: "toko@example.test" },
  },
  "POST /sales/orders": {
    body: { customerId: id, lines: [{ itemId: id, quantity, unitPrice: "1" }] },
  },
  "POST /sales/quotation-documents": {
    body: {
      customerId: id,
      validUntil: day,
      lines: [{ productId: id, quantity, unitPrice: "1" }],
    },
  },
  "POST /sales/deliveries/:id/proof": {
    body: { receivedOn: day, receivedBy: "Rina", differences: [] },
  },
  "POST /sales/orders/:id/dates": { body: { kind: "promised", dueOn: day } },
  "POST /helpdesk/tickets": { body: { legalEntityId: id, title: "Printer rusak" } },
  "GET /sales/due-deliveries": { query: `${ofEntity}&until=${day}` },
} satisfies Readonly<Record<string, Input>>

const inputOf = new Map<string, Input>(Object.entries(inputs))

const openToPeople = Object.values(TumaataApi.groups).flatMap((group) =>
  Object.values(group.endpoints).flatMap((endpoint) =>
    Context.get(endpoint.annotations, ForPeople)
      ? [
          {
            name: `${endpoint.method} ${endpoint.path}`,
            method: endpoint.method,
            path: endpoint.path.replaceAll(/:\w+/g, id),
          },
        ]
      : [],
  ),
)

// ADR-0316, as the API composes it: a person agrees, and the application then acts for that person.
it.live.skipIf(databaseUrl === undefined)(
  "lets an application act for a person over HTTP, and only where a capability is checked",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, people, allow } = yield* accessFixture(client, ["admin", "sari"])

        yield* runExtensionMigrations(client)

        yield* allow(people.admin, [
          AuthorizationCapabilities.tenantMembershipRead,
          AuthorizationCapabilities.capabilityGrant,
        ])
        yield* allow(people.sari, ["sales.customer.read", "sales.customer.create"])

        for (const name of ["admin", "sari"] as const) {
          yield* Effect.promise(
            () => client`insert into identity.external_subject_mappings
              (issuer, subject, user_account_id) values (${issuer.issuerUrl}, ${name}, ${people[name]})`,
          )
        }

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

        const call = (token: string, method: string, path: string, body?: Schema.Json) =>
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

        const Code = Schema.Struct({ code: Schema.String })
        const admin = yield* signToken({ sub: "admin" })
        const sari = yield* signToken({ sub: "sari" })
        const key = yield* makeKey("a")

        const install = (
          name: string,
          forPeople: ReadonlyArray<string>,
          limits: Schema.Json = [],
        ) =>
          Effect.gen(function* () {
            const installed = yield* call(admin, "POST", "/applications", {
              manifest: {
                id: name,
                version: "1.0.0",
                name,
                scopes: [],
                forPeople: { scopes: forPeople },
                keys: [key.published],
              },
              approvedScopes: [],
              legalEntityIds: null,
              limits,
              reason: "Surat dari pelanggan",
            })

            assert.strictEqual(installed.status, 201)
            const application = yield* read(Schema.Struct({ id: Schema.String }), installed)

            const agreed = yield* call(sari, "PUT", `/my-applications/${application.id}`, {
              scopes: forPeople,
            })

            assert.strictEqual(agreed.status, 204)

            return application.id
          })

        const mail = yield* install(
          "surat_masuk",
          ["sales.customer.read", "sales.customer.create"],
          [{ capability: "sales.customer.create", perDay: 1 }],
        )

        const forSari = yield* key.sign(mail, { sub: people.sari })

        const customer = (name: string) => ({
          name,
          email: `${name.replace(" ", ".")}@example.test`,
        })

        assert.strictEqual((yield* call(forSari, "GET", "/sales/customers")).status, 200)
        assert.strictEqual(
          (yield* call(forSari, "POST", "/sales/customers", customer("Toko Satu"))).status,
          201,
        )

        const second = yield* call(forSari, "POST", "/sales/customers", customer("Toko Dua"))
        assert.strictEqual(second.status, 403)
        assert.strictEqual((yield* read(Code, second)).code, "daily_limit_reached")
        // The limit is for the application; the person goes on.
        assert.strictEqual(
          (yield* call(sari, "POST", "/sales/customers", customer("Toko Tiga"))).status,
          201,
        )

        const Changes = Schema.Array(
          Schema.Struct({ userAccountId: Schema.String, path: Schema.String }),
        )

        const sheSees = yield* call(sari, "GET", `/my-applications/${mail}/changes`)
        assert.deepStrictEqual(yield* read(Changes, sheSees), [
          { userAccountId: people.sari, path: "/sales/customers" },
        ])
        const adminSees = yield* call(admin, "GET", `/applications/${mail}/changes`)
        assert.strictEqual((yield* read(Changes, adminSees)).length, 1)

        const People = Schema.Array(
          Schema.Struct({ userAccountId: Schema.String, email: Schema.String }),
        )

        const itself = yield* key.sign(mail)
        const agreed = yield* call(itself, "GET", "/application-people")
        assert.deepStrictEqual(yield* read(People, agreed), [
          { userAccountId: people.sari, email: "sari@access.test" },
        ])

        // What is the person's own stays with the person.
        for (const path of [
          "/auth/session",
          "/my-applications",
          `/my-applications/${mail}/changes`,
          "/application-people",
          "/applications",
          "/access-requests/mine",
        ]) {
          assert.strictEqual((yield* call(forSari, "GET", path)).status, 403, path)
        }

        // Every endpoint that is open to people checks a capability, which this one never has.
        yield* allow(people.sari, ["tax.tax_code.read"])
        const other = yield* install("lain", ["tax.tax_code.read"])
        const token = yield* key.sign(other, { sub: people.sari })

        const answers = yield* Effect.forEach(openToPeople, ({ name, method, path }) =>
          Effect.gen(function* () {
            const { query = "", body = method === "GET" ? undefined : {} } = inputOf.get(name) ?? {}
            const response = yield* call(token, method, `${path}${query}`, body)

            return [name, response.status] as const
          }),
        )

        assert.isAbove(answers.length, 40)
        assert.deepStrictEqual(
          answers.filter(([, status]) => status !== 403),
          // It names what it was asked about, and says of each that it is denied.
          [["POST /documents/references", 200]],
        )

        const ended = yield* call(sari, "DELETE", `/my-applications/${mail}`)
        assert.strictEqual(ended.status, 204)
        assert.strictEqual((yield* call(forSari, "GET", "/sales/customers")).status, 401)

        // It sends more than it may, and is told when to come back.
        const many = yield* Effect.forEach(
          Array.from({ length: 200 }),
          () => call(itself, "GET", "/application-people"),
          { concurrency: 20 },
        )

        const late = many.find(({ status }) => status === 429)
        assert.strictEqual(late?.headers.get("retry-after"), "1")
        assert.strictEqual((yield* read(Code, late!)).code, "too_many_requests")
        assert.strictEqual((yield* call(sari, "GET", "/sales/customers")).status, 200)
      }).pipe(Effect.scoped),
    ),
  60_000,
)
