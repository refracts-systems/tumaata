import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  type ReplicaConsistencyFailure,
  FinancialMajorAmount,
  Uuid,
  PositiveQuantity,
  NonNegativeQuantity,
  TrimmedText,
  LineDescription,
} from "../../../../framework/foundation/mod.ts"
import type {
  ApprovalLegalEntityMismatch,
  ApprovalRequest,
} from "../../../../framework/modules/approvals/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { PrintedForm } from "../../../../framework/modules/document-templates/mod.ts"
import type { EventIdempotencyConflict } from "../../../../framework/modules/messaging/mod.ts"
import type {
  AccountingLegalEntityNotFound,
  DocumentCurrencyMismatch,
  PostEntryFailure,
} from "../../accounting/mod.ts"
import type {
  InventoryReferenceNotFound,
  LotExpired,
  LotRetestDue,
  StockDayClosed,
  StockUnavailable,
  StockValuationUnavailable,
  TrackedIdentityInvalid,
  TrackedIdentityRequired,
  TrackedIdentityUnavailable,
  ValuedStockMovement,
} from "../../inventory/mod.ts"
import { StockIdentity, UnusableCondition } from "../../inventory/mod.ts"
import type {
  PrintLayoutNotFound,
  PrintLayoutRefused,
} from "../../../../framework/modules/print-layouts/mod.ts"
import type { PartyRelationshipNotFound } from "../../party/mod.ts"
import type { ProductInactive, ProductNotFound } from "../../product/mod.ts"
import type { TaxCodeNotFound } from "../../tax/mod.ts"
import { PurchaseCurrency, PurchaseOrderStatus } from "./contract.ts"
import { DocumentParty, PurchaseOrderDocumentPayload } from "./document.ts"
import type { PurchaseDateOperations } from "./order-dates-contract.ts"
import type * as ProcurementErrors from "./errors.ts"

const Quantity = PositiveQuantity
const ScopedInput = { principal: Principal, tenantId: Uuid }

const uniqueLines = <T extends { readonly purchaseOrderLineId: string }>(lines: ReadonlyArray<T>) =>
  new Set(lines.map((line) => line.purchaseOrderLineId)).size === lines.length

const DocumentLine = {
  purchaseOrderLineId: Uuid,
  quantity: Quantity,
  /** The lot or serials of a tracked item (ADR-0131). */
  identity: Schema.optionalKey(StockIdentity),
}

const documentLines = <const F extends typeof DocumentLine>(fields: F) =>
  Schema.Array(Schema.Struct(fields))
    .check(Schema.isMinLength(1))
    .check(
      Schema.makeFilter(
        // SAFETY: every caller passes the fields of a document line, which name the order line.
        (lines) => uniqueLines(lines as ReadonlyArray<{ readonly purchaseOrderLineId: string }>),
        { expected: "each order line appears once per document" },
      ),
    )

const DocumentLines = documentLines(DocumentLine)

const ReturnLines = documentLines({
  ...DocumentLine,
  /** The condition the goods are in, when they may not be used: rejected goods go back (ADR-0197). */
  condition: Schema.optionalKey(UnusableCondition),
})

export const PurchaseApprovalSubject = "procurement.purchase_order"

export const NumberLookupInput = Schema.Struct({ ...ScopedInput, number: TrimmedText(64) })

/** A document found by its number: where to open it, not proof that the caller may. */
export const NumberCandidate = Schema.Struct({
  type: Schema.Literals([
    "procurement.purchase_order",
    "procurement.receipt",
    "procurement.return",
  ]),
  id: Uuid,
  number: Schema.String,
  legalEntityId: Uuid,
})

export type NumberCandidate = Schema.Schema.Type<typeof NumberCandidate>

export const FindReferencesInput = Schema.Struct({
  ...ScopedInput,
  type: Schema.Literals([
    "procurement.purchase_order",
    "procurement.receipt",
    "procurement.return",
  ]),
  ids: Schema.Array(Uuid).check(Schema.isMaxLength(100)),
})

/** What a list shows of a document it links to; `state` is the owner's own status. */
export const DocumentFacts = Schema.Struct({
  id: Uuid,
  number: Schema.NullOr(Schema.String),
  state: Schema.String,
  legalEntityId: Schema.NullOr(Uuid),
  /** The Party relationship with the supplier, which Party can name. */
  supplierRelationshipId: Uuid,
  /** Null for a receipt or a return, which has no amount. */
  amount: Schema.NullOr(Schema.String),
  /** The day it was confirmed, recorded as received, or returned; null before that. */
  date: Schema.NullOr(CalendarDate),
})

export type DocumentFacts = Schema.Schema.Type<typeof DocumentFacts>

export const PipelineFactsInput = Schema.Struct({ ...ScopedInput, legalEntityId: Uuid })

/** How many documents are at a stage, the date of the oldest, and what they are worth per currency. */
export const StageFacts = Schema.Struct({
  count: Schema.Int,
  oldestDate: Schema.NullOr(CalendarDate),
  /** Before tax. A null currency is the legal entity's own. */
  values: Schema.Array(
    Schema.Struct({ currency: Schema.NullOr(Schema.String), amount: Schema.String }),
  ),
})

/** One document at a stage; `value` is on the same basis as the stage's. */
export const StagedDocument = Schema.Struct({
  id: Uuid,
  date: Schema.NullOr(CalendarDate),
  value: Schema.String,
  currency: Schema.NullOr(Schema.String),
})

export type StagedDocument = Schema.Schema.Type<typeof StagedDocument>

/**
 * What Procurement knows of its purchase orders' stages in one legal entity (Yard, E3). Whether a
 * received order is fully billed is Billing's fact, so the received quantities (net of returns) come
 * out per order line for the documents module to set against Billing's.
 */
export const PurchasePipelineFacts = Schema.Struct({
  /** Confirmed orders with nothing received; dated by confirmation. */
  ordered: StageFacts,
  /** Confirmed orders with a receipt; dated by the first receipt. */
  received: Schema.Array(
    Schema.Struct({
      purchaseOrderId: Uuid,
      firstReceiptDate: CalendarDate,
      lines: Schema.Array(
        Schema.Struct({
          purchaseOrderLineId: Uuid,
          receivedNetOfReturns: Schema.String,
          unitPrice: Schema.String,
        }),
      ),
    }),
  ),
})

/** Purchase orders confirmed with nothing received. */
export const PurchaseStageInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  limit: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 101 }))),
})

export type PurchasePipelineFacts = Schema.Schema.Type<typeof PurchasePipelineFacts>

export const SupplierPrice = Schema.Struct({
  supplierAccountId: Uuid,
  productId: Uuid,
  unitPrice: FinancialMajorAmount,
  /** Null on a price saved before prices stated a currency; it is not used to price an order. */
  currency: Schema.NullOr(PurchaseCurrency),
})

export const ListSupplierPricesInput = Schema.Struct({ ...ScopedInput, supplierAccountId: Uuid })

export const PurchaseReturn = Schema.Struct({
  id: Uuid,
  purchaseOrderId: Uuid,
  number: Schema.String,
  returnDate: CalendarDate,
})

export const PricedPurchaseOrder = Schema.Struct({
  purchaseOrderId: Uuid,
  total: FinancialMajorAmount,
  /** The approval request when the total exceeds the purchase order approval threshold. */
  approval: Schema.NullOr(Schema.Unknown),
})

export type PricedPurchaseOrder = {
  readonly purchaseOrderId: string
  readonly total: string
  readonly approval: ApprovalRequest | null
}

/** A new draft, with the tax estimated at today's rates; the confirmation computes it again. */
export const DraftedPurchaseOrder = Schema.Struct({
  ...PricedPurchaseOrder.fields,
  taxTotal: FinancialMajorAmount,
  grandTotal: FinancialMajorAmount,
})

export type DraftedPurchaseOrder = PricedPurchaseOrder & {
  readonly taxTotal: string
  readonly grandTotal: string
}

/** A fact an order from before ADR-0188 may lack; its print names it instead of guessing it. */
export const UnrecordedOrderFact = Schema.Literals([
  "number",
  "currency",
  "issuer",
  "position",
  "unit",
  "tax",
  "product",
])

export type UnrecordedOrderFact = Schema.Schema.Type<typeof UnrecordedOrderFact>

/**
 * What a purchase order prints. `source` says what to mark on its face: a `draft`, or an
 * `unofficial` copy made from current data because the order kept no snapshot. Only `snapshot` is
 * official. A cancelled order prints what it said, marked by its `status`.
 */
const PurchaseOrderFacts = Schema.Struct({
  source: Schema.Literals(["snapshot", "draft", "unofficial"]),
  purchaseOrderId: Uuid,
  status: PurchaseOrderStatus,
  /** When the facts were taken: at confirmation, or now. */
  asOf: Schema.String,
  /** The facts that are null below because the order never recorded them. */
  notRecorded: Schema.Array(UnrecordedOrderFact),
  number: Schema.NullOr(Schema.String),
  supplierAccountId: Uuid,
  confirmedAt: Schema.NullOr(Schema.String),
  currency: Schema.NullOr(Schema.String),
  documentLanguage: PurchaseOrderDocumentPayload.fields.documentLanguage,
  issuer: Schema.NullOr(DocumentParty),
  supplier: DocumentParty,
  total: FinancialMajorAmount,
  /** An estimate; on a draft at the rates of today. */
  taxTotal: Schema.NullOr(FinancialMajorAmount),
  grandTotal: Schema.NullOr(FinancialMajorAmount),
  lines: Schema.Array(
    Schema.Struct({
      id: Uuid,
      position: Schema.NullOr(Schema.Int),
      productId: Uuid,
      productCode: Schema.NullOr(Schema.String),
      productName: Schema.NullOr(Schema.String),
      unitOfMeasure: Schema.NullOr(Schema.String),
      description: Schema.NullOr(Schema.String),
      quantity: Schema.String,
      unitPrice: FinancialMajorAmount,
      taxCodeId: Schema.NullOr(Uuid),
      netAmount: Schema.NullOr(FinancialMajorAmount),
      taxRate: Schema.NullOr(Schema.String),
      taxAmount: Schema.NullOr(FinancialMajorAmount),
    }),
  ),
})

export type PurchaseOrderFacts = Schema.Schema.Type<typeof PurchaseOrderFacts>

/** The facts, and the form its print layout names for them, or null for a layout without one. */
export const PrintedPurchaseOrder = Schema.Struct({
  ...PurchaseOrderFacts.fields,
  form: Schema.NullOr(PrintedForm),
})

export type PrintedPurchaseOrder = Schema.Schema.Type<typeof PrintedPurchaseOrder>

export const MatchingLine = Schema.Struct({
  purchaseOrderLineId: Uuid,
  productId: Uuid,
  ordered: Quantity,
  received: NonNegativeQuantity,
  /** Ordered units that nobody waits for any more (PRC-REST-1). */
  closed: NonNegativeQuantity,
  returned: NonNegativeQuantity,
  unitPrice: FinancialMajorAmount,
  taxCodeId: Schema.NullOr(Uuid),
  description: Schema.NullOr(Schema.String),
})

export const PurchaseMatching = Schema.Struct({
  purchaseOrderId: Uuid,
  supplierAccountId: Uuid,
  partyId: Uuid,
  legalEntityId: Uuid,
  status: Schema.Literals(["draft", "confirmed", "cancelled"]),
  currency: Schema.NullOr(PurchaseCurrency),
  /** With the tax estimated at confirmation; without tax on an order that has no estimate. */
  total: FinancialMajorAmount,
  lines: Schema.Array(MatchingLine),
})

export type PurchaseMatching = Schema.Schema.Type<typeof PurchaseMatching>

export const ClosePurchaseRestInput = Schema.Struct({
  ...ScopedInput,
  purchaseOrderId: Uuid,
  /** Left out: every line of the order. */
  purchaseOrderLineIds: Schema.optionalKey(Schema.Array(Uuid).check(Schema.isMinLength(1))),
  reason: TrimmedText(500),
})

export type ClosePurchaseRestCommand = Schema.Schema.Type<typeof ClosePurchaseRestInput>

export const PurchaseStockDocument = Schema.Struct({
  id: Uuid,
  purchaseOrderId: Uuid,
  number: Schema.String,
  stock: Schema.Unknown,
})

export type PurchaseStockDocument = {
  readonly id: string
  readonly purchaseOrderId: string
  readonly number: string
  /** Null when only services or supplies were received or sent back. */
  readonly stock: ValuedStockMovement | null
}

export const OrdersReceipt = Schema.Struct({
  id: Uuid,
  purchaseOrderIds: Schema.Array(Uuid),
  number: Schema.String,
  stock: Schema.Unknown,
})

export type OrdersReceipt = Omit<PurchaseStockDocument, "purchaseOrderId"> & {
  readonly purchaseOrderIds: ReadonlyArray<string>
}

export const SetSupplierPriceInput = Schema.Struct({
  ...ScopedInput,
  supplierAccountId: Uuid,
  productId: Uuid,
  unitPrice: FinancialMajorAmount,
  currency: PurchaseCurrency,
})

export const SetPurchaseOrderCurrencyInput = Schema.Struct({
  ...ScopedInput,
  purchaseOrderId: Uuid,
  currency: PurchaseCurrency,
})

export const DraftPurchaseOrderInput = Schema.Struct({
  ...ScopedInput,
  supplierAccountId: Uuid,

  currency: PurchaseCurrency,
  lines: Schema.Array(
    Schema.Struct({
      productId: Uuid,
      quantity: Quantity,
      /** Overrides the supplier price. */
      unitPrice: Schema.optionalKey(FinancialMajorAmount),
      /** Overrides the product's default purchase tax code. */
      taxCodeId: Schema.optionalKey(Schema.NullOr(Uuid)),
      /** What this line is for, beyond the product: a stage of the work, a place, a period. */
      description: Schema.optionalKey(LineDescription),
    }),
  )
    .check(Schema.isMinLength(1))
    .check(Schema.isMaxLength(200)),
})

export const ReleasePurchaseOrderInput = Schema.Struct({
  ...ScopedInput,
  purchaseOrderId: Uuid,
  idempotencyKey: Schema.String.check(Schema.isPattern(/\S/)),
})

export const PurchaseOrderQueryInput = Schema.Struct({ ...ScopedInput, purchaseOrderId: Uuid })

export const PrintPurchaseOrderInput = Schema.Struct({
  ...PurchaseOrderQueryInput.fields,
  /** A layout to choose when printing (ADR-0175); without it the order's own. */
  layoutId: Schema.optionalKey(Uuid),
})

export const ReceiveValuedInput = Schema.Struct({
  ...ScopedInput,
  /** Client-chosen id that makes a retried receipt return the recorded one. */
  receiptId: Schema.optionalKey(Uuid),
  purchaseOrderId: Uuid,
  warehouseId: Uuid,
  receiptDate: CalendarDate,
  lines: DocumentLines,
})

/** One truck that brings goods of several purchase orders of one supplier (PRC-VRCPT-2). */
export const ReceiveOrdersInput = Schema.Struct({
  ...ScopedInput,
  /** Client-chosen id that makes a retried receipt return the recorded one. */
  receiptId: Schema.optionalKey(Uuid),
  warehouseId: Uuid,
  receiptDate: CalendarDate,
  orders: Schema.Array(Schema.Struct({ purchaseOrderId: Uuid, lines: DocumentLines })).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(50),
    Schema.makeFilter(
      (orders) =>
        new Set(orders.map(({ purchaseOrderId }) => purchaseOrderId)).size === orders.length,
      { expected: "each purchase order once" },
    ),
  ),
})

export const ReturnToSupplierInput = Schema.Struct({
  ...ScopedInput,
  returnId: Schema.optionalKey(Uuid),
  purchaseOrderId: Uuid,
  warehouseId: Uuid,
  returnDate: CalendarDate,
  lines: ReturnLines,
})

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** An order's currency is its legal entity's base currency, checked with Accounting. */
type CurrencyFailure = AccountingLegalEntityNotFound | DocumentCurrencyMismatch

type StockFailure =
  | InventoryReferenceNotFound
  | StockDayClosed
  | StockUnavailable
  | StockValuationUnavailable
  | TrackedIdentityInvalid
  | TrackedIdentityRequired
  | TrackedIdentityUnavailable
  | PostEntryFailure
  | ProductNotFound

type ReceiptFailure =
  | ProcurementErrors.PurchaseOrderNotFound
  | ProcurementErrors.PurchaseOrderInvalidState
  | ProcurementErrors.PurchaseReceiptQuantityExceeded
  | ProcurementErrors.PurchaseDocumentIdInUse
  | PartyRelationshipNotFound
  | StockFailure
  | CommonFailure

/**
 * Procure-to-Pay documents owned by Procurement (ADR-0104): supplier prices, priced purchase orders
 * with threshold approval, valued receipts at the purchase price, returns, and matching data for
 * supplier bills.
 */
export interface PurchaseDocumentService extends PurchaseDateOperations {
  /**
   * Stops waiting for what was never received, for all lines or some. Before the first receipt an order
   * is cancelled instead. Repeatable: a line without a rest stays as it is.
   */
  readonly closePurchaseRest: (
    input: Schema.Codec.Encoded<typeof ClosePurchaseRestInput>,
  ) => Effect.Effect<
    PurchaseMatching,
    | ProcurementErrors.PurchaseNothingReceived
    | ProcurementErrors.PurchaseOrderInvalidState
    | ProcurementErrors.PurchaseOrderLineNotFound
    | ProcurementErrors.PurchaseOrderNotFound
    | PartyRelationshipNotFound
    | CommonFailure
  >
  readonly setSupplierPrice: (
    input: Schema.Codec.Encoded<typeof SetSupplierPriceInput>,
  ) => Effect.Effect<
    Schema.Schema.Type<typeof SupplierPrice>,
    ProcurementErrors.SupplierAccountNotFound | ProductNotFound | CommonFailure
  >
  readonly listSupplierPrices: (
    input: Schema.Codec.Encoded<typeof ListSupplierPricesInput>,
  ) => Effect.Effect<ReadonlyArray<Schema.Schema.Type<typeof SupplierPrice>>, CommonFailure>
  /** The purchase order's returns to the supplier, oldest first. */
  readonly listPurchaseReturns: (
    input: Schema.Codec.Encoded<typeof PurchaseOrderQueryInput>,
  ) => Effect.Effect<ReadonlyArray<Schema.Schema.Type<typeof PurchaseReturn>>, CommonFailure>
  readonly draftPurchaseOrder: (
    input: Schema.Codec.Encoded<typeof DraftPurchaseOrderInput>,
  ) => Effect.Effect<
    DraftedPurchaseOrder,
    | ApprovalLegalEntityMismatch
    | TaxCodeNotFound
    | ProcurementErrors.SupplierAccountNotFound
    | ProcurementErrors.SupplierPriceNotFound
    | ProcurementErrors.SupplierPriceCurrencyMismatch
    | CurrencyFailure
    | ProductInactive
    | ProductNotFound
    | PartyRelationshipNotFound
    | CommonFailure
  >
  /**
   * Asks for the approval a draft order needs, when it has no request that counts, as after the
   * requester withdrew it. The amount is the order's total now. `approval` is null when the policy
   * asks for none.
   */
  readonly requestPurchaseApproval: (
    input: Schema.Codec.Encoded<typeof PurchaseOrderQueryInput>,
  ) => Effect.Effect<
    PricedPurchaseOrder,
    | ApprovalLegalEntityMismatch
    | ProcurementErrors.PurchaseOrderNotFound
    | ProcurementErrors.PurchaseOrderInvalidState
    | ProcurementErrors.PurchaseOrderCurrencyRequired
    | CurrencyFailure
    | PartyRelationshipNotFound
    | CommonFailure
  >
  /** Records the currency of a draft made before orders stated one (ADR-0188). */
  readonly setPurchaseOrderCurrency: (
    input: Schema.Codec.Encoded<typeof SetPurchaseOrderCurrencyInput>,
  ) => Effect.Effect<
    PurchaseMatching,
    | ProcurementErrors.PurchaseOrderNotFound
    | ProcurementErrors.PurchaseOrderInvalidState
    | CurrencyFailure
    | PartyRelationshipNotFound
    | CommonFailure
  >
  /** Confirms a purchase order once any required approval is granted. */
  readonly releasePurchaseOrder: (
    input: Schema.Codec.Encoded<typeof ReleasePurchaseOrderInput>,
  ) => Effect.Effect<
    PurchaseMatching,
    | ApprovalLegalEntityMismatch
    | ProcurementErrors.PurchaseOrderApprovalRequired
    | ProcurementErrors.PurchaseOrderConfirmationIdempotencyConflict
    | ProcurementErrors.PurchaseOrderCurrencyRequired
    | CurrencyFailure
    | ProcurementErrors.PurchaseOrderNotFound
    | ProcurementErrors.PurchaseOrderInvalidState
    | PartyRelationshipNotFound
    | ProductNotFound
    | TaxCodeNotFound
    | EventIdempotencyConflict
    | CommonFailure
  >
  /** The purchase orders, receipts, and returns with exactly this number, in any legal entity. */
  readonly findByNumber: (
    input: Schema.Codec.Encoded<typeof NumberLookupInput>,
  ) => Effect.Effect<ReadonlyArray<NumberCandidate>, CommonFailure>
  /** Up to 100 documents of one type by id; an id the tenant does not have is left out. */
  readonly findReferences: (
    input: Schema.Codec.Encoded<typeof FindReferencesInput>,
  ) => Effect.Effect<ReadonlyArray<DocumentFacts>, CommonFailure>
  /** The stages of the purchase orders and receipts of one legal entity. */
  readonly getPipelineFacts: (
    input: Schema.Codec.Encoded<typeof PipelineFactsInput>,
  ) => Effect.Effect<PurchasePipelineFacts, CommonFailure>
  /** The purchase orders behind the count of `ordered`, the oldest first. */
  readonly listOrdered: (
    input: Schema.Codec.Encoded<typeof PurchaseStageInput>,
  ) => Effect.Effect<ReadonlyArray<StagedDocument>, CommonFailure>
  readonly getMatching: (
    input: Schema.Codec.Encoded<typeof PurchaseOrderQueryInput>,
  ) => Effect.Effect<
    PurchaseMatching,
    ProcurementErrors.PurchaseOrderNotFound | PartyRelationshipNotFound | CommonFailure
  >
  /**
   * What the order prints: a confirmed or cancelled one from its snapshot, a draft from current data.
   * An order confirmed before snapshots were kept gives an unofficial copy, and each is recorded with
   * who made it.
   */
  readonly printPurchaseOrder: (
    input: Schema.Codec.Encoded<typeof PrintPurchaseOrderInput>,
  ) => Effect.Effect<
    PrintedPurchaseOrder,
    | PrintLayoutNotFound
    | PrintLayoutRefused
    | ProcurementErrors.PurchaseOrderNotFound
    | TaxCodeNotFound
    | ReplicaConsistencyFailure
    | CommonFailure
  >
  readonly receiveValued: (
    input: Schema.Codec.Encoded<typeof ReceiveValuedInput>,
  ) => Effect.Effect<PurchaseStockDocument, ReceiptFailure>
  /** Receives lines of several orders of one supplier account as one receipt with one number. */
  readonly receiveOrders: (
    input: Schema.Codec.Encoded<typeof ReceiveOrdersInput>,
  ) => Effect.Effect<OrdersReceipt, ProcurementErrors.ReceiptOrdersOfOneSupplier | ReceiptFailure>
  readonly returnToSupplier: (
    input: Schema.Codec.Encoded<typeof ReturnToSupplierInput>,
  ) => Effect.Effect<
    PurchaseStockDocument,
    | ProcurementErrors.PurchaseOrderNotFound
    | ProcurementErrors.PurchaseReturnExceedsReceipt
    | ProcurementErrors.PurchaseDocumentIdInUse
    | PartyRelationshipNotFound
    | StockFailure
    // Inventory's issue can refuse a lot for its dates, but only for a delivery: a return names no date.
    | LotExpired
    | LotRetestDue
    | CommonFailure
  >
}

export const PurchaseDocumentService = Context.Service<PurchaseDocumentService>(
  "tumaata/PurchaseDocumentService",
)
