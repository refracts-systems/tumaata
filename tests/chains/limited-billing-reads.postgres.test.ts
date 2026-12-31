import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  BillFields,
  BillingCapabilities,
  BillingInvoiceLayout,
  BillingOpeningService,
  BillingService,
  BillListService,
  InvoiceListService,
  InvoiceRenderEvaluationLive,
  InvoiceRenderEvaluationService,
} from "../../erp/modules/billing/mod.ts"
import { InsightsService } from "../../erp/modules/insights/mod.ts"
import { OrgUnitService, PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import {
  PaymentList,
  SettlementCapabilities,
  SettlementService,
} from "../../erp/modules/settlement/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const asOf = "2026-03-31"
const bankAccountId = uuidv7()

const layoutSettings = {
  headerText: null,
  footerText: null,
  fields: ["due_date"],
  columns: ["description"],
  paperSize: "A4" as const,
}

type Read = Effect.Effect<unknown, { readonly _tag: string }>

/** What a read answers, or the tag it is refused with. */
const outcome = (read: Read) =>
  read.pipe(Effect.catch(({ _tag }): Effect.Effect<unknown> => Effect.succeed(_tag)))

// ADR-0187. [BIL-READ-1] [SET-READ-1]
it.effect.skipIf(databaseUrl === undefined)(
  "shows billing documents and payments of one legal entity to a person limited to it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "clerk",
          "stranger",
        ])

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          ...Object.values(AccountingCapabilities),
          ...Object.values(BillingCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(SettlementCapabilities),
        ])
        // Parties are shared records, so they need a tenant-wide grant of their own.
        yield* allow(people.clerk, [
          PartyCapabilities.partyRead,
          AccountingCapabilities.legalEntityRead,
        ])

        const entityNamed = (name: string) =>
          Effect.promise(async () => {
            const { legalEntityId } = await seedLegalEntity(client, tenantId, name)
            await client`
              insert into accounting.accounting_periods
                (tenant_id, legal_entity_id, starts_on, ends_on)
              values (${tenantId}, ${legalEntityId}, '2026-01-01', '2026-12-31')`

            return legalEntityId
          })

        const admin = as(people.admin)
        const clerk = as(people.clerk)

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const billing = yield* BillingService
          const bills = yield* BillListService
          const invoiceList = yield* InvoiceListService
          const payments = yield* PaymentList
          const billFields = yield* BillFields
          const insights = yield* InsightsService
          const layouts = yield* BillingInvoiceLayout
          const opening = yield* BillingOpeningService
          const party = yield* PartyService
          const renders = yield* InvoiceRenderEvaluationService
          const settlement = yield* SettlementService
          const units = yield* OrgUnitService

          const buyer = yield* party.create({ ...admin, kind: "organization", name: "PT Pembeli" })

          /** An entity with an invoice, a billed order line, a payment, a source file, and a layout. */
          const booksOf = Effect.fnUntraced(function* (name: string) {
            const legalEntityId = yield* entityNamed(name)
            const legal = { ...admin, legalEntityId }
            yield* ledger.applyChartTemplate({ ...legal, template: "neutral_trading" })

            const invoice = yield* opening.loadItem({
              ...legal,
              invoiceId: uuidv7(),
              kind: "customer_invoice",
              partyId: buyer.id,
              number: "INV-1",
              invoiceDate: "2026-02-10",
              dueDate: "2026-03-12",
              currency: "IDR",
              openAmount: "300",
              openedOn: asOf,
            })

            const bill = yield* opening.loadItem({
              ...legal,
              invoiceId: uuidv7(),
              kind: "supplier_bill",
              partyId: buyer.id,
              number: "TAG-1",
              invoiceDate: "2026-02-10",
              dueDate: "2026-03-12",
              currency: "IDR",
              openAmount: "50",
              openedOn: asOf,
            })

            yield* billFields.setValues({
              ...admin,
              documentId: bill.id,
              values: { note: name },
            })

            const orderLineId = uuidv7()
            yield* Effect.promise(
              async () =>
                await client`
                  insert into billing.invoice_lines (tenant_id, invoice_id, description,
                    quantity, unit_price, net_amount, tax_amount, source_line_id)
                  values (${tenantId}, ${invoice.id}, 'Widget', 3, 100, 300, 0, ${orderLineId})`,
            )

            const payment = yield* settlement.receivePayment({
              ...legal,
              partyId: buyer.id,
              paymentDate: asOf,
              amount: "100.00",
              allocations: [{ invoiceId: invoice.id, amount: "100.00" }],
            })

            const { artifact } = yield* billing.importArtifact({
              ...admin,
              invoiceId: invoice.id,
              sourceSystem: "old",
              sourceReference: name,
              filename: "invoice.pdf",
              mediaType: "application/pdf",
              content: "AQID",
            })

            const layout = yield* layouts.saveLayout({
              ...legal,
              expectedVersion: 0,
              settings: layoutSettings,
            })

            return {
              legalEntityId,
              invoiceId: invoice.id,
              billId: bill.id,
              paymentId: payment.id,
              paymentNumber: payment.number,
              artifactId: artifact.id,
              layoutVersionId: layout.id,
              orderLineId,
            }
          })

          yield* billFields.defineField({ ...admin, key: "note", label: "Catatan", kind: "text" })
          const here = yield* booksOf("PT Sini")
          const elsewhere = yield* booksOf("PT Sana")

          const loose = yield* billing.importArtifact({
            ...admin,
            sourceSystem: "old",
            sourceReference: "loose",
            filename: "note.pdf",
            mediaType: "application/pdf",
            content: "BA==",
          })

          const role = yield* roles.create({
            ...admin,
            name: "Penagihan",
            capabilities: [BillingCapabilities.documentRead, SettlementCapabilities.reportRead],
          })

          yield* roles.grant({
            ...admin,
            roleId: role.id,
            userAccountId: people.clerk,
            legalEntityId: here.legalEntityId,
            reason: "Jabatan",
          })

          /** Every read about one entity or one of its records. */
          const readsOf = (
            scope: typeof admin,
            { legalEntityId, ...records }: typeof here,
          ): ReadonlyArray<Read> => {
            const legal = { ...scope, legalEntityId }
            const period = { from: "2026-01-01", to: asOf }
            const side = "receivable" as const
            const account = { ...legal, bankAccountId }

            return [
              billing.getDocument({ ...scope, invoiceId: records.invoiceId }),
              billing.getPrintedDocument({ ...scope, invoiceId: records.invoiceId }),
              billing.getImportedArtifact({ ...scope, artifactId: records.artifactId }),
              billing.listDocuments(legal),
              billing.listOpenItems({ ...legal, side, asOf }),
              billing.netSales({ ...legal, ...period }),
              billing.largestInvoices({ ...legal, ...period, limit: 5 }),
              billing.counterpartyTrade({ ...legal, ...period, partyIds: [buyer.id] }),
              billing.listHeldBills(legal),
              bills.list(legal),
              bills.count(legal),
              bills.countValues({ ...legal, field: "supplier" }),
              bills.fields(legal),
              invoiceList.list(legal),
              invoiceList.count(legal),
              payments.list(legal),
              payments.count(legal),
              billFields.getValues({ ...scope, documentId: records.billId }),
              billFields.getReferences({ ...scope, documentId: records.billId }),
              billing.listMissingGoods(legal),
              billing.listMissingGoodsClearings(legal),
              billing.getBillTolerance(legal),
              billing.getBillLookalikeRules(legal),
              billing.listBillExceptions(legal),
              billing.listBillLookalikes(legal),
              billing.getPipelineFacts(legal),
              billing.listStage({ ...legal, kind: "customer_invoice", open: true, limit: 5 }),
              billing.billedQuantities({ ...scope, side, sourceLineIds: [records.orderLineId] }),
              layouts.getLayout(legal),
              layouts.layoutVersion({ ...scope, versionId: records.layoutVersionId }),
              renders.get({ ...scope, invoiceId: records.invoiceId }),
              renders.getIssuedSnapshot({ ...scope, invoiceId: records.invoiceId }),
              renders.getArtifact({ ...scope, invoiceId: records.invoiceId }),
              settlement.listPayments(legal),
              settlement.aging({ ...legal, side, asOf }),
              settlement.listOverdue({ ...legal, side, asOf }),
              settlement.customerStatement({ ...legal, ...period, partyId: buyer.id }),
              settlement.bankReconciliation(account),
              settlement.listBankRepeats(account),
            ]
          }

          const outcomes = (scope: typeof admin, books: typeof here) =>
            Effect.forEach(readsOf(scope, books), outcome)

          const denied = readsOf(clerk, here).map(() => "AuthorizationDenied")
          const answered = yield* outcomes(admin, here)
          assert.notInclude(answered, "AuthorizationDenied")
          assert.deepStrictEqual(yield* outcomes(clerk, here), answered)
          assert.deepStrictEqual(yield* outcomes(clerk, elsewhere), denied)
          assert.notInclude(yield* outcomes(admin, elsewhere), "AuthorizationDenied")
          assert.deepStrictEqual(yield* outcomes(as(people.stranger), here), denied)

          // The definitions are the tenant's: whoever reads bills of one entity reads them.
          const definitions = (scope: typeof admin) => outcome(billFields.listFields(scope))
          assert.deepStrictEqual(yield* definitions(clerk), yield* definitions(admin))
          assert.strictEqual(yield* definitions(as(people.stranger)), "AuthorizationDenied")

          // ---- Lists by number or id keep only the entity's rows.
          const both = <K extends "invoiceId" | "paymentId">(key: K) => [here[key], elsewhere[key]]

          const listed = (scope: typeof admin) =>
            Effect.forEach(
              [
                billing.findByNumber({ ...scope, number: "INV-1" }),
                billing.findReferences({ ...scope, ids: both("invoiceId") }),
                settlement.findByNumber({ ...scope, number: here.paymentNumber }),
                settlement.findReferences({ ...scope, ids: both("paymentId") }),
              ],
              (read) =>
                Effect.map(read, (rows: ReadonlyArray<{ readonly id: string }>) =>
                  rows.map(({ id }) => id).toSorted(),
                ),
            )

          const kept = (...books: ReadonlyArray<typeof here>) => {
            const invoices = books.map(({ invoiceId }) => invoiceId).toSorted()
            const payments = books.map(({ paymentId }) => paymentId).toSorted()

            return [invoices, invoices, payments, payments]
          }

          assert.deepStrictEqual(yield* listed(admin), kept(here, elsewhere))
          assert.deepStrictEqual(yield* listed(clerk), kept(here))

          // ---- A group read marks the entity left out, and no total claims to be complete.
          const group = yield* units.create({ ...admin, kind: "group", name: "G", currency: "IDR" })

          for (const { legalEntityId } of [here, elsewhere]) {
            yield* units.assignLegalEntity({ ...admin, legalEntityId, unitId: group.id })
          }

          const overdueOf = (scope: typeof admin) =>
            Effect.map(
              insights.groupKpis({ ...scope, unitId: group.id, period: "2026-03" }),
              (kpis) => ({
                status: new Map(kpis.entities.map((row) => [row.legalEntityId, row.status])),
                total: kpis.totals["receivableOverdue"],
                complete: kpis.complete["receivableOverdue"],
                eliminated: kpis.intercompanyEliminated["receivableOverdue"],
              }),
            )

          const statusOf = (there: "ok" | "denied") =>
            new Map([
              [here.legalEntityId, "ok"],
              [elsewhere.legalEntityId, there],
            ])

          assert.deepStrictEqual(yield* overdueOf(admin), {
            status: statusOf("ok"),
            total: "400.00",
            complete: true,
            eliminated: true,
          })
          assert.deepStrictEqual(yield* overdueOf(clerk), {
            status: statusOf("denied"),
            total: "200.00",
            complete: false,
            eliminated: false,
          })

          // ---- One line of another entity refuses the whole answer: left out, it reads as unbilled.
          const lines = [here.orderLineId, elsewhere.orderLineId]

          const billed = (scope: typeof admin) =>
            billing.billedQuantities({ ...scope, side: "receivable", sourceLineIds: lines })

          assert.lengthOf(yield* billed(admin), 2)
          assert.strictEqual(yield* outcome(billed(clerk)), "AuthorizationDenied")

          // ---- A file that belongs to no invoice has no entity, so it needs a tenant-wide grant.
          const looseFile = (scope: typeof admin) =>
            billing.getImportedArtifact({ ...scope, artifactId: loose.artifact.id })

          assert.strictEqual((yield* looseFile(admin)).filename, "note.pdf")
          assert.strictEqual(yield* outcome(looseFile(clerk)), "AuthorizationDenied")
        }).pipe(
          Effect.provide(
            InvoiceRenderEvaluationLive.pipe(
              Layer.provideMerge(erpChainLayers(client, [], authorization)),
            ),
          ),
        )
      }),
    ),
  { timeout: 120_000 },
)
