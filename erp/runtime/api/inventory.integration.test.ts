import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpApiTest from "effect/http-api/HttpApiTest"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"

import {
  AuthService,
  type AuthServiceContract,
  TenantTimeZoneUnknown,
} from "../../../framework/modules/auth/mod.ts"
import type { InventoryService as InventoryServiceContract } from "../../modules/inventory/mod.ts"
import {
  InventoryService,
  IdentityAssignmentService,
  StockConditionService,
  StockDayService,
  StockKeepingService,
  type StockKeepingServiceContract,
} from "../../modules/inventory/mod.ts"
import { partial } from "../../../tests/support/partial.ts"
import { unusedService } from "../../../tests/support/unused-service.ts"
import { ApiServiceUnavailable, BearerAuth, CurrentPrincipal, TumaataApi } from "./api.ts"
import { moduleApi } from "../../../framework/modules/http/mod.ts"
import {
  InventoryHttpGroup,
  InventoryHttpHandlers as InventoryHandlers,
} from "../../modules/inventory/http.ts"
import { noDocumentLists } from "../../../tests/support/no-document-lists.ts"

const tenantId = "018f1000-0000-7000-8000-000000000001"
const warehouseId = "018f1000-0000-7000-8000-000000000002"
const itemId = "018f1000-0000-7000-8000-000000000003"
const reservationId = "018f1000-0000-7000-8000-000000000004"
const transferId = "018f1000-0000-7000-8000-000000000005"
const movementId = "018f1000-0000-7000-8000-000000000006"
const destinationWarehouseId = "018f1000-0000-7000-8000-000000000007"
const legalEntityId = "018f1000-0000-7000-8000-000000000008"
const principal = { userAccountId: "inventory-api-user", sessionId: "inventory-api-session" }

const warehouse = {
  id: warehouseId,
  tenantId,
  legalEntityId,
  primaryBranchId: null,
  name: "Main",
}

const item = { id: itemId, tenantId, sku: "SKU-1", name: "Widget", unitOfMeasure: "EA" }

const balance = {
  tenantId,
  warehouseId,
  itemId,
  onHand: "10",
  reserved: "2",
  inspection: "0",
  blocked: "0",
  unitOfMeasure: "EA",
}

const reservation = {
  id: reservationId,
  tenantId,
  warehouseId,
  itemId,
  quantity: "2",
  idempotencyKey: "reserve-1",
  status: "active" as const,
  identity: null,
}

const transfer = {
  id: transferId,
  tenantId,
  legalEntityId,
  sourceWarehouseId: warehouseId,
  destinationWarehouseId,
  status: "draft" as const,
  confirmedAt: null,
  completedAt: null,
  lines: [{ itemId, quantity: "1" }],
}

const movement = {
  id: movementId,
  tenantId,
  warehouseId,
  itemId,
  quantity: "10",
  kind: "receipt" as const,
  referenceId: null,
  unitOfMeasure: "EA",
  reason: null,
  beforeTracking: false,
  idempotencyKey: null,
}

const unused = () => Effect.die(new Error("unused inventory endpoint in API integration test"))

const inventoryService: InventoryServiceContract = {
  listWarehouses: () => Effect.succeed([warehouse]),
  listItems: () => Effect.succeed([item]),
  listStockBalances: () => Effect.succeed([balance]),
  listStockReservations: () => Effect.succeed([reservation]),
  listStockTransfers: () => Effect.succeed([transfer]),
  listStockMovements: () => Effect.succeed([movement]),
  createWarehouse: unused,
  createItem: unused,
  receiveStock: unused,
  adjustStock: unused,
  reserveStock: unused,
  releaseReservation: unused,
  fulfillReservation: unused,
  createTransfer: unused,
  confirmTransfer: unused,
  completeTransfer: unused,
}

const stockDayCalls: Array<{ readonly name: string; readonly input: unknown }> = []

const stockDay = (name: string) => (input: { readonly legalEntityId: string }) =>
  Effect.sync(() => {
    stockDayCalls.push({ name, input })

    return {
      legalEntityId: input.legalEntityId,
      timeZone: "Asia/Jakarta",
      today: "2027-01-11",
      closedThrough: "2027-01-10",
      changes: [],
    }
  })

const stockDays = Layer.succeed(
  StockDayService,
  StockDayService.of({
    get: stockDay("get"),
    close: stockDay("close"),
    reopen: stockDay("reopen"),
  }),
)

const assignmentCalls: Array<unknown> = []

const assignment = {
  id: "01920000-0000-7000-8000-000000000099",
  number: 1,
  itemId: "01920000-0000-7000-8000-000000000098",
  fromTracking: "none" as const,
  tracking: "serial" as const,
  reason: "Mulai lacak",
  countedBy: "Sari",
  postedBy: "user",
  assignedAt: "2027-01-11T00:00:00.000Z",
  lines: [],
}

const identityAssignments = Layer.succeed(
  IdentityAssignmentService,
  IdentityAssignmentService.of({
    list: (input) =>
      Effect.sync(() => {
        assignmentCalls.push(input)

        return [assignment]
      }),
    assign: (input) =>
      Effect.sync(() => {
        assignmentCalls.push(input)

        return assignment
      }),
  }),
)

const conditionCalls: unknown[] = []

const conditionChange = {
  id: movementId,
  warehouseId,
  itemId,
  quantity: "2",
  from: "available" as const,
  to: "blocked" as const,
  identity: null,
  reason: "Penyok",
  reasonCode: null,
  source: null,
  changedBy: "user",
  changedAt: "2027-01-11T00:00:00.000Z",
}

const conditionReason = { code: "recall", label: "Recall", active: true }

const stockConditions = Layer.succeed(
  StockConditionService,
  StockConditionService.of({
    list: (input) =>
      Effect.sync(() => {
        conditionCalls.push(input)

        return [conditionChange]
      }),
    change: (input) =>
      Effect.sync(() => {
        conditionCalls.push(input)

        return { legalEntityId, change: conditionChange, reservationIds: [reservationId] }
      }),
    renewLot: () => Effect.die("not renewed here"),
    holdLot: (input) =>
      Effect.sync(() => {
        conditionCalls.push(input)

        return {
          changes: [conditionChange],
          reservationIds: [],
          issued: [],
          moreIssued: false,
        }
      }),
    releaseLot: (input) =>
      Effect.sync(() => {
        conditionCalls.push(input)

        return { changes: [conditionChange] }
      }),
    listReasons: (input) =>
      Effect.sync(() => {
        conditionCalls.push(input)

        return [conditionReason]
      }),
    setReason: (input) =>
      Effect.sync(() => {
        conditionCalls.push(input)

        return conditionReason
      }),
  }),
)

const tenantToday = Layer.mergeAll(
  identityAssignments,
  stockConditions,
  stockDays,
  Layer.succeed(
    AuthService,
    partial<AuthServiceContract>()({ currentTenantDate: () => Effect.succeed("2027-01-11") }),
  ),
)

const TestHttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

it.layer(TestHttpServices)("inventory API read projections", (it) => {
  it.effect("forwards tenant and bearer context to every inventory read", () =>
    Effect.gen(function* () {
      const bearer = Layer.succeed(BearerAuth, {
        bearer: (effect) => Effect.provideService(effect, CurrentPrincipal, principal),
      })

      const bearerClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request, next }) =>
        next(HttpClientRequest.bearerToken(request, "inventory-token")),
      )

      const handlers = InventoryHandlers.pipe(
        Layer.provide(bearer),
        Layer.provide(tenantToday),
        Layer.provide(noDocumentLists),
        Layer.provide(Layer.succeed(InventoryService, inventoryService)),
        Layer.provide(
          Layer.succeed(
            StockKeepingService,
            unusedService<StockKeepingServiceContract>("stock keeping"),
          ),
        ),
      )

      const client = yield* HttpApiTest.groups(TumaataApi, ["Inventory"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
      )

      assert.deepStrictEqual(
        yield* client.Inventory.listWarehouses({
          headers: { "x-tenant-id": tenantId },
          query: { legalEntityId, limit: 10 },
        }),
        [warehouse],
      )
      assert.deepStrictEqual(
        yield* client.Inventory.listItems({
          headers: { "x-tenant-id": tenantId },
          query: { search: "SKU", limit: 10 },
        }),
        [item],
      )
      assert.deepStrictEqual(
        yield* client.Inventory.listStockBalances({
          headers: { "x-tenant-id": tenantId },
          query: { warehouseId, itemId, limit: 10 },
        }),
        [balance],
      )
      assert.deepStrictEqual(
        yield* client.Inventory.listStockReservations({
          headers: { "x-tenant-id": tenantId },
          query: { status: "active", limit: 10 },
        }),
        [reservation],
      )
      assert.deepStrictEqual(
        yield* client.Inventory.listStockTransfers({
          headers: { "x-tenant-id": tenantId },
          query: { warehouseId, status: "draft", limit: 10 },
        }),
        [transfer],
      )
      assert.deepStrictEqual(
        yield* client.Inventory.listStockMovements({
          headers: { "x-tenant-id": tenantId },
          query: { warehouseId, itemId, kind: "receipt", limit: 10 },
        }),
        [movement],
      )
    }),
  )

  it.effect("sets item tracking and closes stock days through the Inventory routes", () =>
    Effect.gen(function* () {
      const calls: Array<Parameters<StockKeepingServiceContract["setItemTracking"]>[0]> = []

      const stock = partial<StockKeepingServiceContract>()({
        setItemTracking: (input: Parameters<StockKeepingServiceContract["setItemTracking"]>[0]) =>
          Effect.sync(() => {
            calls.push(input)

            return { itemId, tracking: "lot" as const }
          }),
      })

      const bearer = Layer.succeed(BearerAuth, {
        bearer: (effect) => Effect.provideService(effect, CurrentPrincipal, principal),
      })

      const bearerClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request, next }) =>
        next(HttpClientRequest.bearerToken(request, "inventory-token")),
      )

      const handlers = InventoryHandlers.pipe(
        Layer.provide(bearer),
        Layer.provide(tenantToday),
        Layer.provide(noDocumentLists),
        Layer.provide(Layer.succeed(InventoryService, inventoryService)),
        Layer.provide(Layer.succeed(StockKeepingService, stock)),
      )

      const client = yield* HttpApiTest.groups(TumaataApi, ["Inventory"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
      )

      assert.deepStrictEqual(
        yield* client.Inventory.setItemTracking({
          params: { id: itemId },
          headers: { "x-tenant-id": tenantId },
          payload: { tracking: "lot" },
        }),
        { itemId, tracking: "lot" },
      )

      assert.deepStrictEqual(calls, [{ principal, tenantId, itemId, tracking: "lot" }])

      const entity = { params: { id: legalEntityId }, headers: { "x-tenant-id": tenantId } }
      const scope = { principal, tenantId, legalEntityId }
      stockDayCalls.length = 0
      yield* client.Inventory.getStockDays(entity)
      yield* client.Inventory.closeStockDay({ ...entity, payload: { day: "2027-01-10" } })
      yield* client.Inventory.reopenStockDay({
        ...entity,
        payload: { day: "2027-01-10", reason: "Truk telat" },
      })
      assert.deepStrictEqual(stockDayCalls, [
        { name: "get", input: scope },
        { name: "close", input: { ...scope, day: "2027-01-10" } },
        { name: "reopen", input: { ...scope, day: "2027-01-10", reason: "Truk telat" } },
      ])

      const item = { params: { id: itemId }, headers: { "x-tenant-id": tenantId } }

      const payload = {
        tracking: "serial" as const,
        reason: "Mulai lacak",
        countedBy: "Sari",
        lines: [],
      }

      assignmentCalls.length = 0
      yield* client.Inventory.assignIdentity({ ...item, payload })
      assert.deepStrictEqual(yield* client.Inventory.listIdentityAssignments(item), [assignment])
      assert.deepStrictEqual(assignmentCalls, [
        { principal, tenantId, itemId, ...payload },
        { principal, tenantId, itemId },
      ])
    }),
  )

  // [INV-COND-1] [INV-COND-2] ADR-0197: the routes pass the condition, the reason, and the lot.
  it.effect("changes a condition, holds a lot, and lists the changes", () =>
    Effect.gen(function* () {
      const bearer = Layer.succeed(BearerAuth, {
        bearer: (effect) => Effect.provideService(effect, CurrentPrincipal, principal),
      })

      const bearerClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request, next }) =>
        next(HttpClientRequest.bearerToken(request, "inventory-token")),
      )

      const handlers = InventoryHandlers.pipe(
        Layer.provide(bearer),
        Layer.provide(tenantToday),
        Layer.provide(noDocumentLists),
        Layer.provide(Layer.succeed(InventoryService, inventoryService)),
        Layer.provide(
          Layer.succeed(
            StockKeepingService,
            unusedService<StockKeepingServiceContract>("stock keeping"),
          ),
        ),
      )

      const client = yield* HttpApiTest.groups(TumaataApi, ["Inventory"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
      )

      const headers = { "x-tenant-id": tenantId }

      const change = {
        changeId: movementId,
        itemId,
        quantity: "2",
        from: "available" as const,
        to: "blocked" as const,
        reason: "Penyok",
      }

      const hold = { lot: "L1", to: "blocked" as const, reason: "Recall" }
      conditionCalls.length = 0

      assert.deepStrictEqual(
        yield* client.Inventory.changeStockCondition({
          headers,
          params: { id: warehouseId },
          payload: change,
        }),
        { legalEntityId, change: conditionChange, reservationIds: [reservationId] },
      )
      yield* client.Inventory.holdLot({ headers, params: { id: itemId }, payload: hold })
      yield* client.Inventory.listStockConditionChanges({ headers, query: { itemId, limit: 5 } })
      const release = { lot: "L1", to: "available" as const, reason: "Aman" }
      yield* client.Inventory.releaseLot({ headers, params: { id: itemId }, payload: release })
      yield* client.Inventory.setStockConditionReason({ headers, payload: conditionReason })
      yield* client.Inventory.listStockConditionReasons({ headers })
      assert.deepStrictEqual(conditionCalls, [
        { principal, tenantId, warehouseId, ...change },
        { principal, tenantId, itemId, ...hold },
        { principal, tenantId, itemId, limit: 5 },
        { principal, tenantId, itemId, ...release },
        { principal, tenantId, ...conditionReason },
        { principal, tenantId },
      ])
    }),
  )

  // [INV-TRK-5] [INV-TRK-6] ADR-0140: the routes take fulfilment identity and use the tenant's date.
  it.effect("reserves and fulfils with the tenant's date", () =>
    Effect.gen(function* () {
      const reserves: Array<Parameters<InventoryServiceContract["reserveStock"]>[0]> = []
      const fulfils: Array<Parameters<InventoryServiceContract["fulfillReservation"]>[0]> = []

      const inventory: InventoryServiceContract = {
        ...inventoryService,
        reserveStock: (input) =>
          Effect.sync(() => {
            reserves.push(input)

            return reservation
          }),
        fulfillReservation: (input) =>
          Effect.sync(() => {
            fulfils.push(input)

            return { ...reservation, status: "fulfilled" as const }
          }),
      }

      const bearer = Layer.succeed(BearerAuth, {
        bearer: (effect) => Effect.provideService(effect, CurrentPrincipal, principal),
      })

      const bearerClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request, next }) =>
        next(HttpClientRequest.bearerToken(request, "inventory-token")),
      )

      const handlers = InventoryHandlers.pipe(
        Layer.provide(bearer),
        Layer.provide(tenantToday),
        Layer.provide(noDocumentLists),
        Layer.provide(Layer.succeed(InventoryService, inventory)),
        Layer.provide(
          Layer.succeed(
            StockKeepingService,
            unusedService<StockKeepingServiceContract>("stock keeping"),
          ),
        ),
      )

      const client = yield* HttpApiTest.groups(TumaataApi, ["Inventory"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
      )

      const headers = { "x-tenant-id": tenantId }
      const lots = { lots: [{ code: "L1", quantity: "2" }] }

      yield* client.Inventory.reserveStock({
        headers,
        payload: { warehouseId, itemId, quantity: "2", identity: lots },
      })
      yield* client.Inventory.fulfillReservation({
        params: { id: reservationId },
        headers,
        payload: undefined,
      })
      yield* client.Inventory.fulfillReservation({
        params: { id: reservationId },
        headers,
        payload: { identity: lots },
      })

      assert.deepStrictEqual(reserves, [
        {
          principal,
          tenantId,
          warehouseId,
          itemId,
          quantity: "2",
          identity: lots,
          businessDate: "2027-01-11",
        },
      ])
      assert.deepStrictEqual(fulfils, [
        { principal, tenantId, reservationId, businessDate: "2027-01-11" },
        { principal, tenantId, reservationId, identity: lots, businessDate: "2027-01-11" },
      ])
    }),
  )

  it.effect("fulfils from a request without a body, as the web client sends it", () => {
    const fulfils: Array<Parameters<InventoryServiceContract["fulfillReservation"]>[0]> = []

    const inventory: InventoryServiceContract = {
      ...inventoryService,
      fulfillReservation: (input) =>
        Effect.sync(() => {
          fulfils.push(input)

          return { ...reservation, status: "fulfilled" as const }
        }),
    }

    const handlers = InventoryHandlers.pipe(
      Layer.provide(
        Layer.succeed(BearerAuth, {
          bearer: (effect) => Effect.provideService(effect, CurrentPrincipal, principal),
        }),
      ),
      Layer.provide(tenantToday),
      Layer.provide(noDocumentLists),
      Layer.provide(Layer.succeed(InventoryService, inventory)),
      Layer.provide(
        Layer.succeed(
          StockKeepingService,
          unusedService<StockKeepingServiceContract>("stock keeping"),
        ),
      ),
    )

    return Effect.acquireUseRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          HttpApiBuilder.layer(moduleApi(InventoryHttpGroup)).pipe(
            Layer.provide(handlers),
            Layer.provide(TestHttpServices),
          ),
          { disableLogger: true },
        ),
      ),
      ({ handler }) =>
        Effect.gen(function* () {
          const response = yield* Effect.promise(() =>
            handler(
              new Request(`http://localhost/inventory/reservations/${reservationId}/fulfill`, {
                method: "POST",
                headers: {
                  authorization: "Bearer inventory-token",
                  "content-type": "application/json",
                  "x-tenant-id": tenantId,
                },
              }),
            ),
          )

          assert.strictEqual(response.status, 200)
          assert.deepStrictEqual(fulfils, [
            { principal, tenantId, reservationId, businessDate: "2027-01-11" },
          ])
        }),
      ({ dispose }) => Effect.promise(dispose),
    )
  })

  it.effect("answers service unavailable when the tenant's time zone is unknown", () =>
    Effect.gen(function* () {
      const bearer = Layer.succeed(BearerAuth, {
        bearer: (effect) => Effect.provideService(effect, CurrentPrincipal, principal),
      })

      const bearerClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request, next }) =>
        next(HttpClientRequest.bearerToken(request, "inventory-token")),
      )

      const unknownZone = Layer.succeed(
        AuthService,
        partial<AuthServiceContract>()({
          currentTenantDate: (id: string) =>
            Effect.fail(new TenantTimeZoneUnknown({ tenantId: id, timezone: "Mars/Olympus_Mons" })),
        }),
      )

      const handlers = InventoryHandlers.pipe(
        Layer.provide(bearer),
        Layer.provide(Layer.mergeAll(identityAssignments, stockConditions, stockDays, unknownZone)),
        Layer.provide(noDocumentLists),
        Layer.provide(Layer.succeed(InventoryService, inventoryService)),
        Layer.provide(
          Layer.succeed(
            StockKeepingService,
            unusedService<StockKeepingServiceContract>("stock keeping"),
          ),
        ),
      )

      const client = yield* HttpApiTest.groups(TumaataApi, ["Inventory"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
      )

      assert.instanceOf(
        yield* Effect.flip(
          client.Inventory.reserveStock({
            headers: { "x-tenant-id": tenantId },
            payload: { warehouseId, itemId, quantity: "2" },
          }),
        ),
        ApiServiceUnavailable,
      )
    }),
  )
})
