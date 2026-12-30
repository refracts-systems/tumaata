import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"

import { AccountingCapabilities } from "../../erp/modules/accounting/mod.ts"
import {
  BillingCapabilities,
  BillingOpeningService,
  BillingService,
  BillVarianceSubject,
  SupplierInvoiceAlreadyBilled,
} from "../../erp/modules/billing/mod.ts"
import { InventoryCapabilities } from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities } from "../../erp/modules/party/mod.ts"
import { ProcurementCapabilities } from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities } from "../../erp/modules/product/mod.ts"
import { SettlementCapabilities, SettlementService } from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities, ApprovalService } from "../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"
import { purchasingFixture } from "../support/purchasing-fixture.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const clerk = person("payables")
const manager = person("finance-manager")
const day = "2026-12-20"

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

const capabilities = [
  AccountingCapabilities,
  ApprovalCapabilities,
  BillingCapabilities,
  InventoryCapabilities,
  PartyCapabilities,
  ProcurementCapabilities,
  ProductCapabilities,
  SettlementCapabilities,
  TaxCapabilities,
].flatMap((owner) => Object.values(owner))

const grantsIn = (tenantId: string) =>
  [clerk, manager].flatMap(({ userAccountId }) =>
    capabilities.map((capability) => ({ userAccountId, tenantId, capability })),
  )

// [BIL-BILL-4] ADR-0259
it.effect.skipIf(databaseUrl === undefined)(
  "refuses the same invoice number of a supplier until its bill is credited in full",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const scope = { principal: clerk, tenantId }

        yield* Effect.gen(function* () {
          const billing = yield* BillingService
          const opening = yield* BillingOpeningService
          const { supplier, order } = yield* purchasingFixture(scope, legalEntityId)
          const one = yield* supplier("PT Satu")
          const two = yield* supplier("PT Dua")
          const first = yield* order(one.accountId, { quantity: "10" })
          const second = yield* order(one.accountId, { quantity: "10" })
          const other = yield* order(two.accountId, { quantity: "10" })
          yield* first.receive("10", day)
          yield* second.receive("10", day)
          yield* other.receive("10", day)

          const bill = yield* first.bill("Inv 2026/001", { quantity: "4" }, day)

          // Another order, another day, capital letters, and spaces make no difference.
          const twice = yield* Effect.flip(second.bill("INV2026/001 ", { quantity: "5" }, day))
          assert.instanceOf(twice, SupplierInvoiceAlreadyBilled)
          assert.deepInclude(twice, { billId: bill.id, number: bill.number })
          assert.strictEqual(
            (yield* billing.listDocuments({ ...scope, legalEntityId, partyId: one.partyId }))
              .length,
            1,
          )

          // Another supplier may use the number, and so may another number of this one.
          yield* other.bill("INV2026/001", { quantity: "5" }, day)
          yield* second.bill("INV2026/002", { quantity: "5" }, day)

          // Of two at once only one succeeds.
          const race = yield* Effect.all(
            [
              refusal(first.bill("INV-RACE", { quantity: "1" }, day)),
              refusal(second.bill("inv-race", { quantity: "1" }, day)),
            ],
            { concurrency: 2 },
          )

          assert.deepStrictEqual(race.toSorted(), [null, "SupplierInvoiceAlreadyBilled"].toSorted())

          // A credit of a part keeps the number; the rest frees it for the right bill.
          const credit = (quantity: string) =>
            billing.creditInvoice({
              ...scope,
              invoiceId: bill.id,
              creditDate: day,
              lines: [{ invoiceLineId: bill.lines[0]!.id, quantity }],
            })

          yield* credit("3")
          assert.strictEqual(
            yield* refusal(second.bill("INV2026/001", { quantity: "2" }, day)),
            "SupplierInvoiceAlreadyBilled",
          )
          yield* credit("1")
          yield* second.bill("INV2026/001", { quantity: "2" }, day)

          // The previous system has the same papers.
          const item = (number: string) => ({
            kind: "supplier_bill" as const,
            legalEntityId,
            partyId: one.partyId,
            number,
            invoiceDate: "2026-11-01",
            dueDate: "2026-12-01",
            openedOn: "2026-12-01",
            openAmount: "10.00",
            currency: "IDR",
          })

          const load = (number: string) =>
            opening.loadItem({ ...scope, invoiceId: uuidv7(), ...item(number) })

          assert.deepStrictEqual(
            yield* opening.checkItems({ ...scope, items: [item("inv2026/001"), item("LAMA-7")] }),
            ["already_loaded", null],
          )
          assert.strictEqual(yield* refusal(load("inv2026/001")), "OpeningItemAlreadyLoaded")
          yield* load("LAMA-7")
          assert.strictEqual(
            yield* refusal(second.bill("lama-7", { quantity: "1" }, day)),
            "SupplierInvoiceAlreadyBilled",
          )
        }).pipe(Effect.provide(erpChainLayers(client, grantsIn(tenantId))))
      }),
    ),
  { timeout: 120_000 },
)

const tenth = "2026-12-10"

// [BIL-BILL-2] [BIL-SET-1] ADR-0260
it.effect.skipIf(databaseUrl === undefined)(
  "posts a bill that differs, holds its payment, and ends the hold when the reason is gone",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const scope = { principal: clerk, tenantId }

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService
          const billing = yield* BillingService
          const settlement = yield* SettlementService
          const { supplier, order, balance } = yield* purchasingFixture(scope, legalEntityId)
          const vendor = yield* supplier("PT Satu")

          const held = billing
            .listHeldBills({ ...scope, legalEntityId })
            .pipe(Effect.map((bills) => bills.map(({ invoiceId }) => invoiceId)))

          const askedFor = (billId: string) =>
            approvals.getForSubject({
              ...scope,
              subjectType: BillVarianceSubject,
              subjectId: billId,
            })

          const pay = (invoiceId: string, amount: string) =>
            settlement.makePayment({
              ...scope,
              legalEntityId,
              partyId: vendor.partyId,
              paymentDate: day,
              amount,
              allocations: [{ invoiceId, amount }],
            })

          // ---- Nothing holds a bill within 2 percent of the order: 101.99 for 100.00.
          const close = yield* order(vendor.accountId, { quantity: "1" })
          yield* close.receive("1", tenth)
          const near = yield* close.bill("DEKAT", { quantity: "1", unitPrice: "101.99" }, tenth)
          yield* pay(near.id, "101.99")

          // ---- Four of ten units are here. Nobody can be asked yet, because there is no policy.
          const first = yield* order(vendor.accountId, { quantity: "10" })
          yield* first.receive("4", tenth)
          const early = yield* first.bill("AWAL", { quantity: "10", unitPrice: "101.00" }, tenth)
          assert.strictEqual(early.total, "1010.00")
          assert.strictEqual(yield* balance("goods_received_not_invoiced", day), "600.00")
          assert.strictEqual(yield* refusal(pay(early.id, "1010.00")), "BillPaymentHeld")

          assert.deepInclude((yield* billing.listHeldBills({ ...scope, legalEntityId }))[0], {
            invoiceId: early.id,
            quantityDifference: "606.00",
            priceDifference: "4.00",
            tolerance: "20.00",
            atStake: "610.00",
            similarInvoiceId: null,
            approval: null,
          })

          const again = { ...scope, billId: early.id, reason: "Sisanya dikirim besok" }
          assert.strictEqual(
            yield* refusal(billing.requestBillVariance(again)),
            "BillVariancePolicyMissing",
          )
          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...scope,
            subjectType: BillVarianceSubject,
            threshold: "0.00",
            approverCapability: ProcurementCapabilities.purchaseOrderApprove,
          })
          assert.deepInclude((yield* billing.requestBillVariance(again)).approval, {
            status: "pending",
            amount: "610.00",
            reason: "AWAL: Sisanya dikirim besok",
          })

          // The goods come in two parts. The second ends the hold and closes the request; what is
          // left is 10.00 of price, within the tolerance. Nothing stays on goods received not invoiced.
          yield* first.receive("3", tenth)
          assert.deepStrictEqual(yield* held, [early.id])
          yield* first.receive("3", tenth)
          assert.deepStrictEqual(yield* held, [])
          assert.isNull(yield* askedFor(early.id))
          assert.strictEqual(yield* balance("goods_received_not_invoiced", day), "0.00")
          assert.strictEqual(yield* balance("purchase_price_variance", day), "11.99")
          yield* pay(early.id, "1010.00")
          assert.deepStrictEqual(yield* billing.requestBillVariance(again), {
            billId: early.id,
            amount: "0.00",
            approval: null,
          })

          // ---- Units go to the bills in the order they came; a credit note gives the rest back.
          const second = yield* order(vendor.accountId, { quantity: "10" })
          const older = yield* second.bill("LAMA-1", { quantity: "5" }, tenth)
          const newer = yield* second.bill("BARU-22", { quantity: "5" }, tenth)
          yield* second.receive("5", tenth)
          assert.deepStrictEqual(yield* held, [newer.id])

          const credit = (bill: typeof newer, quantity: string) =>
            billing.creditInvoice({
              ...scope,
              invoiceId: bill.id,
              creditDate: day,
              lines: [{ invoiceLineId: bill.lines[0]!.id, quantity }],
            })

          yield* credit(newer, "2")
          assert.deepStrictEqual(yield* held, [newer.id])

          // A hold that somebody rejected stays, and the credit note still ends it.
          const rejected = yield* askedFor(newer.id)
          assert.strictEqual(rejected?.requestedBy, clerk.userAccountId)
          yield* approvals.decide({
            principal: manager,
            tenantId,
            requestId: rejected!.id,
            decision: "reject",
            reason: "Belum datang",
          })
          assert.strictEqual(yield* refusal(pay(newer.id, "1.00")), "BillPaymentHeld")
          yield* credit(newer, "3")
          assert.deepStrictEqual(yield* held, [])
          yield* pay(older.id, "500.00")

          // ---- A higher price is held too, until the approver answers for exactly the difference.
          const third = yield* order(vendor.accountId, { quantity: "10" })
          yield* third.receive("10", tenth)
          const dear = yield* third.bill("MAHAL", { quantity: "10", unitPrice: "110.00" }, tenth)

          assert.strictEqual(
            yield* refusal(
              settlement.requestPayment({
                ...scope,
                paymentId: uuidv7(),
                legalEntityId,
                partyId: vendor.partyId,
                paymentDate: day,
                amount: "1100.00",
                allocations: [{ invoiceId: dear.id, amount: "1100.00" }],
                reason: "Bayar",
              }),
            ),
            "BillPaymentHeld",
          )

          const asked = yield* askedFor(dear.id)
          assert.strictEqual(asked?.amount, "100.00")
          const release = { principal: manager, tenantId, requestId: asked!.id }
          yield* approvals.decide({ ...release, decision: "approve" })
          assert.deepStrictEqual(yield* held, [])

          // Taken back, it holds the bill again; once the bill is paid the release stands.
          yield* approvals.takeBackDecision(release)
          assert.lengthOf(yield* held, 1)
          yield* approvals.decide({ ...release, decision: "approve" })
          yield* pay(dear.id, "1100.00")
          assert.strictEqual(
            yield* refusal(approvals.takeBackDecision(release)),
            "ApprovalDecisionUsed",
          )

          // ---- A legal entity sets its own tolerance for the bills that come after.
          const tolerance = { percent: "20.00", amount: "1000.00" }
          assert.deepStrictEqual(yield* billing.getBillTolerance({ ...scope, legalEntityId }), {
            percent: "2.00",
            amount: "500000.00",
          })
          yield* billing.configureBillTolerance({
            reason: "Agreed with finance",
            ...scope,
            legalEntityId,
            ...tolerance,
          })
          assert.deepStrictEqual(
            yield* billing.getBillTolerance({ ...scope, legalEntityId }),
            tolerance,
          )

          // ---- The same date and total, one character apart: a second look before the money goes.
          const fourth = yield* order(vendor.accountId, { quantity: "10" })
          yield* fourth.receive("10", tenth)
          const original = yield* fourth.bill("FKT-118", { quantity: "3" }, tenth)
          yield* fourth.bill("FKT-200", { quantity: "3" }, tenth)
          const lookalike = yield* fourth.bill("FKT-113", { quantity: "3" }, tenth)
          const [found] = yield* billing.listHeldBills({ ...scope, legalEntityId })
          assert.deepInclude(found, {
            invoiceId: lookalike.id,
            similarInvoiceId: original.id,
            quantityDifference: "0.00",
            atStake: "300.00",
          })

          // It is no second one any more once the first is credited in full.
          yield* credit(original, "3")
          assert.deepStrictEqual(yield* held, [])
          yield* pay(lookalike.id, "300.00")

          // What held a bill is evidence.
          const rewritten = yield* Effect.flip(
            Effect.tryPromise({
              try: () => client`update billing.bill_holds set tolerance = 0`,
              catch: (error) => error,
            }),
          )

          assert.strictEqual(postgresConstraint(rewritten), "billing_bill_hold_immutable")
        }).pipe(Effect.provide(erpChainLayers(client, grantsIn(tenantId))))
      }),
    ),
  { timeout: 120_000 },
)

// [BIL-BILL-5] ADR-0261
it.effect.skipIf(databaseUrl === undefined)(
  "warns, holds, or refuses a bill that looks like another, as the legal entity chose",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const scope = { principal: clerk, tenantId }
        const legal = { ...scope, legalEntityId }

        yield* Effect.gen(function* () {
          const billing = yield* BillingService
          const opening = yield* BillingOpeningService
          const settlement = yield* SettlementService
          const { supplier, order } = yield* purchasingFixture(scope, legalEntityId)
          const vendor = yield* supplier("PT Satu")
          const { receive, bill } = yield* order(vendor.accountId, { quantity: "100" })
          yield* receive("100", tenth)

          const held = billing
            .listHeldBills(legal)
            .pipe(Effect.map((bills) => bills.map(({ invoiceId }) => invoiceId)))

          const check = (supplierReference: string, total: string) =>
            billing.checkSupplierInvoice({
              ...legal,
              partyId: vendor.partyId,
              supplierReference,
              billDate: tenth,
              total,
            })

          const defaults = {
            sameNumber: "refuse",
            otherWriting: "hold",
            oneCharacter: "hold",
            sameDayTotal: "warn",
          } as const

          assert.deepStrictEqual(yield* billing.getBillLookalikeRules(legal), {
            ...defaults,
            configuredBy: null,
            configuredAt: null,
          })

          // ---- The same date and total under quite another number: a mark, and it can be paid.
          const first = yield* bill("FKT-118", { quantity: "3" }, tenth)

          const likeFirst = {
            billId: first.id,
            number: first.number,
            supplierReference: "FKT-118",
          }

          const warning = {
            ...likeFirst,
            kind: "same_day_total",
            action: "warn",
            exceptionId: null,
          } as const

          assert.deepStrictEqual(yield* check("KW/77", "300"), [warning])
          assert.deepStrictEqual(yield* check("KW/77", "301"), [])
          const marked = yield* bill("KW/77", { quantity: "3" }, tenth)
          assert.deepStrictEqual(yield* held, [])
          assert.deepStrictEqual(
            yield* billing.listBillLookalikes({ ...legal, billId: marked.id }),
            [
              {
                billId: marked.id,
                number: marked.number,
                partyId: vendor.partyId,
                supplierReference: "KW/77",
                total: "300.00",
                earlier: warning,
              },
            ],
          )
          yield* settlement.makePayment({
            ...legal,
            partyId: vendor.partyId,
            paymentDate: day,
            amount: "300.00",
            allocations: [{ invoiceId: marked.id, amount: "300.00" }],
          })

          // The other cases say what will happen before the bill is posted.
          assert.deepInclude((yield* check("fkt-118 ", "1"))[0], {
            kind: "same_number",
            action: "refuse",
          })
          assert.deepInclude((yield* check("FKT0118", "1"))[0], {
            kind: "other_writing",
            action: "hold",
          })

          // ---- A stricter and a milder choice, from the next bill on.
          yield* billing.configureBillLookalikeRules({
            reason: "Agreed with finance",
            ...legal,
            sameNumber: "hold",
            otherWriting: "warn",
            oneCharacter: "hold",
            sameDayTotal: "refuse",
          })
          const changed = yield* billing.getBillLookalikeRules(legal)
          assert.deepInclude(changed, { sameNumber: "hold", configuredBy: clerk.userAccountId })
          assert.isNotNull(changed.configuredAt)

          const refused = yield* Effect.flip(bill("LAIN-9", { quantity: "3" }, tenth))
          assert.instanceOf(refused, SupplierInvoiceAlreadyBilled)
          assert.deepInclude(refused, { billId: first.id, kind: "same_day_total" })

          yield* bill("FKT0118", { quantity: "1" }, tenth)
          assert.deepStrictEqual(yield* held, [])

          // ---- The same number is posted now, and waits until every bill it looks like is gone.
          const second = yield* bill("FKT-118", { quantity: "2" }, tenth)
          const third = yield* bill("fkt-118", { quantity: "4" }, tenth)
          assert.deepStrictEqual(yield* held, [third.id, second.id])

          const credit = ({ id, lines }: typeof first) =>
            billing.creditInvoice({
              ...scope,
              invoiceId: id,
              creditDate: day,
              lines: [{ invoiceLineId: lines[0]!.id, quantity: lines[0]!.quantity }],
            })

          // An opening item is refused whatever the legal entity chose.
          const load = opening.loadItem({
            ...legal,
            invoiceId: uuidv7(),
            kind: "supplier_bill",
            partyId: vendor.partyId,
            number: "FKT-118",
            invoiceDate: "2026-11-01",
            dueDate: "2026-12-01",
            openedOn: "2026-12-01",
            openAmount: "10.00",
            currency: "IDR",
          })

          yield* credit(first)
          assert.deepStrictEqual(yield* held, [third.id])
          assert.strictEqual(yield* refusal(load), "OpeningItemAlreadyLoaded")
          yield* credit(second)
          assert.deepStrictEqual(yield* held, [])
          assert.strictEqual(yield* refusal(load), "OpeningItemAlreadyLoaded")
          yield* credit(third)
          yield* load

          // ---- PostgreSQL keeps the limit, the changes, and what was found.
          const refusedBy = [
            () => client`insert into billing.bill_lookalike_rules
              (id, tenant_id, legal_entity_id, same_number, other_writing, one_character, same_day_total, configured_by)
              values (${uuidv7()}, ${tenantId}, ${legalEntityId}, 'warn', 'warn', 'warn', 'warn', 'x')`,
            () => client`delete from billing.bill_lookalike_rules`,
            () => client`update billing.bill_lookalikes set action = 'warn'`,
          ].map((run) =>
            Effect.tryPromise({ try: run, catch: (error) => error }).pipe(
              Effect.flip,
              Effect.map(postgresConstraint),
            ),
          )

          assert.deepStrictEqual(yield* Effect.all(refusedBy), [
            "bill_lookalike_rules_values_check",
            "billing_bill_lookalike_rule_immutable",
            "billing_bill_lookalike_immutable",
          ])
        }).pipe(Effect.provide(erpChainLayers(client, grantsIn(tenantId))))
      }),
    ),
  { timeout: 120_000 },
)

// [BIL-BILL-6] ADR-0264
it.effect.skipIf(databaseUrl === undefined)(
  "treats the bills of one supplier differently until the last day of its exception",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const scope = { principal: clerk, tenantId }
        const legal = { ...scope, legalEntityId }
        yield* TestClock.setTime(Date.parse("2026-12-20T03:00:00Z"))

        yield* Effect.gen(function* () {
          const billing = yield* BillingService
          const { supplier, order } = yield* purchasingFixture(scope, legalEntityId)
          const one = yield* supplier("PT Beruntun")
          const two = yield* supplier("PT Lain")
          const own = yield* order(one.accountId, { quantity: "50" })
          const other = yield* order(two.accountId, { quantity: "50" })
          yield* own.receive("50", tenth)
          yield* other.receive("50", tenth)

          const held = billing
            .listHeldBills(legal)
            .pipe(Effect.map((bills) => bills.map(({ invoiceId }) => invoiceId)))

          const exception = {
            ...legal,
            partyId: one.partyId,
            validTo: "2026-12-31",
            reason: "Nomornya berurutan tiap pengiriman",
            lookalikes: { oneCharacter: "warn" as const },
          }

          // It has an end, at most a year away, and it is about a party that exists.
          for (const validTo of ["2026-12-19", "2027-12-22"]) {
            assert.strictEqual(
              yield* refusal(billing.setBillException({ ...exception, validTo })),
              "BillExceptionPeriodInvalid",
            )
          }

          assert.strictEqual(
            yield* refusal(billing.setBillException({ ...exception, partyId: uuidv7() })),
            "PartyNotFound",
          )

          // The limits of the legal entity are those of a supplier too, and one case has to differ.
          assert.strictEqual(
            yield* refusal(billing.setBillException({ ...exception, lookalikes: {} })),
            "SchemaError",
          )

          const tooMild = yield* Effect.flip(
            Effect.tryPromise({
              try: () => client`
                insert into billing.bill_exceptions
                  (id, tenant_id, legal_entity_id, party_id, same_number, valid_to, reason, configured_by)
                values (${uuidv7()}, ${tenantId}, ${legalEntityId}, ${one.partyId}, 'warn', '2026-12-31', 'x', 'x')
              `,
              catch: (error) => error,
            }),
          )

          assert.strictEqual(postgresConstraint(tooMild), "bill_exceptions_values_check")

          const [set] = yield* billing.setBillException(exception)
          assert.deepInclude(set, {
            partyId: one.partyId,
            lookalikes: { oneCharacter: "warn" },
            validTo: "2026-12-31",
            configuredBy: clerk.userAccountId,
            state: "counts",
          })

          // Neighbouring numbers of this supplier only leave a mark; those of another are held.
          yield* own.bill("A-101", { quantity: "3" }, tenth)
          const marked = yield* own.bill("A-102", { quantity: "3" }, tenth)
          yield* other.bill("A-101", { quantity: "3" }, tenth)
          const waiting = yield* other.bill("A-102", { quantity: "3" }, tenth)
          assert.deepStrictEqual(yield* held, [waiting.id])

          const found = yield* billing.listBillLookalikes({ ...legal, billId: marked.id })
          assert.deepStrictEqual(
            found.map(({ earlier }) => [earlier.kind, earlier.action, earlier.exceptionId]),
            [["one_character", "warn", set!.id]],
          )

          // A case that the exception leaves out follows the legal entity.
          assert.strictEqual(
            yield* refusal(own.bill("a-101", { quantity: "1" }, tenth)),
            "SupplierInvoiceAlreadyBilled",
          )

          // After its last day the setting of the legal entity counts again.
          yield* TestClock.setTime(Date.parse("2026-12-31T23:00:00Z"))
          yield* own.bill("A-103", { quantity: "4" }, tenth)
          yield* own.bill("A-104", { quantity: "4" }, tenth)
          assert.deepStrictEqual(yield* held, [waiting.id])
          yield* TestClock.setTime(Date.parse("2027-01-01T00:00:00Z"))
          yield* own.bill("A-105", { quantity: "5" }, tenth)
          const late = yield* own.bill("A-106", { quantity: "5" }, tenth)
          assert.sameMembers([...(yield* held)], [waiting.id, late.id])

          // Somebody decides it again, changes it, and ends it before its day.
          const again = { ...exception, validTo: "2027-06-30" }
          yield* billing.setBillException(again)
          yield* billing.setBillException({ ...again, lookalikes: { oneCharacter: "refuse" } })
          assert.strictEqual(
            yield* refusal(own.bill("A-107", { quantity: "5" }, tenth)),
            "SupplierInvoiceAlreadyBilled",
          )

          const ending = { ...legal, partyId: one.partyId, reason: "Pola nomornya sudah berubah" }
          yield* billing.endBillException(ending)
          const history = yield* billing.endBillException(ending)
          assert.deepStrictEqual(
            history.map(({ state }) => state),
            ["ending", "replaced", "replaced", "replaced"],
          )
          assert.lengthOf(yield* billing.listBillExceptions({ ...legal, partyId: two.partyId }), 0)
          yield* own.bill("A-107", { quantity: "5" }, tenth)

          const rewritten = yield* Effect.flip(
            Effect.tryPromise({
              try: () => client`update billing.bill_exceptions set valid_to = '2099-12-31'`,
              catch: (error) => error,
            }),
          )

          assert.strictEqual(postgresConstraint(rewritten), "billing_bill_exception_immutable")
        }).pipe(Effect.provide(erpChainLayers(client, grantsIn(tenantId))))
      }),
    ),
  { timeout: 120_000 },
)
