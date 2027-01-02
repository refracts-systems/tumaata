import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { BillingCapabilities } from "../../erp/modules/billing/mod.ts"
import {
  DocumentSearch,
  DocumentsService,
  NoObjectSourcesLive,
} from "../../erp/modules/documents/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { runExtensionMigrations } from "../../erp/runtime/migrator/extensions.ts"
import {
  DecisionObjectsLive,
  GovernanceCapabilities,
  GovernanceService,
} from "../../extensions/governance/mod.ts"
import {
  HelpdeskCapabilities,
  HelpdeskService,
  TicketObjectsLive,
} from "../../extensions/helpdesk/mod.ts"
import { QualityCapabilities, QualityObjectsLive } from "../../extensions/quality/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const extensionObjects = DecisionObjectsLive.pipe(
  Layer.provide(QualityObjectsLive),
  Layer.provide(TicketObjectsLive),
  Layer.provide(NoObjectSourcesLive),
)

const idsOf = (rows: ReadonlyArray<{ readonly id: string }>) => rows.map(({ id }) => id)

// ADR-0314. [HD-OBJ-1]
it.effect.skipIf(databaseUrl === undefined)(
  "shows things of extensions beside documents, in the search, and by reference, to who may see them",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "agent",
          "asker",
          "seller",
          "nobody",
        ])

        yield* runExtensionMigrations(client)

        const selling = [
          SalesCapabilities.orderRead,
          SalesCapabilities.customerRead,
          BillingCapabilities.documentRead,
        ]

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          ...Object.values(BillingCapabilities),
          ...Object.values(GovernanceCapabilities),
          ...Object.values(HelpdeskCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(ProductCapabilities),
          ...Object.values(QualityCapabilities),
          ...Object.values(SalesCapabilities),
        ])
        yield* allow(people.seller, [...selling, PartyCapabilities.partyRelationshipRead])
        yield* allow(people.agent, [PartyCapabilities.partyRelationshipRead])

        const admin = as(people.admin)
        const agent = as(people.agent)
        const asker = as(people.asker)
        const seller = as(people.seller)
        const nobody = as(people.nobody)

        // The same person administers another tenant too.
        const other = uuidv7()

        yield* Effect.promise(
          async () => await client`insert into auth.tenants (id, slug) values (${other}, 'other')`,
        )
        yield* authorization.addMember({ tenantId: other, userAccountId: people.admin })
        yield* Effect.forEach(
          [
            HelpdeskCapabilities.ticketRead,
            QualityCapabilities.recallRead,
            GovernanceCapabilities.decisionRead,
          ],
          (capability) =>
            authorization.grant({ tenantId: other, userAccountId: people.admin, capability }),
        )

        const entity = (name: string) =>
          Effect.promise(() => seedLegalEntity(client, tenantId, name)).pipe(
            Effect.map(({ legalEntityId }) => legalEntityId),
          )

        const jakarta = yield* entity("PT Jakarta")
        const medan = yield* entity("PT Medan")

        yield* Effect.gen(function* () {
          const documents = yield* DocumentsService
          const everywhere = yield* DocumentSearch
          const helpdesk = yield* HelpdeskService
          const governance = yield* GovernanceService
          const party = yield* PartyService
          const products = yield* ProductService
          const sales = yield* SalesService
          const salesDocuments = yield* SalesDocumentService

          // The agent works in Jakarta only.
          const role = yield* roles.create({
            ...admin,
            name: "Meja layanan",
            capabilities: [
              ...selling,
              HelpdeskCapabilities.ticketRead,
              QualityCapabilities.inspectionRead,
            ],
          })

          yield* roles.grant({
            ...admin,
            roleId: role.id,
            userAccountId: people.agent,
            legalEntityId: jakarta,
            reason: "Jabatan",
          })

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

          const order = yield* sales.createOrder({
            ...admin,
            customerId: customer.id,
            currency: "IDR",
            lines: [{ itemId: widget.id, quantity: "1", unitPrice: "10.00" }],
          })

          const subject = { subjectType: "sales.order", subjectId: order.id }

          const late = yield* helpdesk.createTicket({
            ...admin,
            legalEntityId: jakarta,
            title: "Kemasan penyok",
            customerId: buyer.id,
            ...subject,
          })

          // Another company asks about the same order, and somebody asks for themselves.
          const abroad = yield* helpdesk.createTicket({
            ...admin,
            legalEntityId: medan,
            title: "Kemasan Medan",
            ...subject,
          })

          yield* allow(people.asker, [HelpdeskCapabilities.ticketCreate])

          const own = yield* helpdesk.createTicket({
            ...asker,
            legalEntityId: medan,
            title: "Kemasan sendiri",
          })

          const decision = yield* governance.requestDecision({
            ...admin,
            legalEntityId: jakarta,
            title: "Kemasan baru",
            request: "Ganti kemasan",
            reason: "Banyak yang penyok",
            ifApproved: "Dibeli",
            ifRejected: "Tetap",
          })

          yield* governance.writeNote({
            ...admin,
            title: "Kemasan rahasia",
            body: "Rahasia",
            readers: [],
          })

          const [inspection, recall] = yield* Effect.promise(async () => {
            const [inspected] = await client<{ id: string }[]>`
              insert into quality.inspections (tenant_id, legal_entity_id, warehouse_id, item_id,
                number, quantity, source_type, source_id, reason, second_release,
                characteristics, opened_by)
              values (${tenantId}, ${jakarta}, ${uuidv7()}, ${uuidv7()}, 'QI/2027/0001', 5,
                'sales.order', ${order.id}, 'Diminta pelanggan', false, '[]', 'x')
              returning id`

            const [recalled] = await client<{ id: string }[]>`
              insert into quality.recalls
                (tenant_id, legal_entity_id, number, origin, reason, opened_by)
              values (${tenantId}, ${jakarta}, 'RC/2027/0001', 'company', 'Kemasan bocor', 'x')
              returning id`

            return [inspected!.id, recalled!.id] as const
          })

          const chainOf = (reader: typeof admin) =>
            documents.chain({ ...reader, documentType: "sales.order", documentId: order.id })

          // ---- Beside the order: everything for who may see it, and never a refusal.
          const chain = yield* chainOf(admin)

          assert.deepStrictEqual(idsOf(chain.nodes), [order.id])
          assert.deepStrictEqual(idsOf(chain.related), [abroad.id, late.id, inspection])
          assert.isFalse(chain.moreRelated)
          assert.deepStrictEqual(chain.related[1], {
            about: order.id,
            type: "helpdesk.ticket",
            id: late.id,
            number: late.number,
            name: "Kemasan penyok",
            state: "open",
            date: late.createdAt.slice(0, 10),
            origin: null,
          })
          assert.deepStrictEqual(idsOf((yield* chainOf(agent)).related), [late.id, inspection])
          assert.deepStrictEqual((yield* chainOf(seller)).related, [])

          // ---- The search: one legal entity, by words or number, without the restricted note.
          const finding = (reader: typeof admin, text: string, legalEntityId = jakarta) =>
            Effect.map(everywhere.search({ ...reader, legalEntityId, text }), ({ found }) =>
              found.map(({ list, results }) => [list, ...idsOf(results)]),
            )

          assert.deepStrictEqual(yield* finding(admin, "kemasan"), [
            ["helpdesk.ticket", late.id],
            ["quality.recall", recall],
            ["governance.decision", decision.id],
          ])
          assert.deepStrictEqual(yield* finding(agent, "kemasan"), [["helpdesk.ticket", late.id]])
          assert.deepStrictEqual(yield* finding(admin, "QI/2027/0001"), [
            ["quality.inspection", inspection],
          ])
          assert.deepStrictEqual(yield* finding(asker, "kemasan", medan), [
            ["helpdesk.ticket", own.id],
          ])

          const refused = (reader: typeof admin, legalEntityId = jakarta) =>
            finding(reader, "kemasan", legalEntityId).pipe(
              Effect.as(null),
              Effect.catch(({ _tag }) => Effect.succeed(_tag)),
            )

          assert.strictEqual(yield* refused(nobody), "AuthorizationDenied")

          // An application that acts for the asker does not see what is only their own (ADR-0316).
          const through = { ...asker.principal, applicationId: uuidv7() }
          assert.strictEqual(
            yield* refused({ ...asker, principal: through }, medan),
            "AuthorizationDenied",
          )

          // The customer of a ticket is named by Party, as for a document.
          const [ticket] = (yield* everywhere.search({
            ...admin,
            legalEntityId: jakarta,
            text: "penyok",
          })).found

          assert.strictEqual(ticket!.results[0]!.partyName, "PT Pembeli")

          // ---- By reference, for a list of work.
          const references = [
            { type: "helpdesk.ticket", id: late.id },
            { type: "helpdesk.ticket", id: abroad.id },
            { type: "quality.recall", id: recall },
            { type: "governance.decision", id: decision.id },
            { type: "governance.note", id: uuidv7() },
          ]

          const accessOf = (reader: typeof admin) =>
            Effect.map(documents.references({ ...reader, references }), (answers) =>
              answers.map(({ access, document }) => [access, document?.name ?? null]),
            )

          assert.deepStrictEqual(yield* accessOf(admin), [
            ["shown", "Kemasan penyok"],
            ["shown", "Kemasan Medan"],
            ["shown", "Kemasan bocor"],
            ["shown", "Kemasan baru"],
            ["unsupported", null],
          ])
          assert.deepStrictEqual(yield* accessOf(agent), [
            ["shown", "Kemasan penyok"],
            ["missing", null],
            ["denied", null],
            ["denied", null],
            ["unsupported", null],
          ])

          // ---- Another tenant has none of it, even for a person with every right there.
          assert.deepStrictEqual(yield* accessOf({ ...admin, tenantId: other }), [
            ["missing", null],
            ["missing", null],
            ["missing", null],
            ["missing", null],
            ["unsupported", null],
          ])

          // ---- A long list beside a document is cut, and says so.
          yield* Effect.forEach(Array.from({ length: 20 }), (_, index) =>
            helpdesk.createTicket({
              ...admin,
              legalEntityId: jakarta,
              title: `Keluhan ${index}`,
              ...subject,
            }),
          )

          const long = yield* chainOf(admin)
          assert.lengthOf(long.related, 21)
          assert.isTrue(long.moreRelated)
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization, extensionObjects)))
      }),
    ),
  { timeout: 300_000 },
)
