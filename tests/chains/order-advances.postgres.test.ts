import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import { BillingCapabilities, BillingService } from "../../erp/modules/billing/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import {
  PartyCapabilities,
  PartyContactService,
  PartyService,
} from "../../erp/modules/party/mod.ts"
import { OrderToCashService } from "../../erp/modules/process/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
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

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const clerk = person("clerk")
const collector = person("collector")
const day = "2026-12-20"
const later = "2026-12-22"

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [SAL-ADV-1] [SET-ADV-1] [SET-REFUND-1] [BIL-CREDIT-2] ADR-0200
it.effect.skipIf(databaseUrl === undefined)(
  "holds an order for its advance, uses it on the invoice, and gives back what was not used",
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
          SalesCapabilities,
          SettlementCapabilities,
          TaxCapabilities,
        ].flatMap((owner) => Object.values(owner))

        const grants = [
          ...all.map((capability) => ({ ...clerk, tenantId, capability })),
          // Collects and credits, but does not send money back.
          ...all.flatMap((capability) =>
            capability === SettlementCapabilities.refundPay
              ? []
              : [{ ...collector, tenantId, capability }],
          ),
        ]

        yield* Effect.gen(function* () {
          const scope = { principal: clerk, tenantId }
          const sales = yield* SalesService
          const orders = yield* SalesDocumentService
          const process = yield* OrderToCashService
          const advances = yield* OrderAdvancesService
          const billing = yield* BillingService
          const settlement = yield* SettlementService
          const inventory = yield* InventoryService
          const stock = yield* StockKeepingService
          const products = yield* ProductService
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const contacts = yield* PartyContactService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const tax = yield* TaxService

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })

          const related = Effect.fnUntraced(function* (role: "customer" | "supplier") {
            const { id } = yield* party.create({ ...scope, kind: "organization", name: role })
            yield* party.assignRole({ ...scope, partyId: id, role })
            yield* contacts.addAddress({
              ...scope,
              partyId: id,
              purpose: "billing",
              primary: true,
              line1: "Jl. Muka 1",
              city: "Jakarta",
              countryCode: "ID",
            })

            const relationship = yield* party.createRelationship({
              ...scope,
              partyId: id,
              legalEntityId,
              kind: role,
            })

            return { partyId: id, relationshipId: relationship.id }
          })

          const buyer = yield* related("customer")
          const vendor = yield* related("supplier")

          const customer = yield* orders.createPartyCustomer({
            ...scope,
            partyRelationshipId: buyer.relationshipId,
            email: "finance@pembeli.test",
          })

          const rate = (code: string, direction: "sales" | "purchase") =>
            tax.createTaxCode({ ...scope, code, name: code, rate: "11", direction })

          const output = yield* rate("OUT11", "sales")
          const input = yield* rate("IN11", "purchase")

          const service = yield* products.createProduct({
            ...scope,
            code: "PASANG",
            name: "Pemasangan",
            type: "service",
          })

          const widget = yield* products.createProduct({
            ...scope,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...scope, productId: widget.id })

          const ledgerOf = <
            Role extends
              | "cash"
              | "receivable"
              | "payable"
              | "customer_advance"
              | "supplier_advance",
          >(
            ...roles: ReadonlyArray<Role>
          ) =>
            Effect.forEach(roles, (role) =>
              ledger
                .roleBalance({ ...scope, legalEntityId, role, asOf: later })
                .pipe(Effect.map(({ balance }) => balance)),
            )

          /** What aging says is owed, which is what the control account holds. */
          const owed = (side: "receivable" | "payable", asOf = later) =>
            settlement
              .aging({ ...scope, legalEntityId, side, asOf })
              .pipe(Effect.map(({ totals }) => [totals.unapplied, totals.total]))

          /** A confirmed order of ten hours at 10.00 with tax. */
          const order = Effect.fnUntraced(function* () {
            const { id: quotationId } = yield* orders.draftQuotation({
              ...scope,
              today: day,
              customerId: customer.id,
              validUntil: later,
              currency: "IDR",
              lines: [
                { productId: service.id, quantity: "10", listPrice: "10.00", taxCodeId: output.id },
              ],
            })

            yield* orders.sendQuotation({ ...scope, quotationId })
            yield* orders.acceptQuotation({ ...scope, today: day, quotationId })
            const { orderId } = yield* orders.convertQuotation({ ...scope, quotationId })

            const ask = { ...scope, orderId, amount: "50.00", dueOn: day, holdsDelivery: true }
            assert.strictEqual(yield* refusal(orders.requestAdvance(ask)), "SalesOrderInvalidState")
            yield* sales.confirmOrder({
              ...scope,
              orderId,
              commandId: uuidv7(),
              correlationId: uuidv7(),
              idempotencyKey: `confirm-${orderId}`,
            })
            const { lines } = yield* orders.getFulfillment({ ...scope, orderId })

            return { ask, orderId, orderLineId: lines[0]!.orderLineId }
          })

          type Order = Effect.Success<ReturnType<typeof order>>

          const deliver = ({ orderId, orderLineId }: Order) =>
            process.deliverOrder({
              ...scope,
              orderId,
              warehouseId: main.id,
              deliveryDate: day,
              lines: [{ orderLineId, quantity: "10" }],
            })

          const receive = (orderId: string, amount: string, paymentId = uuidv7()) =>
            advances.receiveForSalesOrder({
              ...scope,
              orderId,
              paymentId,
              paymentDate: day,
              amount,
            })

          const use = (paymentId: string, invoiceId: string, amount: string) =>
            settlement.allocatePayment({
              ...scope,
              paymentId,
              allocatedOn: later,
              allocations: [{ invoiceId, amount }],
            })

          type Claims = Parameters<typeof settlement.refund>[0]["claims"]

          const refund = (claims: Claims, over: { readonly paymentId?: string } = {}) =>
            settlement.refund({
              ...scope,
              legalEntityId,
              partyId: buyer.partyId,
              direction: "outgoing",
              paymentDate: later,
              claims,
              ...over,
            })

          // ---- The order waits until the whole advance is in.
          const first = yield* order()
          const requestId = uuidv7()
          const request = yield* orders.requestAdvance({ ...first.ask, requestId })
          assert.deepStrictEqual(yield* orders.requestAdvance({ ...first.ask, requestId }), request)
          assert.strictEqual(
            yield* refusal(orders.requestAdvance({ ...first.ask, requestId, amount: "51.00" })),
            "AdvanceRequestIdInUse",
          )
          assert.strictEqual(yield* refusal(deliver(first)), "AdvanceOutstanding")

          const part = yield* receive(first.orderId, "30.00")
          assert.deepStrictEqual(
            [part.number, part.purpose, part.source, part.unallocatedAmount],
            ["ADV/2026/00001", "advance", { type: "sales.order", id: first.orderId }, "30.00"],
          )
          assert.deepStrictEqual(yield* receive(first.orderId, "30.00", part.id), part)
          assert.strictEqual(
            yield* refusal(receive(first.orderId, "31.00", part.id)),
            "SettlementIdInUse",
          )
          assert.strictEqual(yield* refusal(deliver(first)), "AdvanceOutstanding")

          const rest = yield* receive(first.orderId, "20.00")
          yield* deliver(first)
          // It is money owed back until an invoice uses it, not a negative receivable.
          assert.deepStrictEqual(yield* ledgerOf("cash", "customer_advance", "receivable"), [
            "50.00",
            "-50.00",
            "0.00",
          ])
          assert.deepStrictEqual(yield* owed("receivable"), ["0.00", "0.00"])

          // ---- An invoice takes from the advance only when somebody says so.
          const invoice = yield* billing.invoiceSalesOrder({
            ...scope,
            orderId: first.orderId,
            invoiceDate: day,
          })

          assert.strictEqual(invoice.openAmount, "111.00")
          yield* use(part.id, invoice.id, "30.00")
          assert.deepStrictEqual(yield* ledgerOf("customer_advance", "receivable"), [
            "-20.00",
            "81.00",
          ])
          assert.deepStrictEqual(yield* owed("receivable"), ["0.00", "81.00"])

          // ---- The unused rest goes back, and never more than that.
          const byCollector = settlement.refund({
            principal: collector,
            tenantId,
            legalEntityId,
            partyId: buyer.partyId,
            direction: "outgoing",
            paymentDate: later,
            claims: [{ paymentId: rest.id, amount: "15.00" }],
          })

          assert.deepStrictEqual(
            [
              yield* refusal(byCollector),
              yield* refusal(refund([{ paymentId: rest.id, amount: "20.01" }])),
              yield* refusal(refund([{ paymentId: part.id, amount: "0.01" }])),
              yield* refusal(refund([{ creditNoteId: invoice.id, amount: "1.00" }])),
            ],
            ["AuthorizationDenied", "RefundExceedsClaim", "RefundExceedsClaim", "RefundMismatch"],
          )

          const back = yield* refund([{ paymentId: rest.id, amount: "15.00" }])
          assert.deepStrictEqual(
            [back.number, back.amount, back.claims],
            ["RFD/2026/00001", "15.00", [{ paymentId: rest.id, amount: "15.00" }]],
          )
          assert.strictEqual(
            yield* refusal(use(rest.id, invoice.id, "5.01")),
            "AllocationExceedsPayment",
          )

          // Two people who refund the last 5.00 at once: one of them is refused.
          const race = yield* Effect.all(
            [1, 2].map(() => refusal(refund([{ paymentId: rest.id, amount: "5.00" }]))),
            { concurrency: 2 },
          )

          assert.sameMembers(race, [null, "RefundExceedsClaim"])
          assert.deepStrictEqual(yield* ledgerOf("cash", "customer_advance", "receivable"), [
            "30.00",
            "0.00",
            "81.00",
          ])

          const { payments, ...summary } = yield* advances.ofSalesOrder({
            ...scope,
            orderId: first.orderId,
          })

          assert.strictEqual(payments.length, 2)
          assert.deepStrictEqual(summary, {
            orderId: first.orderId,
            requests: [{ ...request, received: "30.00" }],
            requested: "50.00",
            received: "50.00",
            used: "30.00",
            refunded: "20.00",
            available: "0.00",
          })

          // ---- A credit after payment, and money on account: one refund gives back both.
          const paid = yield* settlement.receivePayment({
            ...scope,
            legalEntityId,
            partyId: buyer.partyId,
            paymentDate: day,
            amount: "91.00",
            allocations: [{ invoiceId: invoice.id, amount: "81.00" }],
          })

          const credit = yield* billing.creditInvoice({
            ...scope,
            invoiceId: invoice.id,
            creditDate: later,
            lines: [{ invoiceLineId: invoice.lines[0]!.id, quantity: "2" }],
          })

          assert.strictEqual(credit.openAmount, "22.20")
          assert.deepStrictEqual(yield* owed("receivable"), ["-32.20", "-32.20"])

          const refundId = uuidv7()

          const both: Claims = [
            { creditNoteId: credit.id, amount: "12.20" },
            { paymentId: paid.id, amount: "10.00" },
          ]

          const mixed = yield* refund(both, { paymentId: refundId })
          assert.strictEqual(mixed.amount, "22.20")
          assert.deepStrictEqual(yield* refund(both, { paymentId: refundId }), mixed)
          assert.deepStrictEqual(yield* owed("receivable"), ["-10.00", "-10.00"])
          // Two days before, 10.00 was on account and the advance not yet used on the invoice.
          assert.deepStrictEqual(yield* owed("receivable", day), ["-10.00", "20.00"])
          assert.deepStrictEqual(yield* ledgerOf("receivable"), ["-10.00"])

          // ---- What is left of the credit note pays part of the next invoice, without a posting.
          const second = yield* order()
          const held = yield* orders.requestAdvance(second.ask)
          yield* orders.cancelAdvanceRequest({ ...scope, requestId: held.id })
          yield* deliver(second)

          const next = yield* billing.invoiceSalesOrder({
            ...scope,
            orderId: second.orderId,
            invoiceDate: later,
          })

          const setOff = (amount: string, invoiceId = next.id) =>
            billing.applyCredit({
              ...scope,
              creditNoteId: credit.id,
              invoiceId,
              amount,
              appliedOn: later,
            })

          assert.deepStrictEqual(
            [yield* refusal(setOff("10.01")), yield* refusal(setOff("1.00", credit.id))],
            ["SettlementExceedsOpenAmount", "CreditNotApplicable"],
          )
          assert.strictEqual((yield* setOff("10.00")).openAmount, "0.00")
          assert.deepStrictEqual(yield* owed("receivable"), ["0.00", "101.00"])
          assert.deepStrictEqual(yield* ledgerOf("receivable"), ["101.00"])

          const statement = yield* settlement.customerStatement({
            ...scope,
            legalEntityId,
            partyId: buyer.partyId,
            from: day,
            to: later,
          })

          assert.strictEqual(statement.closingBalance, "101.00")
          assert.deepStrictEqual(
            [...new Set(statement.entries.map(({ kind }) => kind))].toSorted(),
            ["advance", "credit_note", "invoice", "payment", "refund"],
          )

          // ---- The same on the purchase side, within what the order is worth.
          const supplier = yield* procurement.createSupplierAccount({
            ...scope,
            supplierRelationshipId: vendor.relationshipId,
          })

          yield* purchasing.setSupplierPrice({
            ...scope,
            supplierAccountId: supplier.id,
            productId: widget.id,
            currency: "IDR",
            unitPrice: "6.00",
          })

          const { purchaseOrderId } = yield* purchasing.draftPurchaseOrder({
            ...scope,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ productId: widget.id, quantity: "100", taxCodeId: input.id }],
          })

          const prepay = (amount: string) =>
            advances.payForPurchaseOrder({
              ...scope,
              orderId: purchaseOrderId,
              paymentDate: day,
              amount,
            })

          assert.strictEqual(yield* refusal(prepay("1.00")), "PurchaseOrderInvalidState")

          const released = yield* purchasing.releasePurchaseOrder({
            ...scope,
            purchaseOrderId,
            idempotencyKey: "release",
          })

          assert.strictEqual(released.total, "666.00")
          const prepaid = yield* prepay("300.00")
          assert.strictEqual(yield* refusal(prepay("366.01")), "AdvanceExceedsOrder")
          assert.deepStrictEqual(yield* ledgerOf("supplier_advance", "payable"), ["300.00", "0.00"])

          yield* purchasing.receiveValued({
            ...scope,
            purchaseOrderId,
            warehouseId: main.id,
            receiptDate: day,
            lines: [
              { purchaseOrderLineId: released.lines[0]!.purchaseOrderLineId, quantity: "100" },
            ],
          })

          const bill = yield* billing.billPurchaseOrder({
            ...scope,
            purchaseOrderId,
            billDate: day,
            supplierReference: "SUP-1",
            lines: [
              {
                purchaseOrderLineId: released.lines[0]!.purchaseOrderLineId,
                quantity: "100",
                unitPrice: "6.00",
              },
            ],
          })

          yield* use(prepaid.id, bill.id, "300.00")

          const paidOut = yield* settlement.makePayment({
            ...scope,
            legalEntityId,
            partyId: vendor.partyId,
            paymentDate: day,
            amount: "400.00",
            allocations: [{ invoiceId: bill.id, amount: "366.00" }],
          })

          assert.deepStrictEqual(yield* owed("payable"), ["-34.00", "-34.00"])

          const returned = yield* settlement.refund({
            principal: collector,
            tenantId,
            legalEntityId,
            partyId: vendor.partyId,
            direction: "incoming",
            paymentDate: later,
            claims: [{ paymentId: paidOut.id, amount: "34.00" }],
          })

          assert.strictEqual(returned.number, "RFR/2026/00001")
          assert.deepStrictEqual(yield* owed("payable"), ["0.00", "0.00"])
          assert.deepStrictEqual(yield* ledgerOf("supplier_advance", "payable"), ["0.00", "0.00"])
          assert.strictEqual(
            (yield* advances.ofPurchaseOrder({ ...scope, orderId: purchaseOrderId })).used,
            "300.00",
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  180_000,
)
