import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import { BillingCapabilities, BillingService } from "../../erp/modules/billing/mod.ts"
import { InventoryCapabilities, InventoryService } from "../../erp/modules/inventory/mod.ts"
import {
  PartyCapabilities,
  PartyContactService,
  PartyService,
} from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  OrderAdvancesService,
  SettlementCapabilities,
  SettlementService,
} from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities, TaxService } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities } from "../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const clerk = person("finance-manager")
const cashier = person("cashier")
const day = "2026-12-20"
const later = "2026-12-22"

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, {
    onSuccess: () => null,
    onFailure: (error) => ("reason" in error ? error.reason : error._tag),
  })

// [SET-REV-1] [SET-REL-1] [BIL-SET-1] ADR-0209 ADR-0216
it.effect.skipIf(databaseUrl === undefined)(
  "undoes a payment that bounced or was wrong, with everything it settled, used, or gave back",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const all = [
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

        const layers = erpChainLayers(
          client,
          all.flatMap((capability) => [
            { ...clerk, tenantId, capability },
            ...(capability === SettlementCapabilities.paymentReverse
              ? []
              : [{ ...cashier, tenantId, capability }]),
          ]),
        )

        yield* Effect.gen(function* () {
          const scope = { principal: clerk, tenantId }
          const ledger = yield* GeneralLedgerService
          const billing = yield* BillingService
          const settlement = yield* SettlementService
          const party = yield* PartyService
          const products = yield* ProductService
          const inventory = yield* InventoryService
          const tax = yield* TaxService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const advances = yield* OrderAdvancesService

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })

          const input = yield* tax.createTaxCode({
            ...scope,
            code: "IN11",
            name: "IN11",
            rate: "11",
            direction: "purchase",
          })

          const bank = (yield* ledger.listPostingRules({ ...scope, legalEntityId })).find(
            ({ role }) => role === "cash",
          )!

          const advice = yield* products.createProduct({
            ...scope,
            code: "KONSULTASI",
            name: "Konsultasi",
            type: "service",
          })

          const vendor = yield* party.create({ ...scope, kind: "organization", name: "PT Jasa" })
          yield* party.assignRole({ ...scope, partyId: vendor.id, role: "supplier" })

          const contacts = yield* PartyContactService

          const { id: payeeAccountId } = yield* contacts.addBankAccount({
            ...scope,
            partyId: vendor.id,
            bankName: "Bank Central",
            accountNumber: "111",
            accountHolder: "PT Jasa",
            currency: "IDR",
          })

          const relationship = yield* party.createRelationship({
            ...scope,
            partyId: vendor.id,
            legalEntityId,
            kind: "supplier",
          })

          const supplier = yield* procurement.createSupplierAccount({
            ...scope,
            supplierRelationshipId: relationship.id,
          })

          /** An order for advice of 100.00 with VAT, received and billed. */
          const ordered = Effect.fnUntraced(function* (supplierReference: string) {
            const { purchaseOrderId } = yield* purchasing.draftPurchaseOrder({
              ...scope,
              supplierAccountId: supplier.id,
              currency: "IDR",
              lines: [
                { productId: advice.id, quantity: "1", unitPrice: "100.00", taxCodeId: input.id },
              ],
            })

            const { lines } = yield* purchasing.releasePurchaseOrder({
              ...scope,
              purchaseOrderId,
              idempotencyKey: supplierReference,
            })

            const line = { purchaseOrderLineId: lines[0]!.purchaseOrderLineId, quantity: "1" }
            yield* purchasing.receiveValued({
              ...scope,
              purchaseOrderId,
              warehouseId: main.id,
              receiptDate: day,
              lines: [line],
            })

            const bill = yield* billing.billPurchaseOrder({
              ...scope,
              purchaseOrderId,
              billDate: day,
              supplierReference,
              lines: [{ ...line, unitPrice: "100.00" }],
            })

            return { purchaseOrderId, bill }
          })

          const entity = { ...scope, legalEntityId, partyId: vendor.id }

          const reverse = (paymentId: string, reversedOn = later, reason = "Giro ditolak") =>
            settlement.reversePayment({ ...scope, paymentId, reversedOn, reason })

          const openOf = (invoiceId: string) =>
            billing
              .getDocument({ ...scope, invoiceId })
              .pipe(Effect.map(({ openAmount }) => openAmount))

          /** What the books hold of cash, payables, and advances, and what aging says of payables. */
          const books = (asOf = later) =>
            Effect.gen(function* () {
              const roles = yield* Effect.forEach(
                ["cash", "payable", "supplier_advance"] as const,
                (role) => ledger.roleBalance({ ...scope, legalEntityId, role, asOf }),
              )

              const { totals } = yield* settlement.aging({
                ...scope,
                legalEntityId,
                side: "payable",
                asOf,
              })

              return [...roles.map(({ balance }) => balance), totals.total]
            })

          // ---- A payment of a bill, seen on the bank statement, comes back two days later.
          const { bill } = yield* ordered("J-1")

          const paid = yield* settlement.makePayment({
            ...entity,
            paymentDate: day,
            amount: "120.00",
            cashAccountId: bank.accountId,
            allocations: [{ invoiceId: bill.id, amount: "111.00" }],
          })

          assert.deepStrictEqual(yield* books(), ["-120.00", "9.00", "0.00", "-9.00"])

          yield* settlement.importBankStatement({
            ...scope,
            legalEntityId,
            bankAccountId: bank.accountId,
            sourceName: "des.csv",
            content: `date,description,reference,amount\n${day},Giro,,-120.00\n${later},Tolakan,,120.00`,
          })

          const waiting = settlement
            .bankReconciliation({ ...scope, legalEntityId, bankAccountId: bank.accountId })
            .pipe(
              Effect.map(({ lines, payments }) => ({
                lines: lines.map(({ id }) => id),
                payments: payments.map(({ direction, paymentDate, unmatchedCash }) => [
                  direction,
                  paymentDate,
                  unmatchedCash,
                ]),
              })),
            )

          const before = yield* waiting
          assert.deepStrictEqual(before.payments, [["outgoing", day, "120.00"]])
          const [out, back] = before.lines

          const match = (lineId: string, amount = "120.00") =>
            settlement.matchBankLine({ ...scope, lineId, paymentId: paid.id, amount })

          assert.strictEqual(yield* refusal(match(back!)), "direction")
          const matched = yield* match(out!)

          assert.deepStrictEqual(
            [
              yield* refusal(
                settlement.reversePayment({
                  principal: cashier,
                  tenantId,
                  paymentId: paid.id,
                  reversedOn: later,
                  reason: "Giro ditolak",
                }),
              ),
              yield* refusal(reverse(paid.id, "2026-12-19")),
              yield* refusal(reverse(uuidv7())),
            ],
            ["AuthorizationDenied", "before_use", "PaymentNotFound"],
          )

          // Twice at once undoes it once.
          const [undone, again] = yield* Effect.all([reverse(paid.id), reverse(paid.id)], {
            concurrency: 2,
          })

          assert.deepStrictEqual(again, undone)
          assert.deepStrictEqual(
            [undone.unallocatedAmount, undone.reversal?.reversedOn, undone.reversal?.reversedBy],
            ["0.00", later, clerk.userAccountId],
          )
          assert.strictEqual(
            yield* refusal(reverse(paid.id, later, "Salah catat")),
            "already_reversed",
          )
          assert.strictEqual(yield* openOf(bill.id), "111.00")
          assert.deepStrictEqual(yield* books(), ["0.00", "-111.00", "0.00", "111.00"])
          // On the day of the payment it still counted.
          assert.deepStrictEqual(yield* books(day), ["-120.00", "9.00", "0.00", "-9.00"])

          // ---- The money that came back waits for its own line.
          assert.deepStrictEqual((yield* waiting).payments, [["incoming", later, "120.00"]])
          assert.strictEqual(yield* refusal(match(back!, "120.01")), "BankMatchExceedsAvailable")
          yield* match(back!)
          assert.deepStrictEqual(yield* waiting, { lines: [], payments: [] })
          // A wrong entry that no bank line knows leaves nothing to match.
          yield* settlement.reverseBankMatch({ ...scope, matchId: matched.id })
          assert.deepStrictEqual((yield* waiting).payments, [["outgoing", day, "120.00"]])
          yield* match(out!)

          assert.strictEqual(
            yield* refusal(
              settlement.allocatePayment({
                ...scope,
                paymentId: paid.id,
                allocatedOn: later,
                allocations: [{ invoiceId: bill.id, amount: "1.00" }],
              }),
            ),
            "AllocationExceedsPayment",
          )

          // ---- The bill is paid again, by an advance that is partly used and partly given back.
          const next = yield* ordered("J-202")
          const orderId = next.purchaseOrderId

          const advance = yield* advances.payForPurchaseOrder({
            ...scope,
            payeeAccountId,
            orderId,
            paymentDate: day,
            amount: "100.00",
          })

          yield* settlement.allocatePayment({
            ...scope,
            paymentId: advance.id,
            allocatedOn: later,
            allocations: [{ invoiceId: next.bill.id, amount: "70.00" }],
          })

          const credit = yield* billing.creditInvoice({
            ...scope,
            invoiceId: next.bill.id,
            creditDate: later,
            lines: [{ invoiceLineId: next.bill.lines[0]!.id, quantity: "1" }],
          })

          assert.strictEqual(yield* openOf(credit.id), "70.00")

          const givenBack = {
            ...entity,
            direction: "incoming" as const,
            paymentDate: later,
            claims: [
              { paymentId: advance.id, amount: "30.00" },
              { creditNoteId: credit.id, amount: "70.00" },
            ],
          }

          // [SET-PAYEE-2] Money that comes in goes to no account of the supplier.
          assert.strictEqual(
            yield* refusal(settlement.refund({ ...givenBack, payeeAccountId })),
            "money_comes_in",
          )

          const refund = yield* settlement.refund(givenBack)

          assert.deepStrictEqual(yield* books(), ["0.00", "-111.00", "0.00", "111.00"])

          const advanced = advances
            .ofPurchaseOrder({ ...scope, orderId })
            .pipe(
              Effect.map(({ received, used, refunded, available }) => [
                received,
                used,
                refunded,
                available,
              ]),
            )

          assert.deepStrictEqual(yield* advanced, ["100.00", "70.00", "30.00", "0.00"])

          // ---- What a refund gave back has to be undone first.
          assert.strictEqual(yield* refusal(reverse(advance.id)), "refunded")
          assert.strictEqual((yield* reverse(refund.id)).reversal?.reason, "Giro ditolak")
          assert.strictEqual(yield* openOf(credit.id), "70.00")
          assert.deepStrictEqual(yield* advanced, ["100.00", "70.00", "0.00", "30.00"])
          assert.deepStrictEqual(yield* books(), ["-100.00", "-41.00", "30.00", "41.00"])

          // An advance goes back from both accounts, and the order can be paid ahead again.
          assert.strictEqual(yield* refusal(reverse(advance.id, "2026-12-21")), "before_use")
          yield* reverse(advance.id)
          assert.deepStrictEqual(yield* advanced, ["0.00", "0.00", "0.00", "0.00"])
          assert.strictEqual(yield* openOf(next.bill.id), "70.00")
          assert.deepStrictEqual(yield* books(), ["0.00", "-111.00", "0.00", "111.00"])
          yield* advances.payForPurchaseOrder({
            ...scope,
            payeeAccountId,
            orderId,
            paymentDate: later,
            amount: "111.00",
          })

          // ---- A customer sees the receipt and that it was undone.
          const receipt = yield* settlement.receivePayment({
            ...entity,
            paymentDate: day,
            amount: "50.00",
            allocations: [],
          })

          yield* reverse(receipt.id)

          const statement = (to: string) =>
            settlement
              .customerStatement({ ...entity, from: day, to })
              .pipe(
                Effect.map(({ entries, closingBalance }) => [
                  ...entries.map(({ kind, amount }) => [kind, amount]),
                  closingBalance,
                ]),
              )

          assert.deepStrictEqual(yield* statement(later), [
            ["payment", "-50.00"],
            ["reversal", "50.00"],
            "0.00",
          ])
          assert.deepStrictEqual(yield* statement(day), [["payment", "-50.00"], "-50.00"])

          // ---- One bill is taken off a payment that stays, and settled again with the right amount.
          const third = yield* ordered("J-3303")
          const cashBefore = (yield* books())[0]

          const release = (paymentId: string, invoiceId: string, releasedOn = later) =>
            settlement.releaseAllocation({
              ...scope,
              paymentId,
              invoiceId,
              releasedOn,
              reason: "Salah tagihan",
            })

          const settling = (paymentId: string, invoiceId: string, amount: string) =>
            settlement.allocatePayment({
              ...scope,
              paymentId,
              allocatedOn: later,
              allocations: [{ invoiceId, amount }],
            })

          const joint = yield* settlement.makePayment({
            ...entity,
            payeeAccountId,
            paymentDate: later,
            amount: "111.00",
            allocations: [
              { invoiceId: bill.id, amount: "100.00" },
              { invoiceId: third.bill.id, amount: "11.00" },
            ],
          })

          const paidBooks = yield* books()

          assert.deepStrictEqual(
            [
              yield* refusal(settling(joint.id, bill.id, "1.00")),
              yield* refusal(release(joint.id, next.bill.id)),
              yield* refusal(release(joint.id, bill.id, day)),
            ],
            ["AllocationExceedsPayment", "not_allocated", "before_allocation"],
          )

          // Twice at once releases it once, and only what the documents owe changes.
          const [taken, takenAgain] = yield* Effect.all(
            [release(joint.id, bill.id), release(joint.id, bill.id)],
            { concurrency: 2 },
          )

          assert.deepStrictEqual(takenAgain, taken)
          assert.strictEqual(taken.unallocatedAmount, "100.00")
          assert.deepStrictEqual(taken.allocations, [{ invoiceId: third.bill.id, amount: "11.00" }])
          assert.deepStrictEqual(taken.released, [
            {
              invoiceId: bill.id,
              amount: "100.00",
              releasedOn: later,
              reason: "Salah tagihan",
              releasedBy: clerk.userAccountId,
            },
          ])
          assert.strictEqual(yield* openOf(bill.id), "111.00")
          assert.deepStrictEqual(yield* books(), paidBooks)
          assert.deepStrictEqual(
            yield* settlement
              .listPayments({ ...scope, legalEntityId, invoiceId: bill.id })
              .pipe(Effect.map((found) => found.filter(({ id }) => id === joint.id))),
            [],
          )

          assert.strictEqual(
            yield* refusal(settling(joint.id, third.bill.id, "1.00")),
            "PaymentAlreadyAllocated",
          )
          yield* settling(joint.id, bill.id, "60.00")
          assert.strictEqual(yield* openOf(bill.id), "51.00")
          assert.deepStrictEqual(yield* books(), paidBooks)

          // An advance goes back to the advances of the supplier.
          const early = yield* advances.payForPurchaseOrder({
            ...scope,
            payeeAccountId,
            orderId: third.purchaseOrderId,
            paymentDate: later,
            amount: "50.00",
          })

          const held = yield* books()
          yield* settling(early.id, third.bill.id, "50.00")
          assert.notDeepEqual(yield* books(), held)
          yield* release(early.id, third.bill.id)
          assert.deepStrictEqual(yield* books(), held)

          // The whole payment is undone once, whatever was released of it before.
          yield* reverse(early.id)
          yield* reverse(joint.id)
          assert.strictEqual(yield* openOf(bill.id), "111.00")
          assert.strictEqual(yield* openOf(third.bill.id), "111.00")
          assert.strictEqual((yield* books())[0], cashBefore)
          assert.strictEqual(yield* refusal(release(joint.id, bill.id)), "reversed")

          // ---- PostgreSQL holds the same line.
          const refused = (statement: string) =>
            Effect.promise(() => client.unsafe(statement).then(() => null, postgresConstraint))

          const standing = yield* settlement.receivePayment({
            ...entity,
            paymentDate: later,
            amount: "5.00",
            allocations: [],
          })

          assert.deepStrictEqual(
            [
              yield* refused(`update settlement.payment_reversals set reason = 'x'`),
              yield* refused(`delete from settlement.payment_reversals`),
              yield* refused(`truncate settlement.payment_reversals`),
              yield* refused(`delete from settlement.allocation_releases`),
              yield* refused(
                `insert into settlement.payment_reversals
                   (tenant_id, payment_id, reversed_on, reason, journal_entry_id, reversed_by)
                 select tenant_id, id, payment_date, 'x', journal_entry_id, 'x'
                 from settlement.payments where id = '${standing.id}'`,
              ),
            ],
            [
              "settlement_posted_payments_immutable",
              "settlement_posted_payments_immutable",
              "settlement_posted_payments_immutable",
              "settlement_posted_payments_immutable",
              "settlement_payment_reversal_check",
            ],
          )
        }).pipe(Effect.provide(layers))
      }),
    ),
  { timeout: 120_000 },
)
