// HTTP adapter for this module (ADR-0094). Only the composition root imports this file.
import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as Schema from "effect/Schema"

import {
  documentListEndpoints,
  documentListOperations,
} from "../../../framework/modules/list-filters/mod.ts"
import {
  ApiErrors as errors,
  BaseApiErrorPolicy,
  BearerAuth,
  BoundedArray,
  CurrentPrincipal,
  NonEmptyString,
  ShortString,
  TenantHeaders as tenantHeaders,
  Uuid,
  apiErrorMapping,
  moduleApi,
} from "../../../framework/modules/http/mod.ts"
import { AuthService } from "../../../framework/modules/auth/mod.ts"
import {
  CalendarDate,
  FinancialMajorAmount,
  omitUndefined,
} from "../../../framework/foundation/mod.ts"
import {
  AssignIdentityInput,
  ChangedStockCondition,
  ChangeStockConditionInput,
  HeldLot,
  HoldLotInput,
  IdentityAssignment,
  IdentityAssignmentService,
  InventoryService,
  Item,
  CorrectedLot,
  CorrectLotInput,
  RenewLotInput,
  LotNearDate,
  ListLotsInput,
  LotExpiryFilter,
  LotProposal,
  LotStockPage,
  ProposeLotsInput,
  OpeningStockInput,
  OpeningStockLoad,
  ReleasedLot,
  ReleaseLotInput,
  StockConditionChange,
  StockConditionReason,
  StockConditionService,
  StockIdentity,
  StockKeepingService,
  UnusableCondition,
  ReopenStockDayInput,
  StockDays,
  StockDayService,
  StockValuation,
  ValuedStockMovement,
  StockBalance,
  StockCorrection,
  StockMovementKind,
  ListedStockMovement,
  StockReservation,
  StockReservationStatus,
  StockTransfer,
  StockTransferLine,
  StockTransferStatus,
  Warehouse,
  MovementPage,
  StockLists,
  StockPage,
} from "./mod.ts"

const CreatedWarehouse = Warehouse.pipe(HttpApiSchema.status(201))
const CreatedItem = Item.pipe(HttpApiSchema.status(201))
const CreatedReservation = StockReservation.pipe(HttpApiSchema.status(201))
const CreatedTransfer = StockTransfer.pipe(HttpApiSchema.status(201))

export const InventoryHttpGroup = HttpApiGroup.make("Inventory").add(
  ...documentListEndpoints(
    { one: "StockItem", many: "StockItems", page: StockPage },
    "/inventory/stock-list",
  ),
  ...documentListEndpoints(
    { one: "Movement", many: "Movements", page: MovementPage },
    "/inventory/movement-list",
  ),
  HttpApiEndpoint.get("listWarehouses", "/inventory/warehouses", {
    headers: tenantHeaders,
    query: {
      legalEntityId: Schema.optionalKey(Uuid),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(Warehouse),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listItems", "/inventory/items", {
    headers: tenantHeaders,
    query: {
      search: Schema.optionalKey(ShortString),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(Item),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listStockBalances", "/inventory/stock-balances", {
    headers: tenantHeaders,
    query: {
      warehouseId: Schema.optionalKey(Uuid),
      itemId: Schema.optionalKey(Uuid),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(StockBalance),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listLots", "/inventory/lots", {
    headers: tenantHeaders,
    query: {
      warehouseId: Schema.optionalKey(Uuid),
      itemId: Schema.optionalKey(Uuid),
      expiry: Schema.optionalKey(LotExpiryFilter),
      retestBy: ListLotsInput.fields.retestBy,
      supplierLot: ListLotsInput.fields.supplierLot,
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: LotStockPage,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("lotsNearDate", "/inventory/lots-near-date", {
    headers: tenantHeaders,
    query: { legalEntityId: Uuid },
    success: Schema.Array(LotNearDate),
    error: errors,
  }).middleware(BearerAuth),
  // It stores nothing; the lines are too many for a query.
  HttpApiEndpoint.post("proposeLots", "/inventory/lot-proposals", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      warehouseId: ProposeLotsInput.fields.warehouseId,
      on: ProposeLotsInput.fields.on,
      daysLeft: ProposeLotsInput.fields.daysLeft,
      lines: ProposeLotsInput.fields.lines,
    }),
    success: LotProposal,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listStockReservations", "/inventory/reservations", {
    headers: tenantHeaders,
    query: {
      warehouseId: Schema.optionalKey(Uuid),
      itemId: Schema.optionalKey(Uuid),
      status: Schema.optionalKey(StockReservationStatus),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(StockReservation),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listStockTransfers", "/inventory/transfers", {
    headers: tenantHeaders,
    query: {
      warehouseId: Schema.optionalKey(Uuid),
      status: Schema.optionalKey(StockTransferStatus),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(StockTransfer),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listStockMovements", "/inventory/movements", {
    headers: tenantHeaders,
    query: {
      warehouseId: Schema.optionalKey(Uuid),
      itemId: Schema.optionalKey(Uuid),
      kind: Schema.optionalKey(StockMovementKind),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(ListedStockMovement),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createWarehouse", "/inventory/warehouses", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      legalEntityId: Uuid,
      primaryBranchId: Schema.optionalKey(Uuid),
      name: ShortString,
    }),
    success: CreatedWarehouse,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createItem", "/inventory/items", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      sku: ShortString,
      name: ShortString,
      unitOfMeasure: Schema.optionalKey(ShortString),
    }),
    success: CreatedItem,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("adjustStock", "/inventory/adjustments", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      warehouseId: Uuid,
      itemId: Uuid,
      adjustment: NonEmptyString,
      identity: Schema.optionalKey(StockIdentity),
      unitOfMeasure: ShortString,
      reason: ShortString,
      commandId: ShortString,
      correlationId: ShortString,
      causationId: Schema.optionalKey(Schema.NullOr(ShortString)),
      idempotencyKey: ShortString,
    }),
    success: StockCorrection,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("receiveStock", "/inventory/receipts", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      warehouseId: Uuid,
      itemId: Uuid,
      quantity: NonEmptyString,
      legalEntityId: Schema.optionalKey(Uuid),
      referenceId: Schema.optionalKey(Uuid),
    }),
    success: StockBalance,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("reserveStock", "/inventory/reservations", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      warehouseId: Uuid,
      itemId: Uuid,
      quantity: NonEmptyString,
      identity: Schema.optionalKey(StockIdentity),
      legalEntityId: Schema.optionalKey(Uuid),
      idempotencyKey: Schema.optionalKey(ShortString),
    }),
    success: CreatedReservation,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("releaseReservation", "/inventory/reservations/:id/release", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: StockReservation,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("fulfillReservation", "/inventory/reservations/:id/fulfill", {
    params: { id: Uuid },
    headers: tenantHeaders,
    // An empty body names no identity. HttpApi accepts one only when `Undefined` is its own member.
    payload: [Schema.Struct({ identity: Schema.optionalKey(StockIdentity) }), Schema.Undefined],
    success: StockReservation,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createTransfer", "/inventory/transfers", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      sourceWarehouseId: Uuid,
      destinationWarehouseId: Uuid,
      lines: BoundedArray(StockTransferLine).check(Schema.isMinLength(1)),
    }),
    success: CreatedTransfer,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("confirmTransfer", "/inventory/transfers/:id/confirm", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: StockTransfer,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("completeTransfer", "/inventory/transfers/:id/complete", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: StockTransfer,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("registerProductItem", "/inventory/product-items", {
    headers: tenantHeaders,
    payload: Schema.Struct({ productId: Uuid }),
    success: Item,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setItemTracking", "/inventory/items/:id/tracking", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ tracking: Schema.Literals(["none", "lot", "serial"]) }),
    success: Schema.Struct({
      itemId: Uuid,
      tracking: Schema.Literals(["none", "lot", "serial"]),
    }),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listIdentityAssignments", "/inventory/items/:id/identity-assignments", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: Schema.Array(IdentityAssignment),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("assignIdentity", "/inventory/items/:id/identity-assignments", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      tracking: AssignIdentityInput.fields.tracking,
      reason: AssignIdentityInput.fields.reason,
      countedBy: AssignIdentityInput.fields.countedBy,
      lines: AssignIdentityInput.fields.lines,
    }),
    success: IdentityAssignment.pipe(HttpApiSchema.status(201)),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listStockConditionChanges", "/inventory/stock-condition-changes", {
    headers: tenantHeaders,
    query: {
      warehouseId: Schema.optionalKey(Uuid),
      itemId: Schema.optionalKey(Uuid),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(StockConditionChange),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("changeStockCondition", "/inventory/warehouses/:id/stock-conditions", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      changeId: ChangeStockConditionInput.fields.changeId,
      itemId: ChangeStockConditionInput.fields.itemId,
      quantity: ChangeStockConditionInput.fields.quantity,
      from: ChangeStockConditionInput.fields.from,
      to: ChangeStockConditionInput.fields.to,
      identity: ChangeStockConditionInput.fields.identity,
      reason: ChangeStockConditionInput.fields.reason,
      reasonCode: ChangeStockConditionInput.fields.reasonCode,
    }),
    success: ChangedStockCondition,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("correctLot", "/inventory/items/:id/lot-corrections", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      code: CorrectLotInput.fields.code,
      facts: CorrectLotInput.fields.facts,
      reason: CorrectLotInput.fields.reason,
    }),
    success: CorrectedLot,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("renewLot", "/inventory/items/:id/lot-renewals", {
    params: { id: Uuid },
    headers: tenantHeaders,
    // The document that tested a lot renews it itself, so nobody claims one here.
    payload: Schema.Struct({
      code: RenewLotInput.fields.code,
      retestOn: RenewLotInput.fields.retestOn,
      reason: RenewLotInput.fields.reason,
    }),
    success: CorrectedLot,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("holdLot", "/inventory/items/:id/lot-holds", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      lot: HoldLotInput.fields.lot,
      to: HoldLotInput.fields.to,
      reason: HoldLotInput.fields.reason,
      reasonCode: HoldLotInput.fields.reasonCode,
    }),
    success: HeldLot,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("releaseLot", "/inventory/items/:id/lot-holds/release", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      lot: ReleaseLotInput.fields.lot,
      to: ReleaseLotInput.fields.to,
      reason: ReleaseLotInput.fields.reason,
      reasonCode: ReleaseLotInput.fields.reasonCode,
    }),
    success: ReleasedLot,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listStockConditionReasons", "/inventory/stock-condition-reasons", {
    headers: tenantHeaders,
    success: Schema.Array(StockConditionReason),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("setStockConditionReason", "/inventory/stock-condition-reasons", {
    headers: tenantHeaders,
    payload: StockConditionReason,
    success: StockConditionReason,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("countStock", "/inventory/warehouses/:id/counts", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      countId: Uuid,
      postingDate: CalendarDate,
      lines: BoundedArray(
        Schema.Struct({
          itemId: Uuid,
          countedQuantity: Schema.String.check(Schema.isPattern(/^(0|[1-9]\d{0,17})$/)),
          condition: Schema.optionalKey(UnusableCondition),
          identity: Schema.optionalKey(StockIdentity),
          unitCost: Schema.optionalKey(FinancialMajorAmount),
        }),
      ),
    }),
    success: ValuedStockMovement,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("loadOpeningStock", "/inventory/warehouses/:id/opening-stock", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      openingId: OpeningStockInput.fields.openingId,
      cutoffDate: OpeningStockInput.fields.cutoffDate,
      revaluation: OpeningStockInput.fields.revaluation,
      lines: OpeningStockInput.fields.lines,
    }),
    success: OpeningStockLoad.pipe(HttpApiSchema.status(201)),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getStockDays", "/inventory/legal-entities/:id/stock-days", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: StockDays,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("closeStockDay", "/inventory/legal-entities/:id/stock-days/close", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ day: CalendarDate }),
    success: StockDays,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("reopenStockDay", "/inventory/legal-entities/:id/stock-days/reopen", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ day: CalendarDate, reason: ReopenStockDayInput.fields.reason }),
    success: StockDays,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("stockValuation", "/inventory/legal-entities/:id/valuation", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: StockValuation,
    error: errors,
  }).middleware(BearerAuth),
)

const InventoryHttpApi = moduleApi(InventoryHttpGroup)

export const InventoryHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  InventoryReferenceNotFound: "not_found",
  InventoryUnitOfMeasureMismatch: "conflict",
  InventoryWarehouseLegalEntityMismatch: "conflict",
  ItemAlreadyExists: "conflict",
  ProductNotFound: "not_found",
  StockNotStockable: "conflict",
  StockValuationUnavailable: "conflict",
  TenantTimeZoneUnknown: "service_unavailable",
  AccountingLegalEntityNotFound: "conflict",
  AccountingPeriodNotOpen: "conflict",
  AccountNotFound: "conflict",
  FinancialEngineActivated: "conflict",
  InvalidJournalLine: "conflict",
  LotExpired: "conflict",
  LotRetestDue: "conflict",
  LegalEntityNotFound: "not_found",
  LotNotOnHold: "conflict",
  LotOnHold: "conflict",
  StockConditionChangeConflict: "conflict",
  StockConditionReasonUnknown: "conflict",
  StockDayClosed: "conflict",
  StockDayInvalid: "conflict",
  StockIdentityCountDiffers: "conflict",
  StockIdentityWorkOpen: "conflict",
  JournalIdempotencyConflict: "conflict",
  MigrationSignedOff: "conflict",
  OpeningStockAlreadyLoaded: "conflict",
  OpeningStockConflict: "conflict",
  OpeningStockInTransitNotCarried: "conflict",
  OpeningStockLotTrackingUnsupported: "conflict",
  OpeningStockReservationsNotCarried: "conflict",
  PostingRuleNotFound: "conflict",
  UnbalancedJournal: "conflict",
  StockCorrectionIdempotencyConflict: "conflict",
  StockReservationIdempotencyConflict: "conflict",
  StockReservationInvalidState: "conflict",
  StockReservationLegalEntityMismatch: "conflict",
  StockReservationNotFound: "not_found",
  StockTransferDifferentLegalEntity: "conflict",
  StockTransferDuplicateItem: "conflict",
  StockTransferInvalidState: "conflict",
  StockTransferItemNotFound: "not_found",
  StockTransferNotFound: "not_found",
  StockTransferSameWarehouse: "conflict",
  StockTransferWarehouseNotFound: "not_found",
  StockUnavailable: "conflict",
  TrackedIdentityInvalid: "conflict",
  TrackedIdentityRequired: "conflict",
  TrackedIdentityUnavailable: "conflict",
  ItemTrackingLocked: "conflict",
  WarehouseAlreadyExists: "conflict",
  WarehouseBranchNotFound: "not_found",
  WarehouseLegalEntityNotFound: "not_found",
})

const coreApiEffect = InventoryHttpErrors.apiEffect

export const InventoryHttpHandlers = HttpApiBuilder.group(
  InventoryHttpApi,
  "Inventory",
  (handlers) =>
    Effect.gen(function* () {
      const inventory = yield* InventoryService
      const stockKeeping = yield* StockKeepingService
      const stockDays = yield* StockDayService
      const identities = yield* IdentityAssignmentService
      const conditions = yield* StockConditionService
      const auth = yield* AuthService

      const businessDate = (tenantId: string) =>
        auth
          .currentTenantDate(tenantId)
          .pipe(Effect.map((date) => omitUndefined({ businessDate: date })))

      const stockLists = yield* StockLists
      const stock = documentListOperations(stockLists.stock)
      const movements = documentListOperations(stockLists.movements)

      return handlers
        .handle("listStockItems", stock.list)
        .handle("describeStockItemFilters", stock.describe)
        .handle("countStockItems", stock.count)
        .handle("countStockItemValues", stock.countValues)
        .handle("listMovements", movements.list)
        .handle("describeMovementFilters", movements.describe)
        .handle("countMovements", movements.count)
        .handle("countMovementValues", movements.countValues)
        .handle(
          "registerProductItem",
          Effect.fn("Http.Inventory.registerProductItem")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              stockKeeping.registerProductItem({
                principal,
                tenantId: headers["x-tenant-id"],
                productId: payload.productId,
              }),
            )
          }),
        )
        .handle(
          "setItemTracking",
          Effect.fn("Http.Inventory.setItemTracking")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              stockKeeping.setItemTracking({
                principal,
                tenantId: headers["x-tenant-id"],
                itemId: params.id,
                tracking: payload.tracking,
              }),
            )
          }),
        )
        .handle(
          "listIdentityAssignments",
          Effect.fn("Http.Inventory.listIdentityAssignments")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              identities.list({ principal, tenantId: headers["x-tenant-id"], itemId: params.id }),
            )
          }),
        )
        .handle(
          "assignIdentity",
          Effect.fn("Http.Inventory.assignIdentity")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              identities.assign({
                principal,
                tenantId: headers["x-tenant-id"],
                itemId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "listStockConditionChanges",
          Effect.fn("Http.Inventory.listStockConditionChanges")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              conditions.list({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "changeStockCondition",
          Effect.fn("Http.Inventory.changeStockCondition")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              conditions.change({
                principal,
                tenantId: headers["x-tenant-id"],
                warehouseId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "correctLot",
          Effect.fn("Http.Inventory.correctLot")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              stockKeeping.correctLot({
                principal,
                tenantId: headers["x-tenant-id"],
                itemId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "renewLot",
          Effect.fn("Http.Inventory.renewLot")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              conditions.renewLot({
                principal,
                tenantId: headers["x-tenant-id"],
                itemId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "holdLot",
          Effect.fn("Http.Inventory.holdLot")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              conditions.holdLot({
                principal,
                tenantId: headers["x-tenant-id"],
                itemId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "releaseLot",
          Effect.fn("Http.Inventory.releaseLot")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              conditions.releaseLot({
                principal,
                tenantId: headers["x-tenant-id"],
                itemId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "listStockConditionReasons",
          Effect.fn("Http.Inventory.listStockConditionReasons")(function* ({ headers }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              conditions.listReasons({ principal, tenantId: headers["x-tenant-id"] }),
            )
          }),
        )
        .handle(
          "setStockConditionReason",
          Effect.fn("Http.Inventory.setStockConditionReason")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              conditions.setReason({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "countStock",
          Effect.fn("Http.Inventory.countStock")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              stockKeeping.countStock({
                principal,
                tenantId: headers["x-tenant-id"],
                warehouseId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "loadOpeningStock",
          Effect.fn("Http.Inventory.loadOpeningStock")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              stockKeeping.loadOpeningStock({
                principal,
                tenantId: headers["x-tenant-id"],
                warehouseId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "getStockDays",
          Effect.fn("Http.Inventory.getStockDays")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              stockDays.get({
                principal,
                tenantId: headers["x-tenant-id"],
                legalEntityId: params.id,
              }),
            )
          }),
        )
        .handle(
          "closeStockDay",
          Effect.fn("Http.Inventory.closeStockDay")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              stockDays.close({
                principal,
                tenantId: headers["x-tenant-id"],
                legalEntityId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "reopenStockDay",
          Effect.fn("Http.Inventory.reopenStockDay")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              stockDays.reopen({
                principal,
                tenantId: headers["x-tenant-id"],
                legalEntityId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "stockValuation",
          Effect.fn("Http.Inventory.stockValuation")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              stockKeeping.valuation({
                principal,
                tenantId: headers["x-tenant-id"],
                legalEntityId: params.id,
              }),
            )
          }),
        )
        .handle(
          "listLots",
          Effect.fn("Http.Inventory.listLots")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal
            const tenantId = headers["x-tenant-id"]

            return yield* coreApiEffect(
              businessDate(tenantId).pipe(
                Effect.flatMap((date) =>
                  stockKeeping.listLots({ principal, tenantId, ...query, ...date }),
                ),
              ),
            )
          }),
        )
        .handle(
          "lotsNearDate",
          Effect.fn("Http.Inventory.lotsNearDate")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal
            const tenantId = headers["x-tenant-id"]

            return yield* coreApiEffect(
              businessDate(tenantId).pipe(
                Effect.flatMap(({ businessDate: on = new Date().toISOString().slice(0, 10) }) =>
                  stockKeeping.lotsNearDate({ principal, tenantId, ...query, on }),
                ),
              ),
            )
          }),
        )
        .handle(
          "proposeLots",
          Effect.fn("Http.Inventory.proposeLots")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              stockKeeping.proposeLots({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "listWarehouses",
          Effect.fn("Http.Inventory.listWarehouses")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.listWarehouses({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "listItems",
          Effect.fn("Http.Inventory.listItems")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.listItems({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "listStockBalances",
          Effect.fn("Http.Inventory.listStockBalances")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.listStockBalances({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "listStockReservations",
          Effect.fn("Http.Inventory.listStockReservations")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.listStockReservations({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "listStockTransfers",
          Effect.fn("Http.Inventory.listStockTransfers")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.listStockTransfers({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "listStockMovements",
          Effect.fn("Http.Inventory.listStockMovements")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.listStockMovements({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "createWarehouse",
          Effect.fn("Http.Inventory.createWarehouse")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.createWarehouse({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "createItem",
          Effect.fn("Http.Inventory.createItem")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.createItem({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "adjustStock",
          Effect.fn("Http.Inventory.adjustStock")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.adjustStock({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "receiveStock",
          Effect.fn("Http.Inventory.receiveStock")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.receiveStock({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "reserveStock",
          Effect.fn("Http.Inventory.reserveStock")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal
            const tenantId = headers["x-tenant-id"]

            return yield* coreApiEffect(
              businessDate(tenantId).pipe(
                Effect.flatMap((date) =>
                  inventory.reserveStock({ principal, tenantId, ...payload, ...date }),
                ),
              ),
            )
          }),
        )
        .handle(
          "releaseReservation",
          Effect.fn("Http.Inventory.releaseReservation")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.releaseReservation({
                principal,
                tenantId: headers["x-tenant-id"],
                reservationId: params.id,
              }),
            )
          }),
        )
        .handle(
          "fulfillReservation",
          Effect.fn("Http.Inventory.fulfillReservation")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal
            const tenantId = headers["x-tenant-id"]

            return yield* coreApiEffect(
              businessDate(tenantId).pipe(
                Effect.flatMap((date) =>
                  inventory.fulfillReservation({
                    principal,
                    tenantId,
                    reservationId: params.id,
                    ...payload,
                    ...date,
                  }),
                ),
              ),
            )
          }),
        )
        .handle(
          "createTransfer",
          Effect.fn("Http.Inventory.createTransfer")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.createTransfer({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "confirmTransfer",
          Effect.fn("Http.Inventory.confirmTransfer")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.confirmTransfer({
                principal,
                tenantId: headers["x-tenant-id"],
                transferId: params.id,
              }),
            )
          }),
        )
        .handle(
          "completeTransfer",
          Effect.fn("Http.Inventory.completeTransfer")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              inventory.completeTransfer({
                principal,
                tenantId: headers["x-tenant-id"],
                transferId: params.id,
              }),
            )
          }),
        )
    }),
)
