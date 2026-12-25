import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities } from "../../erp/modules/accounting/mod.ts"
import { InventoryCapabilities, InventoryService } from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import { OrderToCashService } from "../../erp/modules/process/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const seller = person("seller")
const reader = person("reader")

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [SAL-DATE-1] [SAL-REST-1] ADR-0221, ADR-0222, ADR-0224: the day a customer asked for, the day that was promised, and an order that is late.
it.effect.skipIf(databaseUrl === undefined)(
  "keeps every promised day of an order and tells when one has passed",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...[
            AccountingCapabilities,
            InventoryCapabilities,
            PartyCapabilities,
            ProductCapabilities,
            SalesCapabilities,
            SettlementCapabilities,
            SituationsCapabilities,
            TaxCapabilities,
          ]
            .flatMap((owner) => Object.values(owner))
            .map((capability) => ({ userAccountId: seller.userAccountId, tenantId, capability })),
          {
            userAccountId: reader.userAccountId,
            tenantId,
            capability: SalesCapabilities.orderRead,
          },
        ]

        yield* Effect.gen(function* () {
          const scope = { principal: seller, tenantId }
          const reading = { principal: reader, tenantId }
          const sales = yield* SalesService
          const documents = yield* SalesDocumentService
          const process = yield* OrderToCashService
          const inventory = yield* InventoryService
          const products = yield* ProductService
          const party = yield* PartyService
          const situations = yield* SituationsService

          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })
          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Pembeli" })
          yield* party.assignRole({ ...scope, partyId: buyer.id, role: "customer" })

          const { id: partyRelationshipId } = yield* party.createRelationship({
            ...scope,
            partyId: buyer.id,
            legalEntityId,
            kind: "customer",
          })

          const customer = yield* documents.createPartyCustomer({
            ...scope,
            partyRelationshipId,
            email: "finance@pembeli.test",
          })

          // Services move no stock, so the order is only about its days.
          const service = (code: string) =>
            products.createProduct({ ...scope, code, name: code, type: "service" })

          const install = yield* service("INSTALL")
          const train = yield* service("TRAIN")

          const { id: orderId } = yield* sales.createOrder({
            ...scope,
            customerId: customer.id,
            currency: "IDR",
            lines: [
              { itemId: install.id, quantity: "4", unitPrice: "10.00" },
              { itemId: train.id, quantity: "1", unitPrice: "20.00" },
            ],
          })

          const onOrder = { ...scope, orderId }

          const { lines: drafted } = yield* documents.recordOrderDate({
            ...onOrder,
            kind: "requested",
            dueOn: "2026-12-10",
          })

          const lineOf = (productId: string) =>
            drafted.find((line) => line.productId === productId)!.orderLineId

          const [installLine, trainLine] = [lineOf(install.id), lineOf(train.id)]
          const promise = { ...onOrder, kind: "promised" as const }

          const due = (until: string) =>
            documents
              .listDueDeliveries({ ...reading, legalEntityId, until })
              .pipe(
                Effect.map((orders) =>
                  orders.map(({ lines, promisedOn }) => [
                    promisedOn,
                    lines.map(({ orderLineId, open }) => [orderLineId, open]),
                  ]),
                ),
              )

          yield* documents.recordOrderDate({ ...promise, dueOn: "2026-12-12" })
          // ---- A draft promises nothing yet.
          assert.deepStrictEqual(yield* due("2026-12-31"), [])
          yield* sales.confirmOrder({
            ...onOrder,
            commandId: uuidv7(),
            correlationId: uuidv7(),
            idempotencyKey: "confirm-dates",
          })
          assert.deepStrictEqual(yield* due("2026-12-11"), [])
          assert.lengthOf(yield* due("2026-12-12"), 1)

          // ---- Another day needs a reason, and the same day again records nothing.
          assert.strictEqual(
            yield* refusal(documents.recordOrderDate({ ...promise, dueOn: "2026-12-20" })),
            "OrderDateReasonRequired",
          )
          assert.strictEqual(
            yield* refusal(
              documents.recordOrderDate({
                ...promise,
                dueOn: "2026-12-20",
                orderLineIds: [orderId],
              }),
            ),
            "OrderLineNotFound",
          )
          assert.strictEqual(
            yield* refusal(
              documents.recordOrderDate({ ...promise, ...reading, dueOn: "2026-12-20" }),
            ),
            "AuthorizationDenied",
          )
          yield* documents.recordOrderDate({
            ...promise,
            dueOn: "2026-12-20",
            orderLineIds: [trainLine],
            reason: "Pelatih sakit",
          })
          yield* documents.recordOrderDate({
            ...promise,
            dueOn: "2026-12-20",
            orderLineIds: [trainLine],
          })

          const { lines } = yield* documents.getOrderDates({ ...reading, orderId })
          const training = lines.find(({ orderLineId }) => orderLineId === trainLine)!
          assert.deepStrictEqual(
            [training.requestedOn, training.promisedOn],
            ["2026-12-10", "2026-12-20"],
          )
          assert.deepStrictEqual(
            training.history.map(({ kind, dueOn, reason }) => [kind, dueOn, reason]),
            [
              ["requested", "2026-12-10", null],
              ["promised", "2026-12-12", null],
              ["promised", "2026-12-20", "Pelatih sakit"],
            ],
          )

          // ---- Past the day: whoever promised it is told, and what is still open is named.
          const lateOn = Effect.fnUntraced(function* (date: string) {
            yield* situations.detect({ ...scope, legalEntityId, at: `${date}T10:00:00.000Z` })
            const open = yield* situations.list({ ...scope, status: "open" })

            return open.flatMap(({ type, subjectId, severity }) =>
              type === "delivery_late" ? [[subjectId, severity]] : [],
            )
          })

          const deliver = (orderLineId: string, quantity: string) =>
            process.deliverOrder({
              ...onOrder,
              warehouseId: main.id,
              deliveryDate: "2026-12-13",
              lines: [{ orderLineId, quantity }],
            })

          assert.deepStrictEqual(yield* lateOn("2026-12-12"), [])
          assert.deepStrictEqual(yield* lateOn("2026-12-13"), [[orderId, "medium"]])
          yield* deliver(installLine, "3")
          assert.deepStrictEqual(yield* due("2026-12-31"), [
            [
              "2026-12-12",
              [
                [installLine, "1"],
                [trainLine, "1"],
              ],
            ],
          ])
          yield* deliver(installLine, "1")
          assert.deepStrictEqual(yield* due("2026-12-31"), [["2026-12-20", [[trainLine, "1"]]]])

          // ---- What was late is delivered, and the other line has until its own day.
          assert.deepStrictEqual(yield* lateOn("2026-12-14"), [])
          assert.deepStrictEqual(yield* lateOn("2026-12-28"), [[orderId, "high"]])
          yield* documents.recordOrderDate({
            ...promise,
            dueOn: "2027-01-05",
            orderLineIds: [trainLine],
            reason: "Disepakati dengan pembeli",
          })
          assert.deepStrictEqual(yield* lateOn("2026-12-29"), [])

          // ---- the training is let go; the installation stays owed and paid for.
          const rest = { ...onOrder, reason: "Pembeli melatih sendiri" }
          assert.strictEqual(
            yield* refusal(sales.cancelConfirmedOrder(onOrder)),
            "SalesOrderHasDeliveries",
          )
          assert.strictEqual(
            yield* refusal(documents.closeOrderRest({ ...rest, ...reading })),
            "AuthorizationDenied",
          )

          const committed = documents
            .getCreditStanding({ ...scope, customerId: customer.id })
            .pipe(Effect.map(({ confirmedNotInvoiced }) => confirmedNotInvoiced))

          assert.strictEqual(yield* committed, "60.00")
          const { lines: closed } = yield* documents.closeOrderRest(rest)
          assert.deepStrictEqual(yield* documents.closeOrderRest(rest), {
            ...(yield* documents.getFulfillment(onOrder)),
          })
          assert.deepStrictEqual(
            closed
              .map(({ quantity, delivered, closed: units }) => [quantity, delivered, units])
              .toSorted(),
            [
              ["1", "0", "1"],
              ["4", "4", "0"],
            ],
          )
          assert.strictEqual(yield* committed, "40.00")
          assert.deepStrictEqual(yield* due("2027-12-31"), [])
          assert.strictEqual(yield* refusal(deliver(trainLine, "1")), "DeliveryExceedsOrder")

          // ---- An order nobody delivered is cancelled as a whole.
          const untouched = yield* sales.createOrder({
            ...scope,
            customerId: customer.id,
            currency: "IDR",
            lines: [{ itemId: train.id, quantity: "1", unitPrice: "20.00" }],
          })

          const onUntouched = { ...scope, orderId: untouched.id }
          assert.strictEqual(
            yield* refusal(documents.closeOrderRest({ ...rest, ...onUntouched })),
            "SalesOrderInvalidState",
          )
          yield* sales.confirmOrder({
            ...onUntouched,
            commandId: uuidv7(),
            correlationId: uuidv7(),
            idempotencyKey: "confirm-untouched",
          })
          assert.strictEqual(
            yield* refusal(documents.closeOrderRest({ ...rest, ...onUntouched })),
            "OrderNothingDelivered",
          )
          yield* documents.recordOrderDate({ ...promise, ...onUntouched, dueOn: "2026-12-14" })
          assert.strictEqual((yield* sales.cancelConfirmedOrder(onUntouched)).status, "cancelled")

          // ---- [SAL-DATE-2] Every line is held against its first day, its last day, and the day asked for.
          const december = { legalEntityId, from: "2026-12-01", to: "2026-12-31" }

          const { customers, total } = yield* documents.deliveryPunctuality({
            ...reading,
            ...december,
          })

          assert.deepStrictEqual(total, {
            lines: 2,
            onFirstDay: 0,
            onLastDay: 1,
            incomplete: 0,
            asked: 2,
            onAskedDay: 0,
            cancelled: 1,
          })
          assert.deepStrictEqual(customers, [
            { customerId: customer.id, customerName: "PT Pembeli", ...total },
          ])
          assert.strictEqual(
            (yield* documents.deliveryPunctuality({ ...reading, ...december, from: "2026-12-15" }))
              .total.lines,
            0,
          )
          assert.strictEqual(
            yield* refusal(
              documents.deliveryPunctuality({ ...reading, ...december, from: "2025-12-01" }),
            ),
            "SchemaError",
          )

          const refusedBy = (statement: string) =>
            Effect.promise(() =>
              client.unsafe(statement).then(
                () => null,
                (failure: Error) => postgresConstraint(failure),
              ),
            )

          for (const [statement, constraint] of [
            [
              "update sales.order_line_dates set due_on = '2027-02-01'",
              "order_line_dates_immutable",
            ],
            ["delete from sales.order_line_dates", "order_line_dates_immutable"],
            ["update sales.order_line_closings set quantity = 2", "order_line_closings_immutable"],
            [
              `update sales.orders set status = 'cancelled' where id = '${orderId}'`,
              "orders_cancelled_without_deliveries",
            ],
            [
              `insert into sales.order_line_dates (tenant_id, order_line_id, kind, version, due_on, recorded_by)
               values ('${tenantId}', '${trainLine}', 'promised', 9, '2027-02-01', 'x')`,
              "order_line_dates_reason_check",
            ],
          ] as const) {
            assert.strictEqual(yield* refusedBy(statement), constraint)
          }
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 300_000 },
)
