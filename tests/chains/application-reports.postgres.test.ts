import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import {
  ApplicationReportsCapabilities,
  ApplicationReportService,
  ReportRefused,
} from "../../erp/modules/application_reports/mod.ts"
import { BillingCapabilities } from "../../erp/modules/billing/mod.ts"
import { DocumentSearch, DocumentsService } from "../../erp/modules/documents/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import {
  AuthorizationCapabilities,
  type ApplicationManifest,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { makeKey } from "../support/application-key.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const type = "application_reports.report"

/** The example of docs/architecture/integration-architecture.md: a courier that reports about orders. */
const courier = {
  id: "kurir_cepat",
  version: "1.0.0",
  name: "Kurir Cepat",
  scopes: [SalesCapabilities.orderRead, ApplicationReportsCapabilities.reportRecord],
  opensAt: "https://kurir.example.com",
  reports: [
    {
      kind: "shipment",
      words: { id: "Resi", en: "Shipment" },
      about: ["sales.order"],
      flow: "order_to_cash",
    },
  ],
}

// ADR-0315
it.live.skipIf(databaseUrl === undefined)(
  "shows what an application reports beside a document, and asks for somebody while it says so",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { applications, authorization, tenantId, people, allow, as } = yield* accessFixture(
          client,
          ["admin", "seller", "stranger", "worker"],
        )

        yield* allow(people.admin, [
          AuthorizationCapabilities.capabilityGrant,
          AuthorizationCapabilities.tenantMembershipRead,
          ...Object.values(ApplicationReportsCapabilities),
          ...Object.values(BillingCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(ProductCapabilities),
          ...Object.values(SalesCapabilities),
          ...Object.values(SituationsCapabilities),
        ])
        yield* allow(people.seller, [
          SalesCapabilities.orderRead,
          BillingCapabilities.documentRead,
          ApplicationReportsCapabilities.reportRead,
        ])
        // May read reports, but nothing that they are about.
        yield* allow(people.stranger, [ApplicationReportsCapabilities.reportRead])
        yield* allow(people.worker, [
          SituationsCapabilities.situationDetect,
          SalesCapabilities.orderRead,
          ApplicationReportsCapabilities.reportRead,
        ])

        const admin = as(people.admin)
        const seller = as(people.seller)
        const stranger = as(people.stranger)

        const entity = (name: string) =>
          Effect.promise(() => seedLegalEntity(client, tenantId, name)).pipe(
            Effect.map(({ legalEntityId }) => legalEntityId),
          )

        const jakarta = yield* entity("PT Jakarta")
        const medan = yield* entity("PT Medan")
        const key = yield* makeKey("a")
        const manifest = { ...courier, keys: [key.published] }

        const install = (
          changes: Partial<ApplicationManifest> = {},
          legalEntityIds: Array<string> | null = null,
        ) =>
          applications.install({
            ...admin,
            manifest: { ...manifest, ...changes },
            approvedScopes: [],
            legalEntityIds,
            reason: "Kurir untuk pengiriman",
          })

        // ---- What a manifest may say.

        const [kind] = courier.reports

        const unknown = yield* Effect.flip(
          install({
            reports: [{ ...kind, about: ["sales.order", "helpdesk.parcel"], flow: "access" }],
          }),
        )

        assert.deepInclude(unknown, {
          reason: "ApplicationReportNotOffered",
          reports: ["helpdesk.parcel", "access"],
        })

        const unasked = yield* Effect.flip(install({ scopes: ["sales.customer.read"] }))

        assert.deepInclude(unasked, {
          reason: "ApplicationReportNeedsScope",
          capabilities: ["application_reports.report.record", "sales.order.read"],
        })

        assert.strictEqual(
          (yield* Effect.flip(install({ opensAt: "https://kurir.example.com/resi" })))._tag,
          "SchemaError",
        )

        const everywhere = yield* install()
        const local = yield* install({ id: "kurir_medan", name: "Kurir Medan" }, [medan])

        const applicationAs = (id: string, inTenant = tenantId) => ({
          principal: {
            userAccountId: id,
            sessionId: `application:${id}`,
            authentication: "application" as const,
          },
          tenantId: inTenant,
        })

        yield* Effect.gen(function* () {
          const reports = yield* ApplicationReportService
          const documents = yield* DocumentsService
          const search = yield* DocumentSearch
          const situations = yield* SituationsService
          const party = yield* PartyService
          const products = yield* ProductService
          const sales = yield* SalesService
          const salesDocuments = yield* SalesDocumentService

          const buyer = yield* party.create({
            ...admin,
            kind: "organization",
            name: "PT Pembeli",
          })

          yield* party.assignRole({ ...admin, partyId: buyer.id, role: "customer" })

          const relationship = yield* party.createRelationship({
            ...admin,
            partyId: buyer.id,
            legalEntityId: jakarta,
            kind: "customer",
          })

          const customer = yield* salesDocuments.createPartyCustomer({
            ...admin,
            partyRelationshipId: relationship.id,
            email: "buyer@pembeli.test",
          })

          const widget = yield* products.createProduct({
            ...admin,
            code: "WIDGET",
            name: "Widget",
            type: "service",
          })

          const makeOrder = sales.createOrder({
            ...admin,
            customerId: customer.id,
            currency: "IDR",
            lines: [{ itemId: widget.id, quantity: "1", unitPrice: "10.00" }],
          })

          const order = yield* makeOrder
          const another = yield* makeOrder
          const caller = applicationAs(everywhere.id)

          const shipment = {
            kind: "shipment",
            number: "KC/0001",
            about: { type: "sales.order", id: order.id },
            asOf: "2027-01-01T03:00:00.000Z",
            state: "Diserahkan ke kurir",
            title: "Paket Pembeli",
            link: "https://kurir.example.com/resi/KC-0001",
          }

          const chainOf = (reader: typeof admin) =>
            Effect.map(
              documents.chain({ ...reader, documentType: "sales.order", documentId: order.id }),
              ({ related }) => related,
            )

          const foundBy = (reader: typeof admin, text: string, legalEntityId = jakarta) =>
            search.search({ ...reader, legalEntityId, text }).pipe(
              Effect.map(({ found }) => found.find(({ list }) => list === type)?.results ?? []),
              Effect.catchTag("AuthorizationDenied", () => Effect.succeed([])),
            )

          const referenceOf = (reader: typeof admin, id: string) =>
            Effect.map(
              documents.references({ ...reader, references: [{ type, id }] }),
              ([answer]) => answer?.access,
            )

          const lookAgain = situations.detect({
            ...as(people.worker),
            legalEntityId: jakarta,
            type: "application_report",
          })

          const open = Effect.map(situations.list({ ...admin, legalEntityId: jakarta }), (found) =>
            found.flatMap(({ type: kindOf, subjectId, severity, flow, resolvedAt }) =>
              kindOf === "application_report" && resolvedAt === null
                ? [{ subjectId, severity, flow }]
                : [],
            ),
          )

          // ---- A report that asks for nobody: beside the order, and found by its own number.

          const sent = yield* reports.record({ ...caller, ...shipment })

          assert.deepInclude(sent, {
            legalEntityId: jakarta,
            attention: null,
            withdrawn: false,
          })
          assert.deepStrictEqual(yield* reports.record({ ...caller, ...shipment }), sent)

          const shown = {
            about: order.id,
            type,
            id: sent.id,
            number: "KC/0001",
            name: "Paket Pembeli",
            state: "Diserahkan ke kurir",
            date: "2027-01-01",
            origin: {
              application: "Kurir Cepat",
              kind: { id: "Resi", en: "Shipment" },
              link: "https://kurir.example.com/resi/KC-0001",
              removed: false,
            },
          }

          assert.deepStrictEqual(yield* chainOf(seller), [shown])
          assert.strictEqual(
            (yield* foundBy(seller, "kc/0001"))[0]?.origin?.application,
            "Kurir Cepat",
          )
          assert.lengthOf(yield* foundBy(seller, "pembeli"), 1)
          assert.deepStrictEqual(yield* foundBy(seller, "pembeli", medan), [])
          assert.strictEqual(yield* referenceOf(seller, sent.id), "shown")

          // Who may not read the order does not learn of it through the report.
          assert.deepStrictEqual(yield* foundBy(stranger, "pembeli"), [])
          assert.strictEqual(yield* referenceOf(stranger, sent.id), "missing")

          yield* lookAgain
          assert.deepStrictEqual(yield* open, [])

          // ---- It asks for somebody, gets worse, and is over.

          const held = {
            ...shipment,
            asOf: "2027-01-01T05:00:00.000Z",
            state: "Paket tertahan",
            attention: "medium" as const,
          }

          yield* reports.record({ ...caller, ...held })
          yield* lookAgain

          const asked = { subjectId: sent.id, severity: "medium", flow: "order_to_cash" }
          assert.deepStrictEqual(yield* open, [asked])

          // The first report arrives once more, after the newer one.
          const late = yield* reports.record({ ...caller, ...shipment })
          assert.strictEqual(late.state, "Paket tertahan")

          yield* reports.record({
            ...caller,
            ...held,
            asOf: "2027-01-01T06:00:00.000Z",
            attention: "high",
          })
          yield* lookAgain
          assert.deepStrictEqual(yield* open, [{ ...asked, severity: "high" }])

          yield* reports.record({ ...caller, ...shipment, asOf: "2027-01-01T07:00:00.000Z" })
          yield* lookAgain
          assert.deepStrictEqual(yield* open, [])

          // ---- What is refused.

          const reasonOf = (
            changes: Partial<Parameters<typeof reports.record>[0]>,
            by: Pick<typeof caller, "tenantId"> & {
              readonly principal: Parameters<typeof reports.record>[0]["principal"]
            } = caller,
          ) =>
            Effect.map(Effect.flip(reports.record({ ...shipment, ...changes, ...by })), (error) =>
              error instanceof ReportRefused ? error.reason : error._tag,
            )

          const refused = yield* Effect.all({
            kind: reasonOf({ kind: "invoice" }),
            thing: reasonOf({ about: { type: "sales.quotation", id: order.id } }),
            link: reasonOf({ link: "https://elsewhere.example.com/" }),
            person: reasonOf({ link: "https://me@kurir.example.com/" }),
            script: reasonOf({ link: "javascript:alert(1)" }),
            future: reasonOf({ asOf: "2999-01-01T00:00:00.000Z" }),
            absent: reasonOf({ number: "KC/0002", about: { type: "sales.order", id: uuidv7() } }),
            another: reasonOf({
              about: { type: "sales.order", id: another.id },
              asOf: "2027-01-01T09:00:00.000Z",
            }),
            // Approved for Medan only, and the order is of Jakarta.
            elsewhere: reasonOf({}, applicationAs(local.id)),
            otherTenant: reasonOf({}, applicationAs(everywhere.id, uuidv7())),
            somebody: reasonOf({}, admin),
          })

          assert.deepStrictEqual(refused, {
            kind: "ReportKindNotDeclared",
            thing: "ReportAboutNotDeclared",
            link: "ReportLinkElsewhere",
            person: "ReportLinkElsewhere",
            script: "ReportLinkElsewhere",
            future: "ReportAsOfInFuture",
            absent: "ReportAboutNotFound",
            another: "ReportAboutAnother",
            elsewhere: "ReportAboutNotFound",
            otherTenant: "AuthorizationDenied",
            somebody: "AuthorizationDenied",
          })

          // No application asks for more people at once than anybody could be.
          yield* Effect.promise(
            async () =>
              await client`insert into application_reports.reports
              (tenant_id, legal_entity_id, application_id, kind, number, about_type, about_id, as_of,
                state, attention)
              select ${tenantId}, ${jakarta}, ${everywhere.id}, 'shipment', 'N' || n, 'sales.order',
                ${another.id}, now(), 'Tertahan', 'low' from generate_series(1, 500) n`,
          )
          assert.strictEqual(
            yield* reasonOf({ number: "KC/0003", attention: "low" }),
            "ReportsAskTooMuch",
          )
          yield* Effect.promise(
            async () =>
              await client`delete from application_reports.reports where number like 'N%'`,
          )

          // ---- Withdrawn: nobody sees it, and a repeated older report does not bring it back.

          const key = { kind: shipment.kind, number: shipment.number }
          const nothing = { ...key, number: "KC/9999", asOf: held.asOf }

          assert.strictEqual(
            (yield* Effect.flip(reports.withdraw({ ...caller, ...nothing })))._tag,
            "ReportNotFound",
          )

          const gone = yield* reports.withdraw({
            ...caller,
            ...key,
            asOf: "2027-01-01T10:00:00.000Z",
          })

          assert.isTrue(gone.withdrawn)
          assert.isTrue((yield* reports.record({ ...caller, ...held })).withdrawn)
          assert.deepStrictEqual(yield* chainOf(seller), [])

          yield* reports.record({ ...caller, ...held, asOf: "2027-01-01T11:00:00.000Z" })
          yield* lookAgain
          assert.lengthOf(yield* chainOf(seller), 1)
          assert.lengthOf(yield* open, 1)

          // ---- The administrator approves another server: the old link leads nowhere.

          yield* applications.change({
            ...admin,
            applicationId: everywhere.id,
            manifest: { ...manifest, opensAt: "https://baru.example.com" },
            approvedScopes: [],
            legalEntityIds: null,
            reason: "Pindah server",
          })

          assert.isNull((yield* chainOf(seller))[0]?.origin?.link)

          // ---- Removed: the receipt stays with the order, without a link, and asks for nobody.

          yield* applications.remove({
            ...admin,
            applicationId: everywhere.id,
            reason: "Ganti kurir",
          })
          yield* lookAgain

          assert.deepStrictEqual((yield* chainOf(seller))[0]?.origin, {
            ...shown.origin,
            link: null,
            removed: true,
          })
          assert.lengthOf(yield* foundBy(seller, "pembeli"), 1)
          assert.deepStrictEqual(yield* open, [])
          assert.strictEqual(yield* reasonOf({}), "AuthorizationDenied")
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }).pipe(Effect.scoped),
    ),
  120_000,
)
