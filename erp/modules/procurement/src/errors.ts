import * as Schema from "effect/Schema"

const Uuid = Schema.String.check(Schema.isUUID())

const TrimmedNonEmptyString = Schema.String.check(
  Schema.makeFilter((value) => /\S/.test(value) && value === value.trim(), {
    expected: "a trimmed nonblank string",
  }),
)

const Quantity = Schema.String.check(
  Schema.makeFilter(
    (value) => /^[1-9]\d*$/.test(value) && BigInt(value) <= 9_223_372_036_854_775_807n,
    { expected: "a positive PostgreSQL bigint quantity" },
  ),
)

export class SupplierAccountAlreadyExists extends Schema.TaggedError<SupplierAccountAlreadyExists>()(
  "SupplierAccountAlreadyExists",
  {
    tenantId: Uuid,
    supplierRelationshipId: Uuid,
  },
) {}

export class SupplierRelationshipNotEligible extends Schema.TaggedError<SupplierRelationshipNotEligible>()(
  "SupplierRelationshipNotEligible",
  {
    tenantId: Uuid,
    supplierRelationshipId: Uuid,
  },
) {}

export class SupplierAccountNotFound extends Schema.TaggedError<SupplierAccountNotFound>()(
  "SupplierAccountNotFound",
  {
    tenantId: Uuid,
    supplierAccountId: Uuid,
  },
) {}

export class PurchaseOrderNotFound extends Schema.TaggedError<PurchaseOrderNotFound>()(
  "PurchaseOrderNotFound",
  {
    tenantId: Uuid,
    purchaseOrderId: Uuid,
  },
) {}

/** A draft records its currency before an approval is asked for it or it is confirmed (ADR-0188). */
export class PurchaseOrderCurrencyRequired extends Schema.TaggedError<PurchaseOrderCurrencyRequired>()(
  "PurchaseOrderCurrencyRequired",
  {
    tenantId: Uuid,
    purchaseOrderId: Uuid,
  },
) {}

/** The line would be priced from a supplier price that is not in the order's currency. */
export class SupplierPriceCurrencyMismatch extends Schema.TaggedError<SupplierPriceCurrencyMismatch>()(
  "SupplierPriceCurrencyMismatch",
  {
    tenantId: Uuid,
    supplierAccountId: Uuid,
    productId: Uuid,
    /** Null on a price saved before prices stated a currency. */
    priceCurrency: Schema.NullOr(Schema.String),
    currency: Schema.String,
  },
) {}

export class PurchaseOrderConfirmationIdempotencyConflict extends Schema.TaggedError<PurchaseOrderConfirmationIdempotencyConflict>()(
  "PurchaseOrderConfirmationIdempotencyConflict",
  {
    tenantId: Uuid,
    purchaseOrderId: Uuid,
    idempotencyKey: TrimmedNonEmptyString,
  },
) {}

export class PurchaseOrderInvalidState extends Schema.TaggedError<PurchaseOrderInvalidState>()(
  "PurchaseOrderInvalidState",
  {
    tenantId: Uuid,
    purchaseOrderId: Uuid,
    status: Schema.Literals(["draft", "confirmed", "cancelled"]),
  },
) {}

export class PurchaseOrderHasReceipts extends Schema.TaggedError<PurchaseOrderHasReceipts>()(
  "PurchaseOrderHasReceipts",
  {
    tenantId: Uuid,
    purchaseOrderId: Uuid,
  },
) {}

export class PurchaseReceiptIdempotencyConflict extends Schema.TaggedError<PurchaseReceiptIdempotencyConflict>()(
  "PurchaseReceiptIdempotencyConflict",
  {
    tenantId: Uuid,
    purchaseOrderId: Uuid,
    idempotencyKey: TrimmedNonEmptyString,
  },
) {}

export class PurchaseReceiptLineDuplicate extends Schema.TaggedError<PurchaseReceiptLineDuplicate>()(
  "PurchaseReceiptLineDuplicate",
  {
    tenantId: Uuid,
    purchaseOrderId: Uuid,
    purchaseOrderLineId: Uuid,
  },
) {}

export class PurchaseReceiptLineNotFound extends Schema.TaggedError<PurchaseReceiptLineNotFound>()(
  "PurchaseReceiptLineNotFound",
  {
    tenantId: Uuid,
    purchaseOrderId: Uuid,
    purchaseOrderLineId: Uuid,
  },
) {}

export class PurchaseReceiptQuantityExceeded extends Schema.TaggedError<PurchaseReceiptQuantityExceeded>()(
  "PurchaseReceiptQuantityExceeded",
  {
    tenantId: Uuid,
    purchaseOrderId: Uuid,
    purchaseOrderLineId: Uuid,
    ordered: Quantity,
    received: Schema.String,
    requested: Quantity,
  },
) {}

export class PurchaseReceiptInventoryReferenceNotFound extends Schema.TaggedError<PurchaseReceiptInventoryReferenceNotFound>()(
  "PurchaseReceiptInventoryReferenceNotFound",
  {
    tenantId: Uuid,
    warehouseId: Uuid,
    itemId: Uuid,
  },
) {}

export class PurchaseReceiptWarehouseLegalEntityMismatch extends Schema.TaggedError<PurchaseReceiptWarehouseLegalEntityMismatch>()(
  "PurchaseReceiptWarehouseLegalEntityMismatch",
  {
    tenantId: Uuid,
    warehouseId: Uuid,
    legalEntityId: Uuid,
  },
) {}

/** No explicit price and no supplier price for the product. */
export class SupplierPriceNotFound extends Schema.TaggedError<SupplierPriceNotFound>()(
  "SupplierPriceNotFound",
  { tenantId: Uuid, supplierAccountId: Uuid, productId: Uuid },
) {}

/** The purchase order total exceeds the approval threshold and is not approved. */
export class PurchaseOrderApprovalRequired extends Schema.TaggedError<PurchaseOrderApprovalRequired>()(
  "PurchaseOrderApprovalRequired",
  { tenantId: Uuid, purchaseOrderId: Uuid, status: Schema.String },
) {}

/** Returning more than was received, net of earlier returns. */
export class PurchaseReturnExceedsReceipt extends Schema.TaggedError<PurchaseReturnExceedsReceipt>()(
  "PurchaseReturnExceedsReceipt",
  { tenantId: Uuid, purchaseOrderLineId: Uuid, available: Schema.String },
) {}

/**
 * The chosen id already names a receipt or return of another order, warehouse, or date, or an order that says
 * something else.
 */
export class PurchaseDocumentIdInUse extends Schema.TaggedError<PurchaseDocumentIdInUse>()(
  "PurchaseDocumentIdInUse",
  {
    tenantId: Uuid,
    documentId: Uuid,
  },
) {}

/** The orders of one receipt belong to one supplier account, which is one supplier in one legal entity. */
export class ReceiptOrdersOfOneSupplier extends Schema.TaggedError<ReceiptOrdersOfOneSupplier>()(
  "ReceiptOrdersOfOneSupplier",
  {
    tenantId: Uuid,
    /** The first order of another supplier account. */
    purchaseOrderId: Uuid,
  },
) {}

/** A line already has another day, so the new one needs a reason. */
export class PurchaseDateReasonRequired extends Schema.TaggedError<PurchaseDateReasonRequired>()(
  "PurchaseDateReasonRequired",
  { tenantId: Uuid, purchaseOrderId: Uuid, purchaseOrderLineId: Uuid },
) {}

/** Somebody else changed the draft after it was read; `revision` is the one that stands. */
export class PurchaseDraftChanged extends Schema.TaggedError<PurchaseDraftChanged>()(
  "PurchaseDraftChanged",
  { tenantId: Uuid, purchaseOrderId: Uuid, revision: Schema.Int },
) {}

/** A day was recorded for a line that the change leaves out. */
export class PurchaseLineHasDates extends Schema.TaggedError<PurchaseLineHasDates>()(
  "PurchaseLineHasDates",
  { tenantId: Uuid, purchaseOrderId: Uuid },
) {}

/** The purchase order has no line with this id. */
export class PurchaseOrderLineNotFound extends Schema.TaggedError<PurchaseOrderLineNotFound>()(
  "PurchaseOrderLineNotFound",
  { tenantId: Uuid, purchaseOrderId: Uuid, purchaseOrderLineId: Uuid },
) {}

/** Nothing of the order was received: it is cancelled as a whole, not closed. */
export class PurchaseNothingReceived extends Schema.TaggedError<PurchaseNothingReceived>()(
  "PurchaseNothingReceived",
  { tenantId: Uuid, purchaseOrderId: Uuid },
) {}
