import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { uuidv7 } from "../../framework/foundation/mod.ts"
import { AuthorizationDenied } from "../../framework/modules/authorization/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import {
  AccountingCapabilities,
  DocumentCurrencyMismatch,
  GeneralLedgerService,
} from "../../erp/modules/accounting/mod.ts"
import {
  BillingCapabilities,
  BillingOpeningService,
  type BillingOpeningServiceContract,
  BillingService,
  DocumentNotIssuedHere,
  OpeningItemAlreadyLoaded,
  OpeningItemConflict,
} from "../../erp/modules/billing/mod.ts"
import {
  OnboardingCapabilities,
  OnboardingLive,
  OnboardingService,
  OpenItemMappingRevision,
  PartyMappingRevision,
} from "../../erp/modules/onboarding/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import { SettlementCapabilities, SettlementService } from "../../erp/modules/settlement/mod.ts"
import { XlsxReaderLive } from "../../erp/runtime/spreadsheet/xlsx-reader.ts"
import { grantsFor, seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "cutover-user", sessionId: "cutover-session" }
const reader = { userAccountId: "cutover-reader", sessionId: "reader-session" }

const cutover = "2026-03-31"
const dayBefore = "2026-03-30"

type Item = Parameters<BillingOpeningServiceContract["loadItem"]>[0]

// Source: cash 500, receivables 300 less a credit note of 50, payables 200 and 120. The opening
// journal leaves the net of the three controls (70, credit) on migration clearing, and the loads
// bring it back to zero.
// [BIL-OPENING-1] [BIL-OPENING-2] [BIL-OPENING-3]
it.effect.skipIf(databaseUrl === undefined)(
  "loads open receivables and payables at a cutover, and the ledger agrees with them",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...grantsFor(principal.userAccountId, tenantId, [
            ...Object.values(AccountingCapabilities),
            ...Object.values(BillingCapabilities),
            ...Object.values(PartyCapabilities),
            ...Object.values(SettlementCapabilities),
          ]),
          ...grantsFor(reader.userAccountId, tenantId, [BillingCapabilities.documentRead]),
        ]

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const billing = yield* BillingService
          const opening = yield* BillingOpeningService
          const party = yield* PartyService
          const settlement = yield* SettlementService
          const scope = { principal, tenantId }
          const legal = { ...scope, legalEntityId }

          const chart = yield* ledger.applyChartTemplate({ ...legal, template: "neutral_trading" })
          const equity = chart.find((account) => account.code === "3100")!.id

          const partyNamed = (name: string) =>
            Effect.map(party.create({ ...scope, kind: "organization", name }), ({ id }) => id)

          const buyer = yield* partyNamed("PT Pembeli")
          const maker = yield* partyNamed("PT Pembuat")
          const carrier = yield* partyNamed("PT Pengangkut")

          const invoice: Item = {
            ...legal,
            invoiceId: uuidv7(),
            kind: "customer_invoice",
            partyId: buyer,
            // It looks like the next number tumaata itself will give.
            number: "INV/2026/00001",
            invoiceDate: "2026-02-10",
            dueDate: "2026-03-12",
            currency: "IDR",
            openAmount: "300",
            openedOn: cutover,
          }

          const bill = (partyId: string, openAmount: string): Item => ({
            ...invoice,
            invoiceId: uuidv7(),
            kind: "supplier_bill",
            partyId,
            number: "F-1",
            invoiceDate: "2025-12-20",
            dueDate: "2026-04-30",
            openAmount,
          })

          yield* ledger.postOpeningJournal({
            ...legal,
            postingDate: cutover,
            lines: [
              { role: "cash", debit: "500.00", credit: "0" },
              { role: "migration_clearing", debit: "0", credit: "70.00" },
              { accountId: equity, debit: "0", credit: "430.00" },
            ],
          })

          // ---- Refused before anything is posted.
          assert.instanceOf(
            yield* Effect.flip(opening.loadItem({ ...invoice, principal: reader })),
            AuthorizationDenied,
          )
          assert.instanceOf(
            yield* Effect.flip(opening.loadItem({ ...invoice, currency: "USD" })),
            DocumentCurrencyMismatch,
          )

          for (const unfit of [
            { openAmount: "0.00" },
            { dueDate: null },
            { dueDate: "2026-02-09" },
            { invoiceDate: "2026-04-01", dueDate: "2026-04-30" },
          ]) {
            const refused = yield* Effect.flip(opening.loadItem({ ...invoice, ...unfit }))
            assert.strictEqual(refused._tag, "SchemaError")
          }

          // ---- Loading, and loading again.
          const loaded = yield* opening.loadItem(invoice)

          assert.deepStrictEqual(
            [loaded.number, loaded.total, loaded.openAmount, loaded.openedOn, loaded.lines],
            ["INV/2026/00001", "300.00", "300.00", cutover, []],
          )
          assert.deepStrictEqual(yield* opening.loadItem(invoice), loaded)
          assert.instanceOf(
            yield* Effect.flip(opening.loadItem({ ...invoice, openAmount: "301" })),
            OpeningItemConflict,
          )
          assert.instanceOf(
            yield* Effect.flip(opening.loadItem({ ...invoice, invoiceId: uuidv7() })),
            OpeningItemAlreadyLoaded,
          )

          yield* opening.loadItem({
            ...invoice,
            invoiceId: uuidv7(),
            kind: "customer_credit_note",
            number: "CN-7",
            dueDate: null,
            openAmount: "50.00",
          })

          // Two suppliers use the same number.
          yield* Effect.forEach([bill(maker, "200.00"), bill(carrier, "120.00")], opening.loadItem)

          // ---- The ledger agrees: clearing is zero, and the aging equals the control accounts.
          yield* ledger.verifyMigrationClearing({ ...legal, asOf: cutover })

          const agrees = (side: "receivable" | "payable", asOf: string) =>
            Effect.gen(function* () {
              const { totals } = yield* settlement.aging({ ...legal, side, asOf })
              const { balance } = yield* ledger.roleBalance({ ...legal, role: side, asOf })

              return [totals.total, balance.replace("-", "")]
            })

          assert.deepStrictEqual(yield* agrees("receivable", cutover), ["250.00", "250.00"])
          assert.deepStrictEqual(yield* agrees("payable", cutover), ["320.00", "320.00"])
          assert.deepStrictEqual(yield* agrees("receivable", dayBefore), ["0.00", "0.00"])
          assert.deepStrictEqual(yield* agrees("payable", dayBefore), ["0.00", "0.00"])

          // The source's own due date decides what is overdue.
          const overdue = yield* settlement.listOverdue({
            ...legal,
            side: "receivable",
            asOf: cutover,
          })

          assert.deepStrictEqual(
            overdue.map((item) => [item.number, item.dueDate]),
            [["INV/2026/00001", "2026-03-12"]],
          )

          const statement = yield* settlement.customerStatement({
            ...legal,
            partyId: buyer,
            from: "2026-02-01",
            to: cutover,
          })

          assert.deepStrictEqual(
            [statement.openingBalance, statement.closingBalance],
            ["0.00", "250.00"],
          )
          assert.deepStrictEqual(
            statement.entries.map((entry) => entry.date),
            [cutover, cutover],
          )

          // ---- It was sold and bought before tumaata, so it is no trade here.
          const year = { from: "2025-01-01", to: "2026-12-31" }
          const parties = { partyIds: [buyer, maker] }
          assert.strictEqual((yield* billing.netSales({ ...legal, ...year })).netSales, "0.00")
          assert.deepStrictEqual(
            yield* billing.largestInvoices({ ...legal, ...year, limit: 5 }),
            [],
          )
          assert.deepStrictEqual(
            yield* billing.counterpartyTrade({ ...legal, ...year, ...parties }),
            [],
          )

          // ---- tumaata did not issue it, so it neither prints nor credits it.
          assert.instanceOf(
            yield* Effect.flip(billing.getPrintedDocument({ ...scope, invoiceId: loaded.id })),
            DocumentNotIssuedHere,
          )
          assert.instanceOf(
            yield* Effect.flip(
              billing.creditInvoice({
                ...scope,
                invoiceId: loaded.id,
                creditDate: "2026-04-02",
                lines: [{ invoiceLineId: uuidv7(), quantity: "1" }],
              }),
            ),
            DocumentNotIssuedHere,
          )

          // Its number stays free for a document that tumaata issues.
          yield* Effect.promise(
            () => client`
              insert into billing.invoices (tenant_id, legal_entity_id, kind, party_id, number,
                invoice_date, subtotal, tax_total, total, open_amount, journal_entry_id)
              select tenant_id, legal_entity_id, kind, party_id, number, '2026-04-01', 10, 0, 10, 10,
                journal_entry_id
              from billing.invoices where id = ${loaded.id}`,
          )

          // ---- A payment closes it like any other invoice.
          yield* settlement.receivePayment({
            ...legal,
            partyId: buyer,
            paymentDate: "2026-04-05",
            amount: "300.00",
            allocations: [{ invoiceId: loaded.id, amount: "300.00" }],
          })

          const paid = yield* billing.getDocument({ ...scope, invoiceId: loaded.id })
          assert.strictEqual(paid.openAmount, "0.00")
          assert.strictEqual((yield* opening.loadItem(invoice)).id, loaded.id)
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 60_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "imports open items from a file, and names the rows Billing would refuse",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = grantsFor(principal.userAccountId, tenantId, [
          ...Object.values(AccountingCapabilities),
          ...Object.values(BillingCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(OnboardingCapabilities),
        ])

        const chain = erpChainLayers(client, grants)

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const billing = yield* BillingService
          const onboarding = yield* OnboardingService
          const scope = { principal, tenantId, today: "2026-04-01" }
          const legal = { principal, tenantId, legalEntityId }

          yield* ledger.applyChartTemplate({ ...legal, template: "neutral_trading" })

          const stage = (objectKind: "party" | "open_item", ...lines: ReadonlyArray<string>) =>
            onboarding.stage({
              ...scope,
              sourceInstance: "accurate-prod",
              objectKind,
              mappingRevision:
                objectKind === "party" ? PartyMappingRevision : OpenItemMappingRevision,
              csv: lines.join("\n"),
            })

          const rehearse = (batchId: string) => onboarding.rehearse({ ...scope, batchId })

          const load = (...args: Parameters<typeof stage>) =>
            Effect.gen(function* () {
              const { summary } = yield* stage(...args)
              const rehearsed = yield* rehearse(summary.batch.id)

              return rehearsed.invalid > 0
                ? { errors: rehearsed.batch.rehearsal!.errors.map((error) => error.code) }
                : {
                    created: (yield* onboarding.apply({ ...scope, batchId: summary.batch.id }))
                      .created,
                  }
            })

          const header =
            "source_id,legal_entity,party_source_id,kind,number,document_date,due_date,currency,open_amount,opened_on"

          yield* load(
            "party",
            "source_id,kind,name,role",
            "C-1,organization,PT Satu,customer",
            "S-1,organization,PT Dua,supplier",
          )

          // ---- What the file itself gets wrong.
          assert.deepStrictEqual(
            yield* load(
              "open_item",
              header,
              "1,Fixture Trading,C-1,invoice,A-1,2026-02-01,2026-03-01,IDR,10,2026-03-31",
              "2,Fixture Trading,C-1,customer_invoice,A-2,2026-02-01,,IDR,10,2026-03-31",
              "3,Fixture Trading,C-1,customer_invoice,A-3,2026-02-01,2026-03-01,Rp,1.500,2026-03-31",
              "4,Fixture Trading,C-1,customer_invoice,A-4,2026-02-01,2026-03-01,IDR,0,2026-01-31",
            ),
            {
              errors: [
                "amount_invalid",
                "currency_invalid",
                "date_invalid",
                "document_kind_invalid",
              ],
            },
          )

          // ---- What the owners would refuse.
          const rows = [
            "11,Fixture Trading,C-1,customer_invoice,A-1,2026-02-01,2026-03-01,IDR,1500.50,2026-03-31",
            "12,fixture trading,S-1,supplier_bill,F-1,2026-02-01,2026-04-01,IDR,700,2026-03-31",
          ]

          assert.deepStrictEqual(
            yield* load(
              "open_item",
              header,
              ...rows.map((row) => row.replace("IDR", "USD").replace("S-1", "S-9")),
            ),
            { errors: ["currency_mismatch", "legal_entity_unknown", "party_unknown"] },
          )

          const fit = rows.map((row) => row.replace("fixture trading", "Fixture Trading"))
          assert.deepStrictEqual(yield* load("open_item", header, ...fit), { created: 2 })

          const open = (side: "receivable" | "payable") =>
            Effect.map(billing.listOpenItems({ ...legal, side, asOf: "2026-03-31" }), (items) =>
              items.map((item) => [item.number, item.dueDate, item.openAmount]),
            )

          assert.deepStrictEqual(yield* open("receivable"), [["A-1", "2026-03-01", "1500.50"]])
          assert.deepStrictEqual(yield* open("payable"), [["F-1", "2026-04-01", "700.00"]])

          // The same document under another source id is not a second debt.
          assert.deepStrictEqual(yield* load("open_item", header, fit[0]!.replace("11,", "13,")), {
            errors: ["document_taken"],
          })
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              chain,
              OnboardingLive.pipe(Layer.provide(Layer.merge(chain, XlsxReaderLive))),
            ),
          ),
        )
      }),
    ),
  { timeout: 60_000 },
)
