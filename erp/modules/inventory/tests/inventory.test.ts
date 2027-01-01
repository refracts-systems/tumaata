import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { DatabaseFailure, uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationDenied,
  makeAuthorizationTestLayer,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  type EventEnvelope,
  makeMessagingTestLayer,
  MessagingService,
} from "../../../../framework/modules/messaging/mod.ts"
import {
  AdjustStockInput,
  ConfirmStockTransferInput,
  CreateItemInput,
  CreateStockTransferInput,
  CreateWarehouseInput,
  InventoryCapabilities,
  InventoryService,
  InventoryUnitOfMeasureMismatch,
  InventoryWarehouseLegalEntityMismatch,
  Item,
  makeInventoryTestLayer,
  ReceiveStockInput,
  ReleaseReservationInput,
  ReserveStockInput,
  StockBalance,
  StockCorrection,
  StockCorrectionIdempotencyConflict,
  StockMovement,
  StockReservation,
  StockReservationIdempotencyConflict,
  StockReservationInvalidState,
  StockReservationLegalEntityMismatch,
  StockTransfer,
  StockTransferDifferentLegalEntity,
  StockTransferInvalidState,
  StockTransferLine,
  StockUnavailable,
  Warehouse,
} from "../mod.ts"

const principal = { userAccountId: "keeper", sessionId: "session" }
const tenantId = "00000000-0000-4000-8000-000000000001"
const legalEntityId = "00000000-0000-4000-8000-000000000010"

const correctionMetadata = {
  commandId: "inventory-command-1",
  correlationId: "inventory-correlation-1",
  causationId: null,
} as const

const capabilities = [
  InventoryCapabilities.warehouseRead,
  InventoryCapabilities.warehouseCreate,
  InventoryCapabilities.itemRead,
  InventoryCapabilities.itemCreate,
  InventoryCapabilities.stockRead,
  InventoryCapabilities.stockReceive,
  InventoryCapabilities.stockAdjust,
  InventoryCapabilities.stockReserve,
  InventoryCapabilities.stockRelease,
  InventoryCapabilities.stockFulfill,
  InventoryCapabilities.stockTransferCreate,
  InventoryCapabilities.stockTransferConfirm,
  InventoryCapabilities.stockTransferComplete,
] as const

const withInventory = <A, E>(
  program: Effect.Effect<A, E, InventoryService>,
  grantedCapabilities: readonly string[] = capabilities,
  messaging = makeMessagingTestLayer(),
) =>
  Effect.provide(
    program,
    makeInventoryTestLayer().pipe(
      Layer.provide(
        Layer.merge(
          makeAuthorizationTestLayer(
            grantedCapabilities.map((capability) => ({
              userAccountId: principal.userAccountId,
              tenantId,
              // SAFETY: the capabilities in this test come from its own list.
              capability: capability as (typeof capabilities)[number],
            })),
          ),
          messaging,
        ),
      ),
    ),
  )

const makeRecordingMessagingLayer = (events: EventEnvelope[]) =>
  Layer.effect(
    MessagingService,
    Effect.map(MessagingService, (messaging) => ({
      ...messaging,
      append: (input: Parameters<typeof messaging.append>[0]) =>
        messaging.append(input).pipe(Effect.tap((event) => Effect.sync(() => events.push(event)))),
    })),
  ).pipe(Layer.provide(makeMessagingTestLayer()))

const makeFailOnceMessagingLayer = () => {
  let fail = true

  return Layer.effect(
    MessagingService,
    Effect.map(MessagingService, (messaging) => ({
      ...messaging,
      append: (input: Parameters<typeof messaging.append>[0]) => {
        if (fail) {
          fail = false

          return Effect.fail(
            new DatabaseFailure({ operation: "messaging.test.append", cause: null }),
          )
        }

        return messaging.append(input)
      },
    })),
  ).pipe(Layer.provide(makeMessagingTestLayer()))
}

describe("inventory contract", () => {
  it.effect("bounds stock adjustments to PostgreSQL bigint", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Schema.decodeUnknownEffect(AdjustStockInput)({
          principal,
          tenantId,
          warehouseId: "00000000-0000-4000-8000-000000000002",
          itemId: "00000000-0000-4000-8000-000000000003",
          adjustment: "9223372036854775808",
          unitOfMeasure: "EA",
          reason: "overflow",
          ...correctionMetadata,
          idempotencyKey: "overflow",
        }),
      )

      assert.strictEqual(error._tag, "SchemaError")
    }),
  )

  it.effect("validates warehouse UUID references at the input boundary", () =>
    Effect.gen(function* () {
      const invalidTenant = yield* Effect.flip(
        Schema.decodeUnknownEffect(CreateWarehouseInput)({
          principal,
          tenantId: "not-a-uuid",
          legalEntityId,
          name: "Warehouse",
        }),
      )

      assert.strictEqual(invalidTenant._tag, "SchemaError")

      const invalidItemName = yield* Effect.flip(
        Schema.decodeUnknownEffect(CreateItemInput)({
          principal,
          tenantId,
          sku: "SKU-1",
          name: "   ",
        }),
      )

      assert.strictEqual(invalidItemName._tag, "SchemaError")

      const invalidName = yield* Effect.flip(
        Schema.decodeUnknownEffect(CreateWarehouseInput)({
          principal,
          tenantId,
          legalEntityId,
          name: "   ",
        }),
      )

      assert.strictEqual(invalidName._tag, "SchemaError")

      const invalidLegalEntity = yield* Effect.flip(
        Schema.decodeUnknownEffect(CreateWarehouseInput)({
          principal,
          tenantId,
          legalEntityId: "not-a-uuid",
          name: "Warehouse",
        }),
      )

      assert.strictEqual(invalidLegalEntity._tag, "SchemaError")

      const invalidBranch = yield* Effect.flip(
        Schema.decodeUnknownEffect(CreateWarehouseInput)({
          principal,
          tenantId,
          legalEntityId: "00000000-0000-4000-8000-000000000010",
          primaryBranchId: "not-a-uuid",
          name: "Warehouse",
        }),
      )

      assert.strictEqual(invalidBranch._tag, "SchemaError")

      const invalidReceiveWarehouse = yield* Effect.flip(
        Schema.decodeUnknownEffect(ReceiveStockInput)({
          principal,
          tenantId,
          warehouseId: "not-a-uuid",
          itemId: "00000000-0000-4000-8000-000000000003",
          quantity: "1",
        }),
      )

      assert.strictEqual(invalidReceiveWarehouse._tag, "SchemaError")

      const invalidReserveWarehouse = yield* Effect.flip(
        Schema.decodeUnknownEffect(ReserveStockInput)({
          principal,
          tenantId,
          warehouseId: "not-a-uuid",
          itemId: "00000000-0000-4000-8000-000000000003",
          quantity: "1",
        }),
      )

      assert.strictEqual(invalidReserveWarehouse._tag, "SchemaError")

      const invalidAdjustmentWarehouse = yield* Effect.flip(
        Schema.decodeUnknownEffect(AdjustStockInput)({
          principal,
          tenantId,
          warehouseId: "not-a-uuid",
          itemId: "00000000-0000-4000-8000-000000000003",
          adjustment: "1",
          unitOfMeasure: "EA",
          reason: "Correction",
          ...correctionMetadata,
          idempotencyKey: "invalid-adjustment",
        }),
      )

      assert.strictEqual(invalidAdjustmentWarehouse._tag, "SchemaError")

      const invalidTransferWarehouse = yield* Effect.flip(
        Schema.decodeUnknownEffect(CreateStockTransferInput)({
          principal,
          tenantId,
          sourceWarehouseId: "not-a-uuid",
          destinationWarehouseId: "00000000-0000-4000-8000-000000000002",
          lines: [
            {
              itemId: "00000000-0000-4000-8000-000000000003",
              quantity: "1",
            },
          ],
        }),
      )

      assert.strictEqual(invalidTransferWarehouse._tag, "SchemaError")

      const duplicateTransferItems = yield* Effect.flip(
        Schema.decodeUnknownEffect(CreateStockTransferInput)({
          principal,
          tenantId,
          sourceWarehouseId: "00000000-0000-4000-8000-000000000002",
          destinationWarehouseId: "00000000-0000-4000-8000-000000000004",
          lines: [
            { itemId: "00000000-0000-4000-8000-000000000003", quantity: "1" },
            { itemId: "00000000-0000-4000-8000-000000000003", quantity: "2" },
          ],
        }),
      )

      assert.strictEqual(duplicateTransferItems._tag, "SchemaError")

      const sameWarehouseTransfer = yield* Effect.flip(
        Schema.decodeUnknownEffect(CreateStockTransferInput)({
          principal,
          tenantId,
          sourceWarehouseId: "00000000-0000-4000-8000-000000000002",
          destinationWarehouseId: "00000000-0000-4000-8000-000000000002",
          lines: [
            {
              itemId: "00000000-0000-4000-8000-000000000003",
              quantity: "1",
            },
          ],
        }),
      )

      assert.strictEqual(sameWarehouseTransfer._tag, "SchemaError")

      const invalidTransfer = yield* Effect.flip(
        Schema.decodeUnknownEffect(ConfirmStockTransferInput)({
          principal,
          tenantId,
          transferId: "not-a-uuid",
        }),
      )

      assert.strictEqual(invalidTransfer._tag, "SchemaError")

      const invalidReservation = yield* Effect.flip(
        Schema.decodeUnknownEffect(ReleaseReservationInput)({
          principal,
          tenantId,
          reservationId: "not-a-uuid",
        }),
      )

      assert.strictEqual(invalidReservation._tag, "SchemaError")
    }),
  )

  it.effect("bounds positive inventory quantities to PostgreSQL bigint", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Schema.decodeUnknownEffect(StockTransferLine)({
          itemId: "item",
          quantity: "9223372036854775808",
        }),
      )

      assert.strictEqual(error._tag, "SchemaError")
    }),
  )

  it.effect("bounds stock-balance quantities to PostgreSQL bigint", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Schema.decodeUnknownEffect(StockBalance)({
          tenantId: "00000000-0000-4000-8000-000000000001",
          warehouseId: "00000000-0000-4000-8000-000000000002",
          itemId: "00000000-0000-4000-8000-000000000003",
          onHand: "9223372036854775808",
          reserved: "0",
          inspection: "0",
          blocked: "0",
          unitOfMeasure: "EA",
        }),
      )

      assert.strictEqual(error._tag, "SchemaError")

      const exceedsOnHand = yield* Effect.flip(
        Schema.decodeUnknownEffect(StockBalance)({
          tenantId,
          warehouseId: "00000000-0000-4000-8000-000000000002",
          itemId: "00000000-0000-4000-8000-000000000003",
          onHand: "1",
          reserved: "2",
          inspection: "0",
          blocked: "0",
          unitOfMeasure: "EA",
        }),
      )

      assert.strictEqual(exceedsOnHand._tag, "SchemaError")
    }),
  )

  // [INV-AUTH-1]
  it.effect("denies inventory capability in an ungranted tenant", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService
        assert.instanceOf(
          yield* Effect.flip(
            inventory.createWarehouse({
              principal,
              tenantId: "00000000-0000-4000-8000-000000000003",
              legalEntityId,
              name: "Untrusted Warehouse",
            }),
          ),
          AuthorizationDenied,
        )
      }),
    ),
  )

  // [INV-STOCK-1]
  it.effect("receives and atomically reserves available stock", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const warehouse = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Main",
        })

        const item = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "sku-1",
          name: "Widget",
        })

        yield* Schema.decodeUnknownEffect(Warehouse)(warehouse)
        assert.strictEqual(
          (yield* Effect.flip(Schema.decodeUnknownEffect(Warehouse)({ ...warehouse, name: " " })))
            ._tag,
          "SchemaError",
        )
        assert.strictEqual(
          (yield* Effect.flip(
            Schema.decodeUnknownEffect(Warehouse)({ ...warehouse, name: " Main " }),
          ))._tag,
          "SchemaError",
        )
        yield* Schema.decodeUnknownEffect(Item)(item)
        assert.strictEqual(
          (yield* Effect.flip(Schema.decodeUnknownEffect(Item)({ ...item, sku: " " })))._tag,
          "SchemaError",
        )
        assert.strictEqual(
          (yield* Effect.flip(Schema.decodeUnknownEffect(Item)({ ...item, sku: "sku-1" })))._tag,
          "SchemaError",
        )
        assert.strictEqual(
          (yield* Effect.flip(Schema.decodeUnknownEffect(Item)({ ...item, name: " " })))._tag,
          "SchemaError",
        )
        assert.strictEqual(
          (yield* Effect.flip(Schema.decodeUnknownEffect(Item)({ ...item, name: " Widget " })))
            ._tag,
          "SchemaError",
        )

        const balance = yield* inventory.receiveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "10",
        })

        assert.instanceOf(
          yield* Effect.flip(
            inventory.reserveStock({
              principal,
              tenantId,
              warehouseId: warehouse.id,
              legalEntityId: "00000000-0000-4000-8000-000000000011",
              itemId: item.id,
              quantity: "1",
            }),
          ),
          StockReservationLegalEntityMismatch,
        )

        const reservation = yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "4",
          idempotencyKey: " reservation-1 ",
        })

        const repeated = yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "4",
          idempotencyKey: "reservation-1",
        })

        yield* Schema.decodeUnknownEffect(StockReservation)(reservation)
        assert.strictEqual(
          (yield* Effect.flip(
            Schema.decodeUnknownEffect(StockReservation)({
              ...reservation,
              idempotencyKey: "   ",
            }),
          ))._tag,
          "SchemaError",
        )

        assert.strictEqual(item.unitOfMeasure, "EA")
        assert.strictEqual(balance.onHand, "10")
        assert.strictEqual(balance.unitOfMeasure, "EA")
        assert.strictEqual(reservation.quantity, "4")
        assert.strictEqual(reservation.idempotencyKey, "reservation-1")
        assert.strictEqual(reservation.id, repeated.id)
      }),
    ),
  )

  // [INV-STOCK-2]
  it.effect("lists tenant-scoped inventory projections and append-only movement history", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const warehouse = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Read Warehouse",
        })

        const item = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "read-item",
          name: "Read Item",
        })

        yield* inventory.receiveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "10",
        })

        const reservation = yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "3",
          idempotencyKey: "read-reservation",
        })

        const warehouses = yield* inventory.listWarehouses({ principal, tenantId, limit: 10 })
        const items = yield* inventory.listItems({ principal, tenantId, search: "READ", limit: 10 })
        const balances = yield* inventory.listStockBalances({ principal, tenantId, limit: 10 })

        const reservations = yield* inventory.listStockReservations({
          principal,
          tenantId,
          status: "active",
        })

        const movements = yield* inventory.listStockMovements({ principal, tenantId, limit: 10 })

        assert.deepStrictEqual(warehouses, [warehouse])
        assert.deepStrictEqual(items, [item])
        assert.deepStrictEqual(balances, [
          {
            tenantId,
            warehouseId: warehouse.id,
            itemId: item.id,
            onHand: "10",
            reserved: "3",
            inspection: "0",
            blocked: "0",
            unitOfMeasure: "EA",
          },
        ])
        assert.deepStrictEqual(reservations, [reservation])
        assert.strictEqual(movements.length, 2)

        for (const movement of movements) yield* Schema.decodeUnknownEffect(StockMovement)(movement)
        assert.deepStrictEqual(
          movements.map((movement) => movement.kind),
          ["receipt", "reservation"],
        )
      }),
    ),
  )

  // [INV-STOCK-5]
  it.effect("validates receive warehouse legal entity when supplied", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const warehouse = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Scoped Receipt",
        })

        const item = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "scoped-receipt",
          name: "Scoped Receipt Item",
        })

        assert.instanceOf(
          yield* Effect.flip(
            inventory.receiveStock({
              principal,
              tenantId,
              warehouseId: warehouse.id,
              itemId: item.id,
              quantity: "1",
              legalEntityId: "00000000-0000-4000-8000-000000000099",
            }),
          ),
          InventoryWarehouseLegalEntityMismatch,
        )

        const balance = yield* inventory.receiveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "2",
          legalEntityId,
          referenceId: uuidv7(),
        })

        assert.strictEqual(balance.onHand, "2")
      }),
    ),
  )

  // [INV-STOCK-4]
  it.effect("applies normalized UOM corrections once and preserves reserved stock", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const invalidTenant = yield* Effect.flip(
          Schema.decodeUnknownEffect(AdjustStockInput)({
            principal,
            tenantId: "not-a-uuid",
            warehouseId: "00000000-0000-4000-8000-000000000002",
            itemId: "00000000-0000-4000-8000-000000000003",
            adjustment: "1",
            unitOfMeasure: "EA",
            reason: "cycle count",
            ...correctionMetadata,
            idempotencyKey: "invalid-tenant",
          }),
        )

        assert.strictEqual(invalidTenant._tag, "SchemaError")

        const warehouse = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Adjustments",
        })

        const item = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "adjustment-item",
          name: "Adjustment Item",
          unitOfMeasure: "box",
        })

        assert.strictEqual(item.unitOfMeasure, "BOX")
        yield* inventory.receiveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "10",
        })
        yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "4",
        })

        const correction = yield* inventory.adjustStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          adjustment: "-6",
          unitOfMeasure: "box",
          reason: "  Count correction  ",
          ...correctionMetadata,
          idempotencyKey: " correction-1 ",
        })

        yield* Schema.decodeUnknownEffect(StockCorrection)(correction)
        assert.strictEqual(
          (yield* Effect.flip(
            Schema.decodeUnknownEffect(StockCorrection)({
              ...correction,
              reason: " Count correction ",
            }),
          ))._tag,
          "SchemaError",
        )
        assert.strictEqual(
          (yield* Effect.flip(
            Schema.decodeUnknownEffect(StockCorrection)({
              ...correction,
              idempotencyKey: " correction-1 ",
            }),
          ))._tag,
          "SchemaError",
        )

        const repeated = yield* inventory.adjustStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          adjustment: "-6",
          unitOfMeasure: "BOX",
          reason: "Count correction",
          ...correctionMetadata,
          idempotencyKey: "correction-1",
        })

        assert.strictEqual(correction.id, repeated.id)
        assert.strictEqual(correction.unitOfMeasure, "BOX")
        assert.strictEqual(correction.reason, "Count correction")
        assert.instanceOf(
          yield* Effect.flip(
            inventory.adjustStock({
              principal,
              tenantId,
              warehouseId: warehouse.id,
              itemId: item.id,
              adjustment: "-1",
              unitOfMeasure: "BOX",
              reason: "Below reservation",
              ...correctionMetadata,
              idempotencyKey: "correction-2",
            }),
          ),
          StockUnavailable,
        )
        assert.instanceOf(
          yield* Effect.flip(
            inventory.adjustStock({
              principal,
              tenantId,
              warehouseId: warehouse.id,
              itemId: item.id,
              adjustment: "1",
              unitOfMeasure: "EA",
              reason: "Wrong unit",
              ...correctionMetadata,
              idempotencyKey: "correction-3",
            }),
          ),
          InventoryUnitOfMeasureMismatch,
        )

        const correctionConflict = yield* Effect.flip(
          inventory.adjustStock({
            principal,
            tenantId,
            warehouseId: warehouse.id,
            itemId: item.id,
            adjustment: "1",
            unitOfMeasure: "BOX",
            reason: "Changed payload",
            ...correctionMetadata,
            idempotencyKey: " correction-1 ",
          }),
        )

        assert.instanceOf(correctionConflict, StockCorrectionIdempotencyConflict)
        assert.strictEqual(correctionConflict.idempotencyKey, "correction-1")
      }),
    ),
  )

  // [INV-STOCK-3]
  it.effect("stock corrected atomic publication preserves metadata and one event on retry", () => {
    const events: EventEnvelope[] = []

    return withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const warehouse = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Atomic Event",
        })

        const item = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "atomic-event",
          name: "Atomic Event Item",
        })

        const input = {
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          adjustment: "5",
          unitOfMeasure: "EA",
          reason: "Cycle count",
          commandId: "stock-correction-command",
          correlationId: "stock-correction-correlation",
          causationId: "stock-count-requested",
          idempotencyKey: "stock-correction-idempotency",
        }

        const correction = yield* inventory.adjustStock(input)

        const retry = yield* inventory.adjustStock({
          ...input,
          commandId: "stock-correction-retry-command",
          correlationId: "stock-correction-retry-correlation",
        })

        assert.strictEqual(retry.id, correction.id)
        assert.strictEqual(events.length, 1)
        assert.notStrictEqual(events[0]?.eventId, correction.id)
        assert.deepStrictEqual(events[0], {
          eventId: events[0]!.eventId,
          eventType: "inventory.stock.corrected",
          eventVersion: 1,
          tenantId,
          aggregateType: "inventory.stock_correction",
          aggregateId: correction.id,
          commandId: input.commandId,
          correlationId: input.correlationId,
          causationId: input.causationId,
          idempotencyKey: input.idempotencyKey,
          actorPrincipalId: principal.userAccountId,
          occurredAt: events[0]!.occurredAt,
          payload: {
            correctionId: correction.id,
            warehouseId: warehouse.id,
            itemId: item.id,
          },
          publishedAt: null,
          legalEntityId: null,
          attempts: 0,
        })
        assert.ok(Number.isFinite(new Date(events[0]!.occurredAt).getTime()))
      }),
      capabilities,
      makeRecordingMessagingLayer(events),
    )
  })

  // [INV-STOCK-3]
  it.effect("stock corrected atomic publication rolls back when messaging append fails", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const warehouse = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Atomic Rollback",
        })

        const item = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "atomic-rollback",
          name: "Atomic Rollback Item",
        })

        const input = {
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          adjustment: "5",
          unitOfMeasure: "EA",
          reason: "Cycle count",
          ...correctionMetadata,
          idempotencyKey: "stock-correction-rollback",
        }

        assert.instanceOf(yield* Effect.flip(inventory.adjustStock(input)), DatabaseFailure)
        yield* inventory.adjustStock(input)
        yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "5",
        })
        assert.instanceOf(
          yield* Effect.flip(
            inventory.reserveStock({
              principal,
              tenantId,
              warehouseId: warehouse.id,
              itemId: item.id,
              quantity: "1",
            }),
          ),
          StockUnavailable,
        )
      }),
      capabilities,
      makeFailOnceMessagingLayer(),
    ),
  )

  // [INV-AUTH-1]
  it.effect("requires the stock adjustment capability", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService
        assert.instanceOf(
          yield* Effect.flip(
            inventory.adjustStock({
              principal,
              tenantId,
              warehouseId: "00000000-0000-4000-8000-000000000002",
              itemId: "00000000-0000-4000-8000-000000000003",
              adjustment: "1",
              unitOfMeasure: "EA",
              reason: "Correction",
              ...correctionMetadata,
              idempotencyKey: "correction-denied",
            }),
          ),
          AuthorizationDenied,
        )
      }),
      capabilities.filter((capability) => capability !== InventoryCapabilities.stockAdjust),
    ),
  )

  // [INV-STOCK-1]
  it.effect("releases and fulfills active reservations exactly once", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const warehouse = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Main",
        })

        const item = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "sku-terminal",
          name: "Widget",
        })

        yield* inventory.receiveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "10",
        })

        const released = yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "4",
        })

        assert.strictEqual(
          (yield* inventory.releaseReservation({
            principal,
            tenantId,
            reservationId: released.id,
          })).status,
          "released",
        )
        assert.strictEqual(
          (yield* inventory.releaseReservation({
            principal,
            tenantId,
            reservationId: released.id,
          })).id,
          released.id,
        )
        assert.instanceOf(
          yield* Effect.flip(
            inventory.fulfillReservation({
              principal,
              tenantId,
              reservationId: released.id,
            }),
          ),
          StockReservationInvalidState,
        )

        const allAvailable = yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "10",
        })

        yield* inventory.releaseReservation({
          principal,
          tenantId,
          reservationId: allAvailable.id,
        })

        const fulfilled = yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "4",
        })

        assert.strictEqual(
          (yield* inventory.fulfillReservation({
            principal,
            tenantId,
            reservationId: fulfilled.id,
          })).status,
          "fulfilled",
        )
        assert.strictEqual(
          (yield* inventory.fulfillReservation({
            principal,
            tenantId,
            reservationId: fulfilled.id,
          })).id,
          fulfilled.id,
        )
        assert.instanceOf(
          yield* Effect.flip(
            inventory.releaseReservation({
              principal,
              tenantId,
              reservationId: fulfilled.id,
            }),
          ),
          StockReservationInvalidState,
        )
        assert.instanceOf(
          yield* Effect.flip(
            inventory.reserveStock({
              principal,
              tenantId,
              warehouseId: warehouse.id,
              itemId: item.id,
              quantity: "7",
            }),
          ),
          StockUnavailable,
        )
      }),
    ),
  )

  // [INV-STOCK-3]
  it.effect("rejects an idempotency key reused for different stock", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const warehouse = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Main",
        })

        const item = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "sku-key",
          name: "Widget",
        })

        yield* inventory.receiveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "10",
        })
        yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: warehouse.id,
          itemId: item.id,
          quantity: "4",
          idempotencyKey: "reservation-conflict",
        })

        const reservationConflict = yield* Effect.flip(
          inventory.reserveStock({
            principal,
            tenantId,
            warehouseId: warehouse.id,
            itemId: item.id,
            quantity: "5",
            idempotencyKey: " reservation-conflict ",
          }),
        )

        assert.instanceOf(reservationConflict, StockReservationIdempotencyConflict)
        assert.strictEqual(reservationConflict.idempotencyKey, "reservation-conflict")
      }),
    ),
  )

  // [INV-STOCK-1]
  it.effect("rejects reservations above available stock", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const warehouse = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Main",
        })

        const item = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "sku-1",
          name: "Widget",
        })

        const error = yield* Effect.flip(
          inventory.reserveStock({
            principal,
            tenantId,
            warehouseId: warehouse.id,
            itemId: item.id,
            quantity: "1",
          }),
        )

        assert.instanceOf(error, StockUnavailable)
      }),
    ),
  )

  // [INV-XFER-1]
  it.effect("moves multiple items only across the confirmed and completed states", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const source = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Source",
        })

        const destination = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Destination",
        })

        const widget = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "widget",
          name: "Widget",
        })

        const cable = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "cable",
          name: "Cable",
        })

        yield* inventory.receiveStock({
          principal,
          tenantId,
          warehouseId: source.id,
          itemId: widget.id,
          quantity: "10",
        })
        yield* inventory.receiveStock({
          principal,
          tenantId,
          warehouseId: source.id,
          itemId: cable.id,
          quantity: "8",
        })

        const transfer = yield* inventory.createTransfer({
          principal,
          tenantId,
          sourceWarehouseId: source.id,
          destinationWarehouseId: destination.id,
          lines: [
            { itemId: widget.id, quantity: "4" },
            { itemId: cable.id, quantity: "3" },
          ],
        })

        yield* Schema.decodeUnknownEffect(StockTransfer)(transfer)
        assert.strictEqual(transfer.status, "draft")
        assert.strictEqual(transfer.confirmedAt, null)
        assert.strictEqual(transfer.completedAt, null)
        assert.strictEqual(
          (yield* Effect.flip(
            Schema.decodeUnknownEffect(StockTransfer)({
              ...transfer,
              status: "confirmed",
              confirmedAt: null,
            }),
          ))._tag,
          "SchemaError",
        )
        assert.strictEqual(
          (yield* Effect.flip(
            Schema.decodeUnknownEffect(StockTransfer)({
              ...transfer,
              destinationWarehouseId: transfer.sourceWarehouseId,
            }),
          ))._tag,
          "SchemaError",
        )
        assert.strictEqual(
          (yield* Effect.flip(
            Schema.decodeUnknownEffect(StockTransfer)({ ...transfer, lines: [] }),
          ))._tag,
          "SchemaError",
        )
        assert.strictEqual(
          (yield* Effect.flip(
            Schema.decodeUnknownEffect(StockTransfer)({
              ...transfer,
              lines: [transfer.lines[0]!, transfer.lines[0]!],
            }),
          ))._tag,
          "SchemaError",
        )

        assert.instanceOf(
          yield* Effect.flip(
            inventory.completeTransfer({
              principal,
              tenantId,
              transferId: transfer.id,
            }),
          ),
          StockTransferInvalidState,
        )

        // Reserving the remaining source availability proves creation did not deduct stock.
        yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: source.id,
          itemId: widget.id,
          quantity: "6",
        })
        yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: source.id,
          itemId: cable.id,
          quantity: "5",
        })

        const confirmed = yield* inventory.confirmTransfer({
          principal,
          tenantId,
          transferId: transfer.id,
        })

        assert.strictEqual(confirmed.status, "confirmed")
        assert.ok(confirmed.confirmedAt)
        assert.strictEqual(confirmed.completedAt, null)
        assert.instanceOf(
          yield* Effect.flip(
            inventory.reserveStock({
              principal,
              tenantId,
              warehouseId: source.id,
              itemId: widget.id,
              quantity: "1",
            }),
          ),
          StockUnavailable,
        )

        const completed = yield* inventory.completeTransfer({
          principal,
          tenantId,
          transferId: transfer.id,
        })

        assert.strictEqual(completed.status, "completed")
        assert.ok(completed.confirmedAt)
        assert.ok(completed.completedAt)

        yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: destination.id,
          itemId: widget.id,
          quantity: "4",
        })
        yield* inventory.reserveStock({
          principal,
          tenantId,
          warehouseId: destination.id,
          itemId: cable.id,
          quantity: "3",
        })
      }),
    ),
  )

  // [INV-STOCK-5]
  it.effect("rejects transfers across legal entities", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const source = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId: "00000000-0000-4000-8000-000000000011",
          name: "Source",
        })

        const destination = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId: "00000000-0000-4000-8000-000000000012",
          name: "Destination",
        })

        const error = yield* Effect.flip(
          inventory.createTransfer({
            principal,
            tenantId,
            sourceWarehouseId: source.id,
            destinationWarehouseId: destination.id,
            lines: [
              {
                itemId: "00000000-0000-4000-8000-000000000099",
                quantity: "1",
              },
            ],
          }),
        )

        assert.instanceOf(error, StockTransferDifferentLegalEntity)
      }),
    ),
  )

  // [INV-XFER-1]
  it.effect("requires a capability to confirm a transfer", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const source = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Source",
        })

        const destination = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Destination",
        })

        const item = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "sku-1",
          name: "Widget",
        })

        const transfer = yield* inventory.createTransfer({
          principal,
          tenantId,
          sourceWarehouseId: source.id,
          destinationWarehouseId: destination.id,
          lines: [{ itemId: item.id, quantity: "1" }],
        })

        const error = yield* Effect.flip(
          inventory.confirmTransfer({
            principal,
            tenantId,
            transferId: transfer.id,
          }),
        )

        assert.instanceOf(error, AuthorizationDenied)
      }),
      capabilities.filter(
        (capability) => capability !== InventoryCapabilities.stockTransferConfirm,
      ),
    ),
  )

  // [INV-XFER-1]
  it.effect("requires a separate capability to complete a transfer", () =>
    withInventory(
      Effect.gen(function* () {
        const inventory = yield* InventoryService

        const source = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Source",
        })

        const destination = yield* inventory.createWarehouse({
          principal,
          tenantId,
          legalEntityId,
          name: "Destination",
        })

        const item = yield* inventory.createItem({
          principal,
          tenantId,
          sku: "sku-1",
          name: "Widget",
        })

        yield* inventory.receiveStock({
          principal,
          tenantId,
          warehouseId: source.id,
          itemId: item.id,
          quantity: "1",
        })

        const transfer = yield* inventory.createTransfer({
          principal,
          tenantId,
          sourceWarehouseId: source.id,
          destinationWarehouseId: destination.id,
          lines: [{ itemId: item.id, quantity: "1" }],
        })

        yield* inventory.confirmTransfer({ principal, tenantId, transferId: transfer.id })

        const error = yield* Effect.flip(
          inventory.completeTransfer({
            principal,
            tenantId,
            transferId: transfer.id,
          }),
        )

        assert.instanceOf(error, AuthorizationDenied)
      }),
      capabilities.filter(
        (capability) => capability !== InventoryCapabilities.stockTransferComplete,
      ),
    ),
  )
})
