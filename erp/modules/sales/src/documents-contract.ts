import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  DraftRevision,
  FinancialMajorAmount,
  Uuid,
  TrimmedText,
  PositiveQuantity,
  NonNegativeQuantity,
  LineDescription,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type {
  ApprovalLegalEntityMismatch,
  ApprovalRateMissing,
  ApprovalSubject,
} from "../../../../framework/modules/approvals/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import type { PartyNotFound, PartyRelationshipNotFound } from "../../party/mod.ts"
import type { ProductInactive } from "../../product/mod.ts"
import { OrderCurrency } from "./contract.ts"
import type { CreditStanding } from "./credit.ts"
import type { AdvanceRequestOperations } from "./advances-contract.ts"
import type { DraftOperations } from "./drafts-contract.ts"
import type { OrderDateOperations } from "./order-dates-contract.ts"
import type { CustomerObligationOperations } from "./customer-obligations-contract.ts"
import type { InvoicingOperations } from "./invoicing-contract.ts"
import type { ReturnOperations } from "./returns-contract.ts"
import type {
  AdvanceOutstanding,
  CreditRateMissing,
  CustomerAlreadyExists,
  CustomerLegalEntityRequired,
  CustomerNotFound,
  CustomerPartyRoleInvalid,
  DeliveryExceedsOrder,
  DeliveryIdInUse,
  DeliveryNotFound,
  DeliveryOrdersOfOneCustomer,
  OrderLineNotFound,
  PriceChanged,
  PriceDatePassed,
  PriceListAlreadyExists,
  PriceListNotFound,
  PricePeriodInvalid,
  PriceProductNotFound,
  ProductPriceNotFound,
  QuotationApprovalRequired,
  QuotationInvalidState,
  QuotationLapsed,
  QuotationNotFound,
  SalesPriceCurrencyConflict,
  SalesPriceCurrencyRequired,
  OrderNothingDelivered,
  SalesDocumentIdInUse,
  SalesDraftChanged,
  SalesOrderInvalidState,
  SalesOrderNotFound,
} from "./errors.ts"

import type { OrderApproval, RequestOrderApprovalInput } from "./order-approval.ts"

/** What a quotation states to its approval policy: its total and its highest line discount. */
export const QuotationApprovalSubject = {
  subjectType: "sales.quotation",
  measures: [{ name: "discount_percent", kind: "percent", choices: [] }],
} as const satisfies ApprovalSubject

const Text = TrimmedText(256)

const Email = Schema.String.check(
  Schema.makeFilter((value) => /^[^\s@]+@[^\s@]+$/.test(value), { expected: "an email address" }),
)

const Quantity = PositiveQuantity

/** Percent with up to two decimals between 0 and 100. */
export const DiscountPercent = Schema.String.check(
  Schema.makeFilter((value) => /^\d{1,3}(\.\d{1,2})?$/.test(value) && Number(value) <= 100, {
    expected: "a discount percent between 0 and 100 with at most two decimals",
  }),
)

const ScopedInput = { principal: Principal, tenantId: Uuid }

export const PartyCustomer = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  name: Text,
  email: Schema.String,
  partyId: Uuid,
  partyRelationshipId: Uuid,
  legalEntityId: Uuid,
  priceListId: Schema.NullOr(Uuid),
})

export type PartyCustomer = Schema.Schema.Type<typeof PartyCustomer>

export const PriceList = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  name: Text,
  currency: OrderCurrency,
})

export type PriceList = Schema.Schema.Type<typeof PriceList>

export const PriceListSummary = Schema.Struct({
  ...PriceList.fields,
  /** Products with a price in effect today. */
  priceCount: Schema.Int,
  customerCount: Schema.Int,
})

export type PriceListSummary = Schema.Schema.Type<typeof PriceListSummary>

/** A product's price today and its later changes; a null price means it has none. */
export const ProductPrice = Schema.Struct({
  productId: Uuid,
  unitPrice: Schema.NullOr(FinancialMajorAmount),
  /** Null when the price has applied since before prices had dates, or when there is none. */
  effectiveFrom: Schema.NullOr(CalendarDate),
  /** The last day of a temporary price. */
  effectiveTo: Schema.NullOr(CalendarDate),
  /** The price from each later day on which it changes, also when a temporary one ends. */
  scheduled: Schema.Array(
    Schema.Struct({
      effectiveFrom: CalendarDate,
      unitPrice: Schema.NullOr(FinancialMajorAmount),
    }),
  ),
})

export type ProductPrice = Schema.Schema.Type<typeof ProductPrice>

export const ProductPricePage = Schema.Struct({
  prices: Schema.Array(ProductPrice),
  /** Pass as `afterProductId` for the next page; null on the last one. */
  nextAfterProductId: Schema.NullOr(Uuid),
})

export type ProductPricePage = Schema.Schema.Type<typeof ProductPricePage>

export const PriceListItem = Schema.Struct({
  id: Uuid,
  priceListId: Uuid,
  productId: Uuid,
  effectiveFrom: CalendarDate,
  unitPrice: FinancialMajorAmount,
})

export const PricedLine = Schema.Struct({
  id: Uuid,
  productId: Uuid,
  quantity: Quantity,
  listPrice: FinancialMajorAmount,
  discountPercent: Schema.String,
  /** Net unit price after discount, before tax. */
  unitPrice: FinancialMajorAmount,
  taxCodeId: Schema.NullOr(Uuid),
  description: Schema.NullOr(Schema.String),
  lineTotal: FinancialMajorAmount,
})

export type PricedLine = Schema.Schema.Type<typeof PricedLine>

export const QuotationStatus = Schema.Literals(["draft", "sent", "accepted", "rejected", "expired"])

export const SalesQuotation = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  customerId: Uuid,
  legalEntityId: Uuid,
  status: QuotationStatus,
  /** The ADR-0095 number, allocated when the quotation is sent; null while it is a draft. */
  number: Schema.NullOr(Schema.String),
  validUntil: CalendarDate,
  currency: Schema.optionalKey(OrderCurrency),
  total: FinancialMajorAmount,
  lines: Schema.Array(PricedLine),
})

export type SalesQuotation = Schema.Schema.Type<typeof SalesQuotation>

export const FulfillmentLine = Schema.Struct({
  orderLineId: Uuid,
  productId: Uuid,
  quantity: Quantity,
  unitPrice: FinancialMajorAmount,
  taxCodeId: Schema.NullOr(Uuid),
  description: Schema.NullOr(Schema.String),
  delivered: NonNegativeQuantity,
  /** Ordered units that will not be delivered any more (SAL-REST-1). */
  closed: NonNegativeQuantity,
  /** Delivered units the customer gets again, which are owed beside the ordered quantity. */
  reopened: NonNegativeQuantity,
  /** What may be invoiced by the order's basis, whether or not it is yet (SAL-OBL-1). */
  chargeable: NonNegativeQuantity,
})

export const OrderFulfillment = Schema.Struct({
  orderId: Uuid,
  tenantId: Uuid,
  legalEntityId: Uuid,
  customerId: Uuid,
  partyId: Uuid,
  /** The customer's group now; an invoice reads it when it is issued. */
  customerGroupId: Schema.NullOr(Uuid),
  currency: Schema.optionalKey(OrderCurrency),
  receivableTerms: Schema.optionalKey(
    Schema.Struct({
      termId: Schema.NullOr(Uuid),
      name: Schema.NullOr(Text),
      netDays: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3650 })),
    }),
  ),
  status: Schema.Literals(["draft", "confirmed", "cancelled"]),
  lines: Schema.Array(FulfillmentLine),
})

export type OrderFulfillment = Schema.Schema.Type<typeof OrderFulfillment>

export const CloseOrderRestInput = Schema.Struct({
  ...ScopedInput,
  orderId: Uuid,
  /** Left out: every line of the order. */
  orderLineIds: Schema.optionalKey(Schema.Array(Uuid).check(Schema.isMinLength(1))),
  reason: TrimmedText(500),
})

export type CloseOrderRestCommand = Schema.Schema.Type<typeof CloseOrderRestInput>

export const Delivery = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  number: Schema.String,
  orderId: Uuid,
  legalEntityId: Uuid,
  warehouseId: Uuid,
  deliveryDate: CalendarDate,
  lines: Schema.Array(Schema.Struct({ orderLineId: Uuid, productId: Uuid, quantity: Quantity })),
})

export type Delivery = Schema.Schema.Type<typeof Delivery>

/** One delivery note with goods of several orders of one customer (SAL-DLV-3); each line names its order. */
export const OrdersDelivery = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  number: Schema.String,
  orderIds: Schema.Array(Uuid),
  legalEntityId: Uuid,
  warehouseId: Uuid,
  deliveryDate: CalendarDate,
  lines: Schema.Array(
    Schema.Struct({ orderId: Uuid, orderLineId: Uuid, productId: Uuid, quantity: Quantity }),
  ),
})

export type OrdersDelivery = Schema.Schema.Type<typeof OrdersDelivery>

export const CreatePartyCustomerInput = Schema.Struct({
  ...ScopedInput,
  partyRelationshipId: Uuid,
  email: Email,
})

export const CreatePriceListInput = Schema.Struct({
  ...ScopedInput,
  name: Text,
  currency: PriceList.fields.currency,
})

export const SetPriceInput = Schema.Struct({
  ...ScopedInput,
  priceListId: Uuid,
  productId: Uuid,
  unitPrice: FinancialMajorAmount,
  /** The tenant's current date, from the composition root; never a caller's choice. */
  today: CalendarDate,
  /** Defaults to `today`; an earlier date fails with `PriceDatePassed`. */
  effectiveFrom: Schema.optionalKey(CalendarDate),
  /** The price the caller saw for the start date, null for none; without it any price is replaced. */
  expectedPrice: Schema.optionalKey(Schema.NullOr(FinancialMajorAmount)),
})

export const ListPriceListsInput = Schema.Struct({ ...ScopedInput, today: CalendarDate })

export const PricePageLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }))

export const ListPricesInput = Schema.Struct({
  ...ScopedInput,
  priceListId: Uuid,
  today: CalendarDate,
  afterProductId: Schema.optionalKey(Uuid),
  limit: Schema.optionalKey(PricePageLimit),
})

/** One price of a bulk save. */
export const PriceChange = Schema.Struct({
  priceListId: Uuid,
  productId: Uuid,
  /** Null removes the price. */
  unitPrice: Schema.NullOr(FinancialMajorAmount),
  /** The price the caller saw for the start date; the save fails if it is another one now. */
  expectedPrice: Schema.NullOr(FinancialMajorAmount),
})

export const PriceChanges = Schema.Array(PriceChange)
  .check(Schema.isMinLength(1))
  .check(Schema.isMaxLength(1_000))
  .check(
    Schema.makeFilter(
      (prices) =>
        new Set(prices.map((price) => `${price.priceListId}/${price.productId}`.toLowerCase()))
          .size === prices.length,
      { expected: "at most one price per list and product" },
    ),
  )

export const SavePricesInput = Schema.Struct({
  ...ScopedInput,
  /** The tenant's current date, from the composition root; never a caller's choice. */
  today: CalendarDate,
  /** Defaults to `today`. */
  effectiveFrom: Schema.optionalKey(CalendarDate),
  /** The last day of a temporary price; the regular price applies again after it. */
  effectiveTo: Schema.optionalKey(CalendarDate),
  prices: PriceChanges,
})

export const ScheduledPriceProducts = Schema.Array(Uuid)
  .check(Schema.isMinLength(1))
  .check(Schema.isMaxLength(1_000))

export const CancelScheduledPricesInput = Schema.Struct({
  ...ScopedInput,
  priceListId: Uuid,
  productIds: ScheduledPriceProducts,
  today: CalendarDate,
})

export const AssignCustomerPriceListInput = Schema.Struct({
  ...ScopedInput,
  customerId: Uuid,
  /** Null takes the customer off its price list; quotations then need a list price per line. */
  priceListId: Schema.NullOr(Uuid),
})

/** A line without a list price takes the price of the day, also when a draft is changed. */
const QuotationDraftLines = Schema.Array(
  Schema.Struct({
    productId: Uuid,
    quantity: Quantity,
    /** Overrides the customer's price list. */
    listPrice: Schema.optionalKey(FinancialMajorAmount),
    discountPercent: Schema.optionalKey(DiscountPercent),
    /** Overrides the product's default sales tax code. */
    taxCodeId: Schema.optionalKey(Schema.NullOr(Uuid)),
    /** What this line is for, beyond the product: a stage of the work, a place, a period. */
    description: Schema.optionalKey(LineDescription),
  }),
)
  .check(Schema.isMinLength(1))
  .check(Schema.isMaxLength(200))

export const DraftQuotationInput = Schema.Struct({
  ...ScopedInput,
  /** Chosen by the caller, so that sending the same quotation again returns it (ADR-0293). */
  quotationId: Schema.optionalKey(Uuid),
  customerId: Uuid,
  /** The tenant's current date, from the composition root; list prices are read on this date. */
  today: CalendarDate,
  validUntil: CalendarDate,
  currency: Schema.optionalKey(OrderCurrency),
  lines: QuotationDraftLines,
})

/** A draft quotation with the revision to send back when it is changed. */
export const QuotationDraft = Schema.Struct({
  revision: DraftRevision,
  quotation: SalesQuotation,
})

export type QuotationDraft = Schema.Schema.Type<typeof QuotationDraft>

/** Every line as it will be. The customer and the currency stay. */
export const ChangeQuotationDraftInput = Schema.Struct({
  ...ScopedInput,
  quotationId: Uuid,
  /** The revision the caller read; refused when somebody changed the draft since. */
  revision: DraftRevision,
  /** The tenant's current date, from the composition root. */
  today: CalendarDate,
  validUntil: CalendarDate,
  lines: QuotationDraftLines,
})

export const CreditStandingInput = Schema.Struct({ ...ScopedInput, customerId: Uuid })

export const SetCreditLimitInput = Schema.Struct({
  ...ScopedInput,
  customerId: Uuid,
  /** Null removes the limit. */
  creditLimit: Schema.NullOr(FinancialMajorAmount),
})

export const QuotationCommandInput = Schema.Struct({ ...ScopedInput, quotationId: Uuid })

/** `today` is the tenant's current date; the transport reads it, the caller does not choose it. */
export const AcceptQuotationInput = Schema.Struct({
  ...QuotationCommandInput.fields,
  today: CalendarDate,
})

export const ExpireQuotationsInput = Schema.Struct({ ...ScopedInput, asOf: CalendarDate })
export const OrderQueryInput = Schema.Struct({ ...ScopedInput, orderId: Uuid })

export const DeliveryQueryInput = Schema.Struct({ ...ScopedInput, deliveryId: Uuid })

const DeliveredLines = Schema.Array(Schema.Struct({ orderLineId: Uuid, quantity: Quantity }))
  .check(Schema.isMinLength(1))
  .check(
    Schema.makeFilter(
      (lines) => new Set(lines.map((line) => line.orderLineId)).size === lines.length,
      { expected: "each order line appears once per delivery" },
    ),
  )

export const RecordDeliveryInput = Schema.Struct({
  ...ScopedInput,
  /** Client-chosen id that makes a retried delivery return the recorded one. */
  deliveryId: Schema.optionalKey(Uuid),
  orderId: Uuid,
  warehouseId: Uuid,
  deliveryDate: CalendarDate,
  lines: DeliveredLines,
})

export const RecordOrdersDeliveryInput = Schema.Struct({
  ...ScopedInput,
  /** Client-chosen id that makes a retried delivery return the recorded one. */
  deliveryId: Schema.optionalKey(Uuid),
  warehouseId: Uuid,
  deliveryDate: CalendarDate,
  orders: Schema.Array(Schema.Struct({ orderId: Uuid, lines: DeliveredLines })).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(50),
    Schema.makeFilter(
      (orders) => new Set(orders.map(({ orderId }) => orderId)).size === orders.length,
      { expected: "each order once" },
    ),
  ),
})

export const NumberLookupInput = Schema.Struct({ ...ScopedInput, number: TrimmedText(64) })

/** A document found by its number: where to open it, not proof that the caller may. */
export const NumberCandidate = Schema.Struct({
  type: Schema.Literals(["sales.quotation", "sales.order", "sales.delivery"]),
  id: Uuid,
  number: Schema.String,
  legalEntityId: Uuid,
})

export type NumberCandidate = Schema.Schema.Type<typeof NumberCandidate>

export const FindReferencesInput = Schema.Struct({
  ...ScopedInput,
  type: Schema.Literals([
    "sales.quotation",
    "sales.order",
    "sales.delivery",
    "sales.customer_return_receipt",
  ]),
  ids: Schema.Array(Uuid).check(Schema.isMaxLength(100)),
})

/** What a list shows of a document it links to; `state` is the owner's own status. */
export const DocumentFacts = Schema.Struct({
  id: Uuid,
  number: Schema.NullOr(Schema.String),
  state: Schema.String,
  legalEntityId: Schema.NullOr(Uuid),
  partyId: Schema.NullOr(Uuid),
  partyName: Schema.String,
  /** Null for a delivery, which has no amount. */
  amount: Schema.NullOr(Schema.String),
  currency: Schema.NullOr(Schema.String),
  /** The day it was sent, confirmed, or delivered; null before that. */
  date: Schema.NullOr(CalendarDate),
})

export type DocumentFacts = Schema.Schema.Type<typeof DocumentFacts>

export const PipelineFactsInput = Schema.Struct({ ...ScopedInput, legalEntityId: Uuid })

export const DeliverySummaryInput = Schema.Struct({ ...ScopedInput, deliveryId: Uuid })

/** A delivery with the customer it went to: what a serial lookup needs from Sales. */
export const DeliverySummary = Schema.Struct({
  deliveryId: Uuid,
  number: Schema.String,
  deliveryDate: CalendarDate,
  customerId: Uuid,
  customerName: Schema.String,
})

export type DeliverySummary = Schema.Schema.Type<typeof DeliverySummary>

export const UndeliveredInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  asOf: CalendarDate,
})

/**
 * Confirmed orders with something still to deliver on a date, and what that is worth at order
 * prices. An order cancelled since that date is not counted, because a cancellation has no date.
 */
export const UndeliveredOrders = Schema.Struct({
  legalEntityId: Uuid,
  asOf: CalendarDate,
  orders: Schema.Int,
  value: FinancialMajorAmount,
  /** What each of those orders still has to deliver, largest first. */
  byOrder: Schema.Array(Schema.Struct({ orderId: Uuid, value: FinancialMajorAmount })),
})

export type UndeliveredOrders = Schema.Schema.Type<typeof UndeliveredOrders>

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
 * What Sales knows of its documents' stages in one legal entity (Yard, E3). Whether a delivered
 * order is fully invoiced is Billing's fact, so the delivered quantities come out per order line
 * for the documents module to set against Billing's.
 */
export const SalesPipelineFacts = Schema.Struct({
  /** Quotations sent or accepted, with no order made from them; dated by sending. */
  quotations: StageFacts,
  /** Confirmed orders with nothing delivered; dated by confirmation. */
  orders: StageFacts,
  /** Confirmed orders with a delivery; dated by the first delivery. */
  delivered: Schema.Array(
    Schema.Struct({
      orderId: Uuid,
      firstDeliveryDate: CalendarDate,
      currency: Schema.NullOr(Schema.String),
      lines: Schema.Array(
        Schema.Struct({
          orderLineId: Uuid,
          delivered: NonNegativeQuantity,
          unitPrice: Schema.String,
        }),
      ),
    }),
  ),
})

/** Customers with exactly this address, and those that one of these parties is. */
export const FindCustomersInput = Schema.Struct({
  ...ScopedInput,
  email: Schema.String.check(Schema.isMaxLength(320)),
  partyIds: Schema.Array(Uuid).check(Schema.isMaxLength(100)),
})

export const FoundCustomer = Schema.Struct({
  id: Uuid,
  name: Schema.String,
  /** Null, as its legal entity, for a customer without a Party role. */
  partyId: Schema.NullOr(Uuid),
  legalEntityId: Schema.NullOr(Uuid),
})

export const SalesStageInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  stage: Schema.Literals(["quotation", "order"]),
  limit: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 101 }))),
})

export type SalesPipelineFacts = Schema.Schema.Type<typeof SalesPipelineFacts>

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type DeliveryFailure =
  | AdvanceOutstanding
  | SalesOrderNotFound
  | SalesOrderInvalidState
  | CustomerLegalEntityRequired
  | OrderLineNotFound
  | DeliveryExceedsOrder
  | DeliveryIdInUse
  | CommonFailure

/**
 * Order-to-Cash documents owned by Sales (ADR-0099, ADR-0101): customers as party roles, price
 * lists, quotations with lines and lifecycle, conversion to orders, and delivery evidence.
 */
export interface SalesDocumentService
  extends
    DraftOperations,
    ReturnOperations,
    AdvanceRequestOperations,
    OrderDateOperations,
    InvoicingOperations,
    CustomerObligationOperations {
  readonly createPartyCustomer: (
    input: Schema.Codec.Encoded<typeof CreatePartyCustomerInput>,
  ) => Effect.Effect<
    PartyCustomer,
    | CustomerAlreadyExists
    | CustomerPartyRoleInvalid
    | PartyNotFound
    | PartyRelationshipNotFound
    | CommonFailure
  >
  /** What the customer may owe, what they owe now, and what is left. */
  readonly getCreditStanding: (
    input: Schema.Codec.Encoded<typeof CreditStandingInput>,
  ) => Effect.Effect<CreditStanding, CreditRateMissing | CustomerNotFound | CommonFailure>
  /** Sets or removes the limit that gates confirming the customer's orders (ADR-0108). */
  readonly setCreditLimit: (
    input: Schema.Codec.Encoded<typeof SetCreditLimitInput>,
  ) => Effect.Effect<CreditStanding, CreditRateMissing | CustomerNotFound | CommonFailure>
  readonly createPriceList: (
    input: Schema.Codec.Encoded<typeof CreatePriceListInput>,
  ) => Effect.Effect<PriceList, PriceListAlreadyExists | CommonFailure>
  readonly setPrice: (
    input: Schema.Codec.Encoded<typeof SetPriceInput>,
  ) => Effect.Effect<
    Schema.Schema.Type<typeof PriceListItem>,
    PriceChanged | PriceDatePassed | PriceListNotFound | ProductPriceNotFound | CommonFailure
  >
  readonly listPriceLists: (
    input: Schema.Codec.Encoded<typeof ListPriceListsInput>,
  ) => Effect.Effect<ReadonlyArray<PriceListSummary>, CommonFailure>
  readonly listPrices: (
    input: Schema.Codec.Encoded<typeof ListPricesInput>,
  ) => Effect.Effect<ProductPricePage, PriceListNotFound | CommonFailure>
  /** Saves every price or none. */
  readonly savePrices: (
    input: Schema.Codec.Encoded<typeof SavePricesInput>,
  ) => Effect.Effect<
    { readonly saved: number },
    | PriceChanged
    | PriceDatePassed
    | PriceListNotFound
    | PricePeriodInvalid
    | PriceProductNotFound
    | CommonFailure
  >
  /** Removes the prices of these products that start after today. */
  readonly cancelScheduledPrices: (
    input: Schema.Codec.Encoded<typeof CancelScheduledPricesInput>,
  ) => Effect.Effect<{ readonly cancelled: number }, PriceListNotFound | CommonFailure>
  readonly assignCustomerPriceList: (
    input: Schema.Codec.Encoded<typeof AssignCustomerPriceListInput>,
  ) => Effect.Effect<PartyCustomer, CustomerNotFound | PriceListNotFound | CommonFailure>
  readonly draftQuotation: (
    input: Schema.Codec.Encoded<typeof DraftQuotationInput>,
  ) => Effect.Effect<
    SalesQuotation,
    | CustomerNotFound
    | CustomerLegalEntityRequired
    | ProductInactive
    | ProductPriceNotFound
    | SalesDocumentIdInUse
    | SalesPriceCurrencyConflict
    | SalesPriceCurrencyRequired
    | CommonFailure
  >
  readonly getQuotation: (
    input: Schema.Codec.Encoded<typeof QuotationCommandInput>,
  ) => Effect.Effect<SalesQuotation, QuotationNotFound | CommonFailure>
  /**
   * Refused until an approval stands for exactly its total and highest discount, when the policy asks
   * for one; the first refusal asks for that approval.
   */
  readonly sendQuotation: (
    input: Schema.Codec.Encoded<typeof QuotationCommandInput>,
  ) => Effect.Effect<
    SalesQuotation,
    | ApprovalLegalEntityMismatch
    | ApprovalRateMissing
    | QuotationApprovalRequired
    | SalesDraftChanged
    | QuotationNotFound
    | QuotationInvalidState
    | CommonFailure
  >
  /**
   * Asks for the approval that an order without a quotation needs before it is confirmed; the same
   * request again answers how it stands. `status` is null when its policy asks for none.
   */
  readonly requestOrderApproval: (
    input: Schema.Codec.Encoded<typeof RequestOrderApprovalInput>,
  ) => Effect.Effect<
    OrderApproval,
    | ApprovalLegalEntityMismatch
    | ApprovalRateMissing
    | SalesOrderInvalidState
    | SalesOrderNotFound
    | CommonFailure
  >
  readonly acceptQuotation: (
    input: Schema.Codec.Encoded<typeof AcceptQuotationInput>,
  ) => Effect.Effect<
    SalesQuotation,
    QuotationNotFound | QuotationInvalidState | QuotationLapsed | CommonFailure
  >
  readonly rejectQuotation: (
    input: Schema.Codec.Encoded<typeof QuotationCommandInput>,
  ) => Effect.Effect<SalesQuotation, QuotationNotFound | QuotationInvalidState | CommonFailure>
  /** Expires every sent quotation whose validity ended before `asOf`; returns the expired ids. */
  readonly expireQuotations: (
    input: Schema.Codec.Encoded<typeof ExpireQuotationsInput>,
  ) => Effect.Effect<ReadonlyArray<string>, CommonFailure>
  /** Creates the draft order for an accepted quotation, or returns the one already created. */
  readonly convertQuotation: (
    input: Schema.Codec.Encoded<typeof QuotationCommandInput>,
  ) => Effect.Effect<
    { readonly orderId: string },
    QuotationNotFound | QuotationInvalidState | CommonFailure
  >
  /**
   * Lets go of what was never delivered, for all lines or some. Before the first delivery an order is
   * cancelled instead. Repeatable: a line without a rest stays as it is.
   */
  readonly closeOrderRest: (
    input: Schema.Codec.Encoded<typeof CloseOrderRestInput>,
  ) => Effect.Effect<
    OrderFulfillment,
    | CustomerLegalEntityRequired
    | OrderLineNotFound
    | OrderNothingDelivered
    | SalesOrderInvalidState
    | SalesOrderNotFound
    | CommonFailure
  >
  readonly getFulfillment: (
    input: Schema.Codec.Encoded<typeof OrderQueryInput>,
  ) => Effect.Effect<
    OrderFulfillment,
    SalesOrderNotFound | CustomerLegalEntityRequired | CommonFailure
  >
  /** The quotations, orders, and deliveries with exactly this number, in any legal entity. */
  readonly findByNumber: (
    input: Schema.Codec.Encoded<typeof NumberLookupInput>,
  ) => Effect.Effect<ReadonlyArray<NumberCandidate>, CommonFailure>
  /** Up to 100 documents of one type by id; an id the tenant does not have is left out. */
  readonly findReferences: (
    input: Schema.Codec.Encoded<typeof FindReferencesInput>,
  ) => Effect.Effect<ReadonlyArray<DocumentFacts>, CommonFailure>
  /** At most 50 customers in the legal entities of the caller, by name (ADR-0317). */
  readonly findCustomers: (
    input: Schema.Codec.Encoded<typeof FindCustomersInput>,
  ) => Effect.Effect<ReadonlyArray<Schema.Schema.Type<typeof FoundCustomer>>, CommonFailure>
  /** The stages of the quotations, orders, and deliveries of one legal entity. */
  readonly getPipelineFacts: (
    input: Schema.Codec.Encoded<typeof PipelineFactsInput>,
  ) => Effect.Effect<SalesPipelineFacts, CommonFailure>
  /** The quotations or orders behind a stage's count, the oldest first. */
  readonly listStage: (
    input: Schema.Codec.Encoded<typeof SalesStageInput>,
  ) => Effect.Effect<ReadonlyArray<StagedDocument>, CommonFailure>
  /** Confirmed orders not yet fully delivered on a date, for one legal entity. */
  readonly getUndeliveredOrders: (
    input: Schema.Codec.Encoded<typeof UndeliveredInput>,
  ) => Effect.Effect<UndeliveredOrders, CommonFailure>
  /** One delivery with its customer, or null when there is none in the tenant. */
  readonly getDeliverySummary: (
    input: Schema.Codec.Encoded<typeof DeliverySummaryInput>,
  ) => Effect.Effect<DeliverySummary | null, CommonFailure>
  /** One delivery note with its lines, whichever orders they are of. */
  readonly getDelivery: (
    input: Schema.Codec.Encoded<typeof DeliveryQueryInput>,
  ) => Effect.Effect<OrdersDelivery, DeliveryNotFound | CommonFailure>
  /** The order's deliveries, oldest first, each with the lines of this order. */
  readonly listDeliveries: (
    input: Schema.Codec.Encoded<typeof OrderQueryInput>,
  ) => Effect.Effect<
    ReadonlyArray<Delivery>,
    SalesOrderNotFound | CustomerLegalEntityRequired | CommonFailure
  >
  readonly recordDelivery: (
    input: Schema.Codec.Encoded<typeof RecordDeliveryInput>,
  ) => Effect.Effect<Delivery, DeliveryFailure>
  /** Records goods of several orders of one customer as one delivery with one number. */
  readonly recordOrdersDelivery: (
    input: Schema.Codec.Encoded<typeof RecordOrdersDeliveryInput>,
  ) => Effect.Effect<OrdersDelivery, DeliveryOrdersOfOneCustomer | DeliveryFailure>
}

export const SalesDocumentService = Context.Service<SalesDocumentService>(
  "tumaata/SalesDocumentService",
)
