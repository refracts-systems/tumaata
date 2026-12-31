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
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const seller = { userAccountId: "seller", sessionId: "seller-session" }
const day = "2026-12-20"
const later = "2026-12-22"

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

const postgresFailure = (command: () => PromiseLike<object>) =>
  Effect.flip(Effect.tryPromise({ try: async () => command(), catch: (cause) => cause }))

const grantsIn = (tenantId: string) =>
  [
    AccountingCapabilities,
    BillingCapabilities,
    InventoryCapabilities,
    PartyCapabilities,
    ProductCapabilities,
    SalesCapabilities,
    TaxCapabilities,
  ].flatMap((owner) =>
    Object.values(owner).map((capability) => ({
      userAccountId: seller.userAccountId,
      tenantId,
      capability,
    })),
  )

// [SAL-DLV-3] [INV-VAL-4] ADR-0281
it.effect.skipIf(databaseUrl === undefined)(
  "sends goods of several orders of a customer with one delivery note",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const scope = { principal: seller, tenantId }

        yield* Effect.gen(function* () {
          const sales = yield* SalesService
          const documents = yield* SalesDocumentService
          const process = yield* OrderToCashService
          const billing = yield* BillingService
          const inventory = yield* InventoryService
          const stock = yield* StockKeepingService
          const products = yield* ProductService
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const contacts = yield* PartyContactService

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

          const { id: warehouseId } = yield* inventory.createWarehouse({
            ...scope,
            legalEntityId,
            name: "Utama",
          })

          const { id: productId } = yield* products.createProduct({
            ...scope,
            code: "KIPAS",
            name: "Kipas",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...scope, productId })
          yield* stock.receiveValued({
            ...scope,
            warehouseId,
            postingDate: day,
            source: { type: "inventory.opening_stock", id: uuidv7() },
            counterRole: "inventory_adjustment",
            lines: [{ itemId: productId, quantity: "100", unitCost: "6.00" }],
          })

          const customerNamed = Effect.fnUntraced(function* (name: string, email: string) {
            const { id: partyId } = yield* party.create({ ...scope, kind: "organization", name })
            yield* party.assignRole({ ...scope, partyId, role: "customer" })
            yield* contacts.addAddress({
              ...scope,
              partyId,
              purpose: "billing",
              primary: true,
              line1: "Jl. Raya 1",
              city: "Jakarta",
              countryCode: "ID",
            })

            const { id: partyRelationshipId } = yield* party.createRelationship({
              ...scope,
              partyId,
              legalEntityId,
              kind: "customer",
            })

            return yield* documents.createPartyCustomer({ ...scope, partyRelationshipId, email })
          })

          /** A confirmed order of ten fans, and its only line. */
          const order = Effect.fnUntraced(function* (customerId: string, listPrice = "10.00") {
            const { id: quotationId } = yield* documents.draftQuotation({
              ...scope,
              today: day,
              customerId,
              validUntil: later,
              currency: "IDR",
              lines: [{ productId, quantity: "10", listPrice }],
            })

            yield* documents.sendQuotation({ ...scope, quotationId })
            yield* documents.acceptQuotation({ ...scope, today: day, quotationId })
            const { orderId } = yield* documents.convertQuotation({ ...scope, quotationId })
            yield* sales.confirmOrder({
              ...scope,
              orderId,
              commandId: uuidv7(),
              correlationId: uuidv7(),
              idempotencyKey: `confirm-${orderId}`,
            })
            const { lines } = yield* documents.getFulfillment({ ...scope, orderId })

            return { orderId, orderLineId: lines[0]!.orderLineId }
          })

          type Order = Effect.Success<ReturnType<typeof order>>

          const deliver = (
            orders: ReadonlyArray<readonly [Order, string]>,
            deliveryId = uuidv7(),
          ) =>
            process.deliverOrders({
              ...scope,
              deliveryId,
              warehouseId,
              deliveryDate: day,
              orders: orders.map(([{ orderId, orderLineId }, quantity]) => ({
                orderId,
                lines: [{ orderLineId, quantity }],
              })),
            })

          const delivered = ({ orderId }: Order) =>
            documents
              .getFulfillment({ ...scope, orderId })
              .pipe(Effect.map(({ lines }) => lines[0]!.delivered))

          const buyer = yield* customerNamed("PT Pembeli", "a@pembeli.test")
          const first = yield* order(buyer.id)
          const second = yield* order(buyer.id, "20.00")

          // ---- One product for two orders leaves stock once, under one number.
          const pair = [
            [first, "6"],
            [second, "4"],
          ] as const

          const { delivery, stock: issued } = yield* deliver(pair)
          assert.strictEqual(delivery.number.startsWith("DO/"), true)
          assert.deepStrictEqual(
            issued?.lines.map(({ quantity, value }) => [quantity, value]),
            [["-10", "-60.00"]],
          )

          // ---- Each order shows the delivery with its own line, and the number opens it once.
          for (const [{ orderId, orderLineId }, quantity] of pair) {
            const [shown, ...more] = yield* documents.listDeliveries({ ...scope, orderId })
            assert.isEmpty(more)
            assert.deepInclude(shown, {
              id: delivery.id,
              orderId,
              lines: [{ orderLineId, productId, quantity }],
            })
            // The database keeps it too, though the header of this delivery names no order.
            assert.strictEqual(
              postgresConstraint(
                yield* postgresFailure(
                  () => client`update sales.orders set status = 'cancelled' where id = ${orderId}`,
                ),
              ),
              "orders_cancelled_without_deliveries",
            )
          }

          assert.deepStrictEqual(
            yield* documents.findByNumber({ ...scope, number: delivery.number }),
            [{ type: "sales.delivery", id: delivery.id, number: delivery.number, legalEntityId }],
          )
          assert.strictEqual(
            (yield* documents.findReferences({
              ...scope,
              type: "sales.delivery",
              ids: [delivery.id],
            })).length,
            1,
          )
          assert.strictEqual(
            (yield* documents.getDeliverySummary({ ...scope, deliveryId: delivery.id }))
              ?.customerId,
            buyer.id,
          )
          assert.deepStrictEqual(
            (yield* documents.listDeliveredWork({
              ...scope,
              legalEntityId,
              customerId: buyer.id,
            }))
              .map((work) => [work.orderId, work.deliveryNumber, work.chargeable])
              .toSorted(),
            pair.map(([{ orderId }, units]) => [orderId, delivery.number, units]).toSorted(),
          )

          // ---- A retry finds it in any order of the orders; other orders are another delivery.
          const again = yield* deliver(pair.toReversed(), delivery.id)
          assert.strictEqual(again.delivery.number, delivery.number)
          assert.strictEqual(again.stock?.lines[0]?.movementId, issued?.lines[0]?.movementId)
          assert.strictEqual(
            yield* refusal(deliver([[first, "6"]], delivery.id)),
            "DeliveryIdInUse",
          )

          // ---- One line that is too much keeps everything here.
          assert.strictEqual(
            yield* refusal(
              deliver([
                [first, "1"],
                [second, "7"],
              ]),
            ),
            "DeliveryExceedsOrder",
          )
          assert.deepStrictEqual([yield* delivered(first), yield* delivered(second)], ["6", "4"])

          // ---- One signed paper proves both; only the order that misses something has work.
          const proof = yield* documents.recordDeliveryProof({
            ...scope,
            deliveryId: delivery.id,
            receivedOn: day,
            receivedBy: "Ibu Sari",
            differences: [
              { orderLineId: second.orderLineId, received: "3", reason: "Satu dus kurang" },
            ],
          })

          assert.strictEqual(proof.orderId, null)
          assert.strictEqual(proof.lines.length, 2)

          for (const [{ orderId, orderLineId }, received] of [
            [first, "6"],
            [second, "3"],
          ] as const) {
            const { proofs } = yield* documents.getObligations({ ...scope, orderId })
            assert.deepStrictEqual(
              proofs.map((one) => [
                one.id,
                one.orderId,
                one.lines.map((line) => [line.orderLineId, line.received]),
              ]),
              [[proof.id, orderId, [[orderLineId, received]]]],
            )
          }

          assert.deepStrictEqual(
            (yield* documents.listOpenReturnWork({ ...scope, legalEntityId })).differences.map(
              ({ orderId, unresolved }) => [orderId, unresolved],
            ),
            [[second.orderId, "1"]],
          )

          // ---- A return stays with one order, and the cost comes back over the whole delivery.
          const ask = (orders: ReadonlyArray<readonly [Order, string]>) =>
            documents.requestReturn({
              ...scope,
              deliveryId: delivery.id,
              origin: "customer",
              requestedOn: later,
              reason: "Rusak",
              lines: orders.map(([{ orderLineId }, quantity]) => ({
                orderLineId,
                quantity,
                goodsBack: true,
                resolution: "credit" as const,
              })),
            })

          assert.strictEqual(
            yield* refusal(
              ask([
                [first, "1"],
                [second, "1"],
              ]),
            ),
            "ReturnOfOneOrder",
          )

          for (const [{ orderId, orderLineId }, quantity, before, value] of [
            [first, "2", "0", "12.00"],
            [second, "1", "2", "6.00"],
          ] as const) {
            const back = yield* ask([[{ orderId, orderLineId }, quantity]])
            assert.strictEqual(back.orderId, orderId)

            const { receipt, stock: arrived } = yield* process.receiveReturn({
              ...scope,
              returnId: back.id,
              receiptId: uuidv7(),
              warehouseId,
              receivedOn: later,
              lines: [{ orderLineId, quantity }],
            })

            assert.strictEqual(receipt.lines[0]?.returnedBefore, before)
            assert.strictEqual(arrived?.lines[0]?.value, value)
          }

          assert.strictEqual(
            (yield* billing.invoiceSalesOrder({
              ...scope,
              orderId: first.orderId,
              invoiceDate: later,
            })).total,
            "40.00",
          )

          // ---- Two notes that name the same orders the other way round wait for each other.
          const rest = [
            [first, "4"],
            [second, "6"],
          ] as const

          const race = yield* Effect.all(
            [refusal(deliver(rest)), refusal(deliver(rest.toReversed()))],
            { concurrency: 2 },
          )

          assert.deepStrictEqual(race.toSorted(), [null, "DeliveryExceedsOrder"].toSorted())

          // ---- One note is of one customer, and names an order once.
          const own = yield* order(buyer.id)
          const stranger = yield* order((yield* customerNamed("PT Lain", "b@lain.test")).id)
          assert.strictEqual(
            yield* refusal(
              deliver([
                [own, "1"],
                [stranger, "1"],
              ]),
            ),
            "DeliveryOrdersOfOneCustomer",
          )
          assert.strictEqual(
            yield* refusal(
              deliver([
                [own, "1"],
                [own, "1"],
              ]),
            ),
            "SchemaError",
          )
          assert.strictEqual(
            postgresConstraint(
              yield* postgresFailure(
                () => client`
                  insert into sales.delivery_lines
                    (tenant_id, delivery_id, order_id, order_line_id, quantity)
                  values (${tenantId}, ${delivery.id}, ${stranger.orderId},
                    ${stranger.orderLineId}, 1)
                `,
              ),
            ),
            "delivery_lines_delivery_orders_check",
          )
        }).pipe(Effect.provide(erpChainLayers(client, grantsIn(tenantId))))
      }),
    ),
  { timeout: 180_000 },
)
