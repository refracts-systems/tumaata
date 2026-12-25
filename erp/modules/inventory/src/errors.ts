import * as Schema from "effect/Schema"

import { StockReservationStatus, StockTransferStatus, UnitOfMeasure } from "./contract.ts"

const Uuid = Schema.String.check(Schema.isUUID())

const TrimmedNonEmptyString = Schema.String.check(
  Schema.makeFilter((value) => /\S/.test(value) && value === value.trim(), {
    expected: "a trimmed nonblank string",
  }),
)

export class InventoryReferenceNotFound extends Schema.TaggedError<InventoryReferenceNotFound>()(
  "InventoryReferenceNotFound",
  {
    tenantId: Uuid,
    warehouseId: Uuid,
    itemId: Uuid,
  },
) {}

export class WarehouseAlreadyExists extends Schema.TaggedError<WarehouseAlreadyExists>()(
  "WarehouseAlreadyExists",
  {
    tenantId: Uuid,
    name: Schema.String,
  },
) {}

export class WarehouseLegalEntityNotFound extends Schema.TaggedError<WarehouseLegalEntityNotFound>()(
  "WarehouseLegalEntityNotFound",
  {
    tenantId: Uuid,
    legalEntityId: Uuid,
  },
) {}

export class InventoryWarehouseLegalEntityMismatch extends Schema.TaggedError<InventoryWarehouseLegalEntityMismatch>()(
  "InventoryWarehouseLegalEntityMismatch",
  {
    tenantId: Uuid,
    warehouseId: Uuid,
    legalEntityId: Uuid,
  },
) {}

export class WarehouseBranchNotFound extends Schema.TaggedError<WarehouseBranchNotFound>()(
  "WarehouseBranchNotFound",
  {
    tenantId: Uuid,
    legalEntityId: Uuid,
    branchId: Uuid,
  },
) {}

export class ItemAlreadyExists extends Schema.TaggedError<ItemAlreadyExists>()(
  "ItemAlreadyExists",
  {
    tenantId: Uuid,
    sku: Schema.String,
  },
) {}

export class StockUnavailable extends Schema.TaggedError<StockUnavailable>()("StockUnavailable", {
  tenantId: Uuid,
  warehouseId: Uuid,
  itemId: Uuid,
  requested: Schema.String,
}) {}

export class InventoryUnitOfMeasureMismatch extends Schema.TaggedError<InventoryUnitOfMeasureMismatch>()(
  "InventoryUnitOfMeasureMismatch",
  {
    tenantId: Uuid,
    itemId: Uuid,
    expected: UnitOfMeasure,
    actual: UnitOfMeasure,
  },
) {}

export class StockCorrectionIdempotencyConflict extends Schema.TaggedError<StockCorrectionIdempotencyConflict>()(
  "StockCorrectionIdempotencyConflict",
  {
    tenantId: Uuid,
    idempotencyKey: TrimmedNonEmptyString,
  },
) {}

export class StockReservationIdempotencyConflict extends Schema.TaggedError<StockReservationIdempotencyConflict>()(
  "StockReservationIdempotencyConflict",
  {
    tenantId: Uuid,
    idempotencyKey: TrimmedNonEmptyString,
  },
) {}

export class StockReservationLegalEntityMismatch extends Schema.TaggedError<StockReservationLegalEntityMismatch>()(
  "StockReservationLegalEntityMismatch",
  {
    tenantId: Uuid,
    warehouseId: Uuid,
    legalEntityId: Uuid,
  },
) {}

export class StockReservationNotFound extends Schema.TaggedError<StockReservationNotFound>()(
  "StockReservationNotFound",
  {
    tenantId: Uuid,
    reservationId: Uuid,
  },
) {}

export class StockReservationInvalidState extends Schema.TaggedError<StockReservationInvalidState>()(
  "StockReservationInvalidState",
  {
    tenantId: Uuid,
    reservationId: Uuid,
    operation: Schema.Literals(["release", "fulfill"]),
    status: StockReservationStatus,
  },
) {}

export class StockTransferNotFound extends Schema.TaggedError<StockTransferNotFound>()(
  "StockTransferNotFound",
  {
    tenantId: Uuid,
    transferId: Uuid,
  },
) {}

export class StockTransferInvalidState extends Schema.TaggedError<StockTransferInvalidState>()(
  "StockTransferInvalidState",
  {
    tenantId: Uuid,
    transferId: Uuid,
    operation: Schema.Literals(["confirm", "complete"]),
    status: StockTransferStatus,
  },
) {}

export class StockTransferSameWarehouse extends Schema.TaggedError<StockTransferSameWarehouse>()(
  "StockTransferSameWarehouse",
  {
    tenantId: Uuid,
    warehouseId: Uuid,
  },
) {}

export class StockTransferDifferentLegalEntity extends Schema.TaggedError<StockTransferDifferentLegalEntity>()(
  "StockTransferDifferentLegalEntity",
  {
    tenantId: Uuid,
    sourceWarehouseId: Uuid,
    destinationWarehouseId: Uuid,
  },
) {}

export class StockTransferDuplicateItem extends Schema.TaggedError<StockTransferDuplicateItem>()(
  "StockTransferDuplicateItem",
  {
    tenantId: Uuid,
    itemId: Uuid,
  },
) {}

export class StockTransferWarehouseNotFound extends Schema.TaggedError<StockTransferWarehouseNotFound>()(
  "StockTransferWarehouseNotFound",
  { tenantId: Uuid, warehouseId: Uuid },
) {}

export class StockTransferItemNotFound extends Schema.TaggedError<StockTransferItemNotFound>()(
  "StockTransferItemNotFound",
  {
    tenantId: Uuid,
    itemId: Uuid,
  },
) {}

export class StockNotStockable extends Schema.TaggedError<StockNotStockable>()(
  "StockNotStockable",
  { tenantId: Uuid, productId: Uuid },
) {}

/** The item has less valued stock in the legal entity than the movement needs. */
export class StockValuationUnavailable extends Schema.TaggedError<StockValuationUnavailable>()(
  "StockValuationUnavailable",
  { tenantId: Uuid, legalEntityId: Uuid, itemId: Uuid, requested: Schema.String },
) {}

/**
 * The source flags the item as lot or expiry tracked. The target holds no batch identity, so the
 * stock stays under source authority until it can (ADR-0118).
 */
export class OpeningStockLotTrackingUnsupported extends Schema.TaggedError<OpeningStockLotTrackingUnsupported>()(
  "OpeningStockLotTrackingUnsupported",
  { tenantId: Uuid, itemId: Uuid, tracking: Schema.Literals(["lot", "expiry"]) },
) {}

/** The source holds reservations on the item. Open orders re-reserve it after the load. */
export class OpeningStockReservationsNotCarried extends Schema.TaggedError<OpeningStockReservationsNotCarried>()(
  "OpeningStockReservationsNotCarried",
  { tenantId: Uuid, itemId: Uuid, reserved: Schema.String },
) {}

/** The source has goods in transit for the item. They continue as a confirmed stock transfer. */
export class OpeningStockInTransitNotCarried extends Schema.TaggedError<OpeningStockInTransitNotCarried>()(
  "OpeningStockInTransitNotCarried",
  { tenantId: Uuid, itemId: Uuid, inTransit: Schema.String },
) {}

/** The warehouse already holds an opening position for the item; it is loaded once. */
export class OpeningStockAlreadyLoaded extends Schema.TaggedError<OpeningStockAlreadyLoaded>()(
  "OpeningStockAlreadyLoaded",
  { tenantId: Uuid, warehouseId: Uuid, itemId: Uuid },
) {}

/** The opening document was already loaded with different content. */
export class OpeningStockConflict extends Schema.TaggedError<OpeningStockConflict>()(
  "OpeningStockConflict",
  { tenantId: Uuid, openingId: Uuid },
) {}

/** A tracked item moved without the lot or serial it needs (ADR-0131). */
export class TrackedIdentityRequired extends Schema.TaggedError<TrackedIdentityRequired>()(
  "TrackedIdentityRequired",
  { tenantId: Uuid, itemId: Uuid, tracking: Schema.Literals(["lot", "serial"]) },
) {}

/** The identity given does not match the item or the quantity: wrong kind, count, or duplicates. */
export class TrackedIdentityInvalid extends Schema.TaggedError<TrackedIdentityInvalid>()(
  "TrackedIdentityInvalid",
  { tenantId: Uuid, itemId: Uuid, reason: Schema.String },
) {}

/** A lot does not hold enough in the warehouse, or a serial is not in stock there (or already is). */
export class TrackedIdentityUnavailable extends Schema.TaggedError<TrackedIdentityUnavailable>()(
  "TrackedIdentityUnavailable",
  { tenantId: Uuid, itemId: Uuid, identity: Schema.String },
) {}

/**
 * A lot whose expiry date is before the business date cannot be delivered or reserved (ADR-0140);
 * on its expiry date it still can.
 */
export class LotExpired extends Schema.TaggedError<LotExpired>()("LotExpired", {
  tenantId: Uuid,
  itemId: Uuid,
  lot: Schema.String,
  expiryDate: Schema.String,
  businessDate: Schema.String,
}) {}

/**
 * A lot whose retest date is before the business date leaves only after it was tested again (ADR-0226);
 * on that date it still can.
 */
export class LotRetestDue extends Schema.TaggedError<LotRetestDue>()("LotRetestDue", {
  tenantId: Uuid,
  itemId: Uuid,
  lot: Schema.String,
  retestOn: Schema.String,
  businessDate: Schema.String,
}) {}

/** An item with stock or a movement keeps its tracking mode. */
export class ItemTrackingLocked extends Schema.TaggedError<ItemTrackingLocked>()(
  "ItemTrackingLocked",
  { tenantId: Uuid, itemId: Uuid },
) {}

/**
 * The item has reservations, transfers in transit, or unusable stock; they are settled before its
 * stock is identified.
 */
export class StockIdentityWorkOpen extends Schema.TaggedError<StockIdentityWorkOpen>()(
  "StockIdentityWorkOpen",
  {
    tenantId: Uuid,
    itemId: Uuid,
    /** At most 100 of each. */
    reservationIds: Schema.Array(Uuid),
    transferIds: Schema.Array(Uuid),
    /** Warehouses that hold stock of the item in inspection or blocked (ADR-0197). */
    unusableWarehouseIds: Schema.Array(Uuid),
  },
) {}

/** The units named in a warehouse are not the units it holds; a stock count settles that first. */
export class StockIdentityCountDiffers extends Schema.TaggedError<StockIdentityCountDiffers>()(
  "StockIdentityCountDiffers",
  {
    tenantId: Uuid,
    itemId: Uuid,
    warehouseId: Uuid,
    onHand: Schema.String,
    named: Schema.String,
  },
) {}

/** The id names an earlier change of condition with other content. */
export class StockConditionChangeConflict extends Schema.TaggedError<StockConditionChangeConflict>()(
  "StockConditionChangeConflict",
  { tenantId: Uuid, changeId: Uuid },
) {}

/** The tenant has no active reason with this code. */
export class StockConditionReasonUnknown extends Schema.TaggedError<StockConditionReasonUnknown>()(
  "StockConditionReasonUnknown",
  { tenantId: Uuid, code: Schema.String },
) {}

/** The lot is held in every warehouse, so its units become available when the lot is released. */
export class LotOnHold extends Schema.TaggedError<LotOnHold>()("LotOnHold", {
  tenantId: Uuid,
  itemId: Uuid,
  lot: Schema.String,
}) {}

export class LotNotOnHold extends Schema.TaggedError<LotNotOnHold>()("LotNotOnHold", {
  tenantId: Uuid,
  itemId: Uuid,
  lot: Schema.String,
}) {}

/** The stock day is closed for the legal entity; it accepts movements again once reopened (ADR-0192). */
export class StockDayClosed extends Schema.TaggedError<StockDayClosed>()("StockDayClosed", {
  tenantId: Uuid,
}) {}

/** The day cannot be closed or reopened as things stand. */
export class StockDayInvalid extends Schema.TaggedError<StockDayInvalid>()("StockDayInvalid", {
  tenantId: Uuid,
  legalEntityId: Uuid,
  day: Schema.String,
  reason: Schema.String,
}) {}

/** Goods come back that the named document did not issue, or more of them than it did. */
export class ReturnedStockNotIssued extends Schema.TaggedError<ReturnedStockNotIssued>()(
  "ReturnedStockNotIssued",
  { tenantId: Uuid, itemId: Uuid, reason: Schema.String },
) {}
