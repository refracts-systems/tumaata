import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities } from "../../erp/modules/accounting/mod.ts"
import { BillingCapabilities, BillingService } from "../../erp/modules/billing/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities } from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { omitUndefined, uuidv7 } from "../../framework/foundation/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"
import { purchasingFixture } from "../support/purchasing-fixture.ts"

const databaseUrl = process.env["DATABASE_URL"]
const keeper = { userAccountId: "warehouse", sessionId: "warehouse-session" }
const day = "2026-12-10"
const close = "2026-12-20"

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
    ProcurementCapabilities,
    ProductCapabilities,
    TaxCapabilities,
  ].flatMap((owner) =>
    Object.values(owner).map((capability) => ({
      userAccountId: keeper.userAccountId,
      tenantId,
      capability,
    })),
  )

// [PRC-VRCPT-2] [INV-VAL-4] ADR-0281
it.effect.skipIf(databaseUrl === undefined)(
  "receives one truck for several orders of a supplier as one receipt",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const scope = { principal: keeper, tenantId }

        yield* Effect.gen(function* () {
          const billing = yield* BillingService
          const products = yield* ProductService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const stock = yield* StockKeepingService

          const { supplier, order, balance, warehouseId } = yield* purchasingFixture(
            scope,
            legalEntityId,
          )

          const vendor = yield* supplier("PT Satu")

          const { id: productId } = yield* products.createProduct({
            ...scope,
            code: "RESIN",
            name: "Resin",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...scope, productId, tracking: "lot" })

          const make = (unitPrice: string) =>
            order(vendor.accountId, { quantity: "10", unitPrice, productId })

          type Order = Effect.Success<ReturnType<typeof order>>

          const line = (
            { purchaseOrderId, purchaseOrderLineId }: Order,
            quantity: string,
            code?: string,
            supplierLot?: string,
          ) => ({
            purchaseOrderId,
            lines: [
              {
                purchaseOrderLineId,
                quantity,
                ...omitUndefined({
                  identity:
                    code === undefined
                      ? undefined
                      : { lots: [{ code, quantity, ...omitUndefined({ supplierLot }) }] },
                }),
              },
            ],
          })

          const receive = (orders: ReadonlyArray<ReturnType<typeof line>>, receiptId = uuidv7()) =>
            purchasing.receiveOrders({
              ...scope,
              receiptId,
              warehouseId,
              receiptDate: day,
              orders,
            })

          const received = (purchaseOrderId: string) =>
            purchasing
              .getMatching({ ...scope, purchaseOrderId })
              .pipe(Effect.map(({ lines }) => lines[0]!.received))

          const cheap = yield* make("100.00")
          const dear = yield* make("130.00")
          const service = yield* order(vendor.accountId, { quantity: "10", unitPrice: "50.00" })

          // The bill came first, so its payment waits for goods of two orders.
          const bill = yield* billing.billPurchaseOrders({
            ...scope,
            billDate: day,
            supplierReference: "TRUK-1",
            orders: [cheap, dear].map(({ purchaseOrderId, purchaseOrderLineId }, index) => ({
              purchaseOrderId,
              lines: [
                { purchaseOrderLineId, quantity: "4", unitPrice: ["100.00", "130.00"][index]! },
              ],
            })),
          })

          const held = billing.listHeldBills({ ...scope, legalEntityId })
          assert.deepStrictEqual(
            (yield* held).map(({ invoiceId }) => invoiceId),
            [bill.id],
          )

          // ---- One lot of one item for two orders at two prices, and a service beside it.
          const orders = [line(dear, "6", "L-1"), line(service, "2"), line(cheap, "4", "L-1")]
          const receipt = yield* receive(orders)

          assert.strictEqual(receipt.number.startsWith("GR/"), true)
          assert.strictEqual(receipt.purchaseOrderIds.length, 3)
          assert.strictEqual(receipt.stock?.lines.length, 1)
          assert.deepInclude(receipt.stock?.lines[0], { quantity: "10", value: "1180.00" })
          // Received 1,280.00, of which the bill took 920.00.
          assert.strictEqual(yield* balance("goods_received_not_invoiced", close), "-360.00")
          assert.deepStrictEqual(yield* held, [])

          // ---- Each order shows the receipt with its own line only, and the number opens it once.
          for (const [{ purchaseOrderId }, units] of [
            [dear, "6"],
            [service, "2"],
            [cheap, "4"],
          ] as const) {
            const shown = yield* procurement.listPurchaseReceipts({ ...scope, purchaseOrderId })

            assert.deepStrictEqual(
              shown.map((one) => [one.id, one.purchaseOrderId, one.lines.map((l) => l.quantity)]),
              [[receipt.id, purchaseOrderId, [units]]],
            )
            assert.strictEqual(yield* received(purchaseOrderId), units)
            assert.strictEqual(
              yield* refusal(procurement.cancelPurchaseOrder({ ...scope, purchaseOrderId })),
              "PurchaseOrderHasReceipts",
            )
            // The database keeps it too, though the header of this receipt names no order.
            assert.strictEqual(
              postgresConstraint(
                yield* postgresFailure(
                  () => client`
                    update procurement.purchase_orders set status = 'cancelled'
                    where id = ${purchaseOrderId}
                  `,
                ),
              ),
              "purchase_order_receipt_state_check",
            )
          }

          assert.deepStrictEqual(
            yield* purchasing.findByNumber({ ...scope, number: receipt.number }),
            [
              {
                type: "procurement.receipt",
                id: receipt.id,
                number: receipt.number,
                legalEntityId,
              },
            ],
          )
          assert.strictEqual(
            (yield* purchasing.findReferences({
              ...scope,
              type: "procurement.receipt",
              ids: [receipt.id],
            })).length,
            1,
          )
          assert.strictEqual(
            (yield* purchasing.getPipelineFacts({ ...scope, legalEntityId })).ordered.count,
            0,
          )

          // ---- A retry finds the receipt in any order of the orders; other orders are another receipt.
          const again = yield* receive(orders.toReversed(), receipt.id)
          assert.strictEqual(again.number, receipt.number)
          assert.strictEqual(again.stock?.lines[0]?.movementId, receipt.stock?.lines[0]?.movementId)
          assert.strictEqual(yield* received(dear.purchaseOrderId), "6")
          assert.strictEqual(
            yield* refusal(receive([line(cheap, "1", "L-1")], receipt.id)),
            "PurchaseDocumentIdInUse",
          )

          // ---- One line that is too much keeps the whole truck out.
          assert.strictEqual(
            yield* refusal(receive([line(cheap, "6", "L-2"), line(dear, "5", "L-2")])),
            "PurchaseReceiptQuantityExceeded",
          )
          assert.strictEqual(yield* received(cheap.purchaseOrderId), "4")

          // Two lines that say different things about one lot are not one lot.
          assert.strictEqual(
            yield* refusal(
              receive([line(cheap, "1", "L-3", "PABRIK-A"), line(dear, "1", "L-3", "PABRIK-B")]),
            ),
            "TrackedIdentityInvalid",
          )

          // ---- Goods go back per order, at the price of that order.
          yield* purchasing.returnToSupplier({
            ...scope,
            purchaseOrderId: dear.purchaseOrderId,
            warehouseId,
            returnDate: day,
            lines: [
              {
                purchaseOrderLineId: dear.purchaseOrderLineId,
                quantity: "1",
                identity: { lots: [{ code: "L-1", quantity: "1" }] },
              },
            ],
          })
          assert.strictEqual(yield* balance("goods_received_not_invoiced", close), "-230.00")

          // ---- Two trucks that name the same orders the other way round wait for each other.
          const both = [line(cheap, "3", "L-4"), line(dear, "3", "L-4")]

          const race = yield* Effect.all(
            [refusal(receive(both)), refusal(receive(both.toReversed()))],
            { concurrency: 2 },
          )

          assert.deepStrictEqual(race.toSorted(), [null, "PurchaseReceiptQuantityExceeded"].sort())

          // ---- One truck is of one supplier, and names an order once.
          const stranger = yield* order((yield* supplier("PT Dua")).accountId, { quantity: "10" })
          assert.strictEqual(
            yield* refusal(receive([line(service, "1"), line(stranger, "1")])),
            "ReceiptOrdersOfOneSupplier",
          )
          assert.strictEqual(
            postgresConstraint(
              yield* postgresFailure(
                () => client`
                  insert into procurement.purchase_receipt_lines
                    (tenant_id, receipt_id, purchase_order_id, purchase_order_line_id, item_id,
                     quantity, unit_of_measure)
                  select tenant_id, ${receipt.id}, purchase_order_id, id, item_id, 1, 'EA'
                  from procurement.purchase_order_lines where id = ${stranger.purchaseOrderLineId}
                `,
              ),
            ),
            "purchase_receipt_lines_receipt_orders_check",
          )
          assert.strictEqual(
            yield* refusal(receive([line(service, "1"), line(service, "1")])),
            "SchemaError",
          )
        }).pipe(Effect.provide(erpChainLayers(client, grantsIn(tenantId))))
      }),
    ),
  { timeout: 120_000 },
)
