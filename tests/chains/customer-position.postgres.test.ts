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
import { DocumentsService } from "../../erp/modules/documents/mod.ts"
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
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const clerk = person("clerk")
const seller = person("seller")
const day = "2026-12-20"
const later = "2026-12-22"

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [SAL-OBL-2] ADR-0228
it.effect.skipIf(databaseUrl === undefined)(
  "says what a customer and we still owe each other, from the first advance to the credit note",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...[
            AccountingCapabilities,
            BillingCapabilities,
            InventoryCapabilities,
            PartyCapabilities,
            ProductCapabilities,
            SalesCapabilities,
            SettlementCapabilities,
            TaxCapabilities,
          ]
            .flatMap((owner) => Object.values(owner))
            .map((capability) => ({ ...clerk, tenantId, capability })),
          { ...seller, tenantId, capability: SalesCapabilities.orderRead },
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
          const tax = yield* TaxService
          const documents = yield* DocumentsService

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })
          const buyer = yield* party.create({ ...scope, kind: "organization", name: "Pembeli" })
          yield* party.assignRole({ ...scope, partyId: buyer.id, role: "customer" })
          yield* contacts.addAddress({
            ...scope,
            partyId: buyer.id,
            purpose: "billing",
            primary: true,
            line1: "Jl. Posisi 1",
            city: "Jakarta",
            countryCode: "ID",
          })

          const relationship = yield* party.createRelationship({
            ...scope,
            partyId: buyer.id,
            legalEntityId,
            kind: "customer",
          })

          const customer = yield* orders.createPartyCustomer({
            ...scope,
            partyRelationshipId: relationship.id,
            email: "finance@pembeli.test",
          })

          const output = yield* tax.createTaxCode({
            ...scope,
            code: "OUT11",
            name: "OUT11",
            rate: "11",
            direction: "sales",
          })

          const widget = yield* products.createProduct({
            ...scope,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          const item = yield* stock.registerProductItem({ ...scope, productId: widget.id })
          yield* stock.receiveValued({
            ...scope,
            warehouseId: main.id,
            postingDate: day,
            counterRole: "inventory_adjustment",
            source: { type: "test.receipt", id: uuidv7() },
            lines: [{ itemId: item.id, quantity: "20", unitCost: "5.00" }],
          })

          const position = (principal = clerk, asOf = day) =>
            documents.customerPosition({
              principal,
              tenantId,
              legalEntityId,
              customerId: customer.id,
              asOf,
            })

          /** Deliver, prove, invoice, credit, and the advance that has not come in, per order. */
          const owed = Effect.map(position(), ({ orders: open }) =>
            open.map(({ toDeliver, toProve, toInvoice, toCredit, advances: asked }) => [
              toDeliver,
              toProve,
              toInvoice,
              toCredit,
              asked?.waiting ?? null,
            ]),
          )

          /** Not due, overdue, unapplied, advances, and the balance. */
          const money = (asOf = day) =>
            Effect.map(position(clerk, asOf), (found) => {
              const { notDue, overdue, unapplied, advances: held, balance } = found.money!

              return [notDue, overdue, unapplied, held, balance]
            })

          const { id: quotationId } = yield* orders.draftQuotation({
            ...scope,
            today: day,
            customerId: customer.id,
            validUntil: later,
            currency: "IDR",
            lines: [
              { productId: widget.id, quantity: "10", listPrice: "10.00", taxCodeId: output.id },
            ],
          })

          yield* orders.sendQuotation({ ...scope, quotationId })
          yield* orders.acceptQuotation({ ...scope, today: day, quotationId })
          const { orderId } = yield* orders.convertQuotation({ ...scope, quotationId })
          // An order that nobody confirmed owes nothing.
          assert.deepStrictEqual(yield* owed, [])
          yield* sales.confirmOrder({
            ...scope,
            orderId,
            commandId: uuidv7(),
            correlationId: uuidv7(),
            idempotencyKey: "confirm",
          })
          assert.deepStrictEqual(yield* owed, [["100.00", "0.00", "0.00", "0.00", null]])

          // ---- Money before the goods.
          yield* orders.requestAdvance({
            ...scope,
            orderId,
            amount: "50.00",
            dueOn: day,
            holdsDelivery: false,
          })

          const advance = yield* advances.receiveForSalesOrder({
            ...scope,
            orderId,
            paymentId: uuidv7(),
            paymentDate: day,
            amount: "30.00",
          })

          assert.deepStrictEqual(yield* owed, [["100.00", "0.00", "0.00", "0.00", "20.00"]])
          assert.deepStrictEqual(yield* money(), ["0.00", "0.00", "0.00", "-30.00", "-30.00"])

          // ---- Part of the goods, which is then invoiced and paid from the advance.
          const { lines } = yield* orders.getFulfillment({ ...scope, orderId })
          const { orderLineId } = lines[0]!

          const { delivery } = yield* process.deliverOrder({
            ...scope,
            orderId,
            warehouseId: main.id,
            deliveryDate: day,
            lines: [{ orderLineId, quantity: "6" }],
          })

          assert.deepStrictEqual(yield* owed, [["40.00", "0.00", "60.00", "0.00", "20.00"]])
          const invoice = yield* billing.invoiceSalesOrder({ ...scope, orderId, invoiceDate: day })
          yield* settlement.allocatePayment({
            ...scope,
            paymentId: advance.id,
            allocatedOn: day,
            allocations: [{ invoiceId: invoice.id, amount: "30.00" }],
          })
          assert.deepStrictEqual(yield* owed, [["40.00", "0.00", "0.00", "0.00", "20.00"]])
          const [notDue, overdue, , held, balance] = yield* money("2027-12-20")
          assert.deepStrictEqual(
            [notDue, overdue, held, balance],
            ["0.00", "36.60", "0.00", "36.60"],
          )

          // ---- Two units are missing and are credited: that is owed until the credit note is there.
          yield* orders.recordDeliveryProof({
            ...scope,
            deliveryId: delivery.id,
            receivedOn: day,
            receivedBy: "Gudang pembeli",
            differences: [{ orderLineId, received: "4", reason: "Kurang" }],
          })
          const missing = (yield* position()).orders[0]!.lines[0]!
          assert.deepStrictEqual([missing.toDeliver, missing.unresolved], ["4", "2"])

          const { id: returnId } = yield* orders.requestReturn({
            ...scope,
            deliveryId: delivery.id,
            origin: "difference",
            requestedOn: day,
            reason: "Kurang",
            lines: [{ orderLineId, quantity: "2", goodsBack: false, resolution: "credit" }],
          })

          assert.deepStrictEqual(yield* owed, [["40.00", "0.00", "0.00", "20.00", "20.00"]])
          yield* billing.creditReturn({ ...scope, returnId, creditDate: day })
          assert.deepStrictEqual(yield* owed, [["40.00", "0.00", "0.00", "0.00", "20.00"]])
          assert.strictEqual((yield* money()).at(-1), "14.40")

          // ---- Who reads orders only sees the goods, and nobody else sees anything.
          const limited = yield* position(seller)
          assert.deepStrictEqual(
            [limited.money, limited.orders[0]!.toInvoice, limited.orders[0]!.toDeliver],
            [null, null, "40.00"],
          )
          assert.strictEqual(yield* refusal(position(person("stranger"))), "AuthorizationDenied")
          assert.strictEqual(
            yield* refusal(
              documents.customerPosition({
                ...scope,
                legalEntityId,
                customerId: uuidv7(),
                asOf: day,
              }),
            ),
            "CustomerNotFound",
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 120_000 },
)
