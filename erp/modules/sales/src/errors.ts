import * as Schema from "effect/Schema"

export class SalesPriceCurrencyRequired extends Schema.TaggedError<SalesPriceCurrencyRequired>()(
  "SalesPriceCurrencyRequired",
  {},
) {}

export class SalesPriceCurrencyConflict extends Schema.TaggedError<SalesPriceCurrencyConflict>()(
  "SalesPriceCurrencyConflict",
  { currency: Schema.String, expectedCurrency: Schema.String },
) {}

const Uuid = Schema.String.check(Schema.isUUID())

const LowercaseTrimmedNonEmptyString = Schema.String.check(
  Schema.makeFilter(
    (value) => /\S/.test(value) && value === value.trim() && value === value.toLowerCase(),
    { expected: "a trimmed lowercase nonblank string" },
  ),
)

const TrimmedNonEmptyString = Schema.String.check(
  Schema.makeFilter((value) => /\S/.test(value) && value === value.trim(), {
    expected: "a trimmed nonblank string",
  }),
)

export class CustomerAlreadyExists extends Schema.TaggedError<CustomerAlreadyExists>()(
  "CustomerAlreadyExists",
  {
    tenantId: Uuid,
    email: LowercaseTrimmedNonEmptyString,
  },
) {}

export class CustomerNotFound extends Schema.TaggedError<CustomerNotFound>()("CustomerNotFound", {
  tenantId: Uuid,
  customerId: Uuid,
}) {}

export class QuotationNotFound extends Schema.TaggedError<QuotationNotFound>()(
  "QuotationNotFound",
  {
    tenantId: Uuid,
    quotationId: Uuid,
  },
) {}

export class QuotationCustomerMismatch extends Schema.TaggedError<QuotationCustomerMismatch>()(
  "QuotationCustomerMismatch",
  {
    tenantId: Uuid,
    quotationId: Uuid,
    customerId: Uuid,
  },
) {}

export class SalesOrderNotFound extends Schema.TaggedError<SalesOrderNotFound>()(
  "SalesOrderNotFound",
  {
    tenantId: Uuid,
    orderId: Uuid,
  },
) {}

export class SalesOrderInvalidState extends Schema.TaggedError<SalesOrderInvalidState>()(
  "SalesOrderInvalidState",
  {
    tenantId: Uuid,
    orderId: Uuid,
    status: Schema.Literals(["draft", "confirmed", "cancelled"]),
  },
) {}

export class SalesOrderConfirmationIdempotencyConflict extends Schema.TaggedError<SalesOrderConfirmationIdempotencyConflict>()(
  "SalesOrderConfirmationIdempotencyConflict",
  { tenantId: Uuid, orderId: Uuid, idempotencyKey: TrimmedNonEmptyString },
) {}

/** The party relationship is missing, inactive, or not a customer relationship. */
export class CustomerPartyRoleInvalid extends Schema.TaggedError<CustomerPartyRoleInvalid>()(
  "CustomerPartyRoleInvalid",
  { tenantId: Uuid, partyRelationshipId: Uuid },
) {}

/** Documents that post or deliver need a customer bound to a party in a legal entity. */
export class CustomerLegalEntityRequired extends Schema.TaggedError<CustomerLegalEntityRequired>()(
  "CustomerLegalEntityRequired",
  { tenantId: Uuid, customerId: Uuid },
) {}

/** The caller confirms an order for a legal entity that is not the order's own. */
export class SalesOrderLegalEntityMismatch extends Schema.TaggedError<SalesOrderLegalEntityMismatch>()(
  "SalesOrderLegalEntityMismatch",
  { tenantId: Uuid, orderId: Uuid, legalEntityId: Uuid },
) {}

export class CustomerGroupNotFound extends Schema.TaggedError<CustomerGroupNotFound>()(
  "CustomerGroupNotFound",
  { tenantId: Uuid, customerGroupId: Uuid },
) {}

/** Another group has the name; upper and lower case are the same name. */
export class CustomerGroupAlreadyExists extends Schema.TaggedError<CustomerGroupAlreadyExists>()(
  "CustomerGroupAlreadyExists",
  { tenantId: Uuid, name: Schema.String },
) {}

export class PriceListNotFound extends Schema.TaggedError<PriceListNotFound>()(
  "PriceListNotFound",
  { tenantId: Uuid, priceListId: Uuid },
) {}

export class PriceListAlreadyExists extends Schema.TaggedError<PriceListAlreadyExists>()(
  "PriceListAlreadyExists",
  { tenantId: Uuid, name: Schema.String },
) {}

/** A price whose start date is before the tenant's current date cannot be set (ADR-0181). */
export class PriceDatePassed extends Schema.TaggedError<PriceDatePassed>()("PriceDatePassed", {
  tenantId: Uuid,
  effectiveFrom: Schema.String,
  today: Schema.String,
}) {}

/** A temporary price ends before it starts. */
export class PricePeriodInvalid extends Schema.TaggedError<PricePeriodInvalid>()(
  "PricePeriodInvalid",
  { tenantId: Uuid, effectiveFrom: Schema.String, effectiveTo: Schema.String },
) {}

/** Prices changed since the caller read them; nothing was saved. */
export class PriceChanged extends Schema.TaggedError<PriceChanged>()("PriceChanged", {
  tenantId: Uuid,
  prices: Schema.Array(Schema.Struct({ priceListId: Uuid, productId: Uuid })),
}) {}

/** A saved price names a product that does not exist in the tenant. */
export class PriceProductNotFound extends Schema.TaggedError<PriceProductNotFound>()(
  "PriceProductNotFound",
  { tenantId: Uuid },
) {}

/** No explicit price and no price in effect on the customer's price list. */
export class ProductPriceNotFound extends Schema.TaggedError<ProductPriceNotFound>()(
  "ProductPriceNotFound",
  { tenantId: Uuid, productId: Uuid },
) {}

/** The approval policy asks for an approval of this order; `missing` when nobody asked for one yet. */
export class SalesOrderApprovalRequired extends Schema.TaggedError<SalesOrderApprovalRequired>()(
  "SalesOrderApprovalRequired",
  { tenantId: Uuid, orderId: Uuid, status: Schema.String },
) {}

/** The quotation is past its last valid day, so it can no longer be accepted; draft a new one. */
/** The approval policy asks for an approval of this quotation; `status` is that of its request. */
export class QuotationApprovalRequired extends Schema.TaggedError<QuotationApprovalRequired>()(
  "QuotationApprovalRequired",
  { tenantId: Uuid, quotationId: Uuid, status: Schema.String },
) {}

export class QuotationLapsed extends Schema.TaggedError<QuotationLapsed>()("QuotationLapsed", {
  tenantId: Uuid,
  quotationId: Uuid,
  validUntil: Schema.String,
}) {}

export class QuotationInvalidState extends Schema.TaggedError<QuotationInvalidState>()(
  "QuotationInvalidState",
  {
    tenantId: Uuid,
    quotationId: Uuid,
    status: Schema.Literals(["draft", "sent", "accepted", "rejected", "expired"]),
  },
) {}

export class OrderLineNotFound extends Schema.TaggedError<OrderLineNotFound>()(
  "OrderLineNotFound",
  { tenantId: Uuid, orderId: Uuid, orderLineId: Uuid },
) {}

/** The delivery would bring a line's delivered quantity above its ordered quantity. */
export class DeliveryExceedsOrder extends Schema.TaggedError<DeliveryExceedsOrder>()(
  "DeliveryExceedsOrder",
  { tenantId: Uuid, orderLineId: Uuid, ordered: Schema.String, requested: Schema.String },
) {}

/** An order in another currency cannot count towards a credit limit without a rate (SAL-CREDIT-1). */
export class CreditRateMissing extends Schema.TaggedError<CreditRateMissing>()(
  "CreditRateMissing",
  {
    tenantId: Uuid,
    fromCurrency: Schema.String,
    /** Null when the legal entity has no base currency. */
    toCurrency: Schema.NullOr(Schema.String),
  },
) {}

/** Confirming the order would take the customer past their credit limit (ADR-0108). */
export class CreditLimitExceeded extends Schema.TaggedError<CreditLimitExceeded>()(
  "CreditLimitExceeded",
  {
    tenantId: Uuid,
    orderId: Uuid,
    customerId: Uuid,
    creditLimit: Schema.String,
    receivableBalance: Schema.String,
    orderTotal: Schema.String,
  },
) {}

/** The chosen id already names a delivery of another order, warehouse, or date. */
export class DeliveryIdInUse extends Schema.TaggedError<DeliveryIdInUse>()("DeliveryIdInUse", {
  tenantId: Uuid,
  deliveryId: Uuid,
}) {}

/** The chosen id already names a quotation or an order that says something else. */
export class SalesDocumentIdInUse extends Schema.TaggedError<SalesDocumentIdInUse>()(
  "SalesDocumentIdInUse",
  { tenantId: Uuid, documentId: Uuid },
) {}

/** Somebody else changed the draft after it was read; `revision` is the one that stands. */
export class SalesDraftChanged extends Schema.TaggedError<SalesDraftChanged>()(
  "SalesDraftChanged",
  {
    tenantId: Uuid,
    documentId: Uuid,
    revision: Schema.Int,
  },
) {}

/** The lines of an order from a converted quotation are the ones the customer accepted. */
export class OrderFollowsQuotation extends Schema.TaggedError<OrderFollowsQuotation>()(
  "OrderFollowsQuotation",
  { tenantId: Uuid, orderId: Uuid, quotationId: Uuid },
) {}

/** A day was recorded for a line that the change leaves out. */
export class OrderLineHasDates extends Schema.TaggedError<OrderLineHasDates>()(
  "OrderLineHasDates",
  {
    tenantId: Uuid,
    orderId: Uuid,
  },
) {}

/** The orders of one delivery are of one customer in one legal entity. */
export class DeliveryOrdersOfOneCustomer extends Schema.TaggedError<DeliveryOrdersOfOneCustomer>()(
  "DeliveryOrdersOfOneCustomer",
  {
    tenantId: Uuid,
    /** The first order of another customer or legal entity. */
    orderId: Uuid,
  },
) {}

/** A return is of one order; the lines that were asked for are of several. */
export class ReturnOfOneOrder extends Schema.TaggedError<ReturnOfOneOrder>()("ReturnOfOneOrder", {
  tenantId: Uuid,
  deliveryId: Uuid,
}) {}

export class DeliveryNotFound extends Schema.TaggedError<DeliveryNotFound>()("DeliveryNotFound", {
  tenantId: Uuid,
  deliveryId: Uuid,
}) {}

/** The delivery already has a proof that says something else; a return corrects what it missed. */
export class DeliveryProofConflict extends Schema.TaggedError<DeliveryProofConflict>()(
  "DeliveryProofConflict",
  { tenantId: Uuid, deliveryId: Uuid },
) {}

export class DeliveryProofInvalid extends Schema.TaggedError<DeliveryProofInvalid>()(
  "DeliveryProofInvalid",
  { tenantId: Uuid, deliveryId: Uuid, reason: Schema.String },
) {}

/** The order is invoiced on proof, or a difference is decided, before there is a proof. */
export class DeliveryNotProven extends Schema.TaggedError<DeliveryNotProven>()(
  "DeliveryNotProven",
  { tenantId: Uuid, deliveryId: Uuid },
) {}

export class ReturnNotFound extends Schema.TaggedError<ReturnNotFound>()("ReturnNotFound", {
  tenantId: Uuid,
  returnId: Uuid,
}) {}

/** The chosen id already names another return or another receipt of returned goods. */
export class ReturnIdInUse extends Schema.TaggedError<ReturnIdInUse>()("ReturnIdInUse", {
  tenantId: Uuid,
  id: Uuid,
}) {}

export class ReturnInvalidState extends Schema.TaggedError<ReturnInvalidState>()(
  "ReturnInvalidState",
  {
    tenantId: Uuid,
    returnId: Uuid,
    status: Schema.Literals(["requested", "accepted", "closed", "cancelled"]),
  },
) {}

/** More units than the customer can return, than the proof misses, or than are expected back. */
export class ReturnExceedsDelivery extends Schema.TaggedError<ReturnExceedsDelivery>()(
  "ReturnExceedsDelivery",
  { tenantId: Uuid, orderLineId: Uuid, available: Schema.String, requested: Schema.String },
) {}

/** A policy step covers the return and no approval stands for exactly its credit. */
export class ReturnApprovalRequired extends Schema.TaggedError<ReturnApprovalRequired>()(
  "ReturnApprovalRequired",
  { tenantId: Uuid, returnId: Uuid, status: Schema.String },
) {}

export class AdvanceRequestNotFound extends Schema.TaggedError<AdvanceRequestNotFound>()(
  "AdvanceRequestNotFound",
  { tenantId: Uuid, requestId: Uuid },
) {}

/** The chosen id already names another request for an advance. */
export class AdvanceRequestIdInUse extends Schema.TaggedError<AdvanceRequestIdInUse>()(
  "AdvanceRequestIdInUse",
  { tenantId: Uuid, requestId: Uuid },
) {}

/** The order waits for an advance before it is delivered. */
export class AdvanceOutstanding extends Schema.TaggedError<AdvanceOutstanding>()(
  "AdvanceOutstanding",
  { tenantId: Uuid, orderId: Uuid, requested: Schema.String, received: Schema.String },
) {}

/** A line already has another day, so the new one needs a reason. */
export class OrderDateReasonRequired extends Schema.TaggedError<OrderDateReasonRequired>()(
  "OrderDateReasonRequired",
  { tenantId: Uuid, orderId: Uuid, orderLineId: Uuid },
) {}

/** Nothing of the order was delivered: it is cancelled as a whole, not closed. */
export class OrderNothingDelivered extends Schema.TaggedError<OrderNothingDelivered>()(
  "OrderNothingDelivered",
  { tenantId: Uuid, orderId: Uuid },
) {}

/** Part of the order was delivered: its rest is closed, and what was delivered stays owed. */
export class SalesOrderHasDeliveries extends Schema.TaggedError<SalesOrderHasDeliveries>()(
  "SalesOrderHasDeliveries",
  { tenantId: Uuid, orderId: Uuid },
) {}
