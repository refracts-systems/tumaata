// HTTP adapter for this module (ADR-0094). Only the composition root imports this file.
import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  FinancialMajorAmount,
  PunctualityPeriod,
} from "../../../framework/foundation/mod.ts"
import { AuthService } from "../../../framework/modules/auth/mod.ts"
import {
  ApiErrors as errors,
  BaseApiErrorPolicy,
  BearerAuth,
  ForPeople,
  BoundedArray,
  CurrentPrincipal,
  Email,
  ShortString,
  TenantHeaders as tenantHeaders,
  Uuid,
  apiErrorMapping,
  moduleApi,
} from "../../../framework/modules/http/mod.ts"
import {
  documentListEndpoints,
  documentListOperations,
} from "../../../framework/modules/list-filters/mod.ts"
import {
  CustomFieldDefinition,
  ChangeOptionsPayload,
  CustomFieldFiltersParameter,
  CustomFieldKey,
  CustomFieldValues,
  DefineFieldPayload,
  ReferencedDocument,
  ReferenceLabels,
  CustomFieldsJsonSchema,
  CustomFieldUsage,
} from "../../../framework/modules/custom-fields/mod.ts"
import {
  AdvanceRequest,
  DeliveryPunctuality,
  DueDelivery,
  OrderDates,
  RecordOrderDateInput,
  RequestAdvanceInput,
  CreatePriceListInput,
  CreditStanding,
  ChangeOrderDraftInput,
  ChangeQuotationDraftInput,
  CreateOrderInput,
  OrderDraft,
  QuotationDraft,
  Customer,
  CustomerGroup,
  CustomerGroupMembership,
  CustomerGroupName,
  CustomerGroupService,
  CustomerGroupSummary,
  CustomerReturn,
  DeliveryProof,
  InvoicingTerms,
  OpenReturnWork,
  ReturnableDeliveriesInput,
  ReturnableDelivery,
  OrderApproval,
  OrderObligations,
  RecordDeliveryProofInput,
  RequestReturnInput,
  DraftQuotationInput,
  CloseOrderRestInput,
  OrderFulfillment,
  PartyCustomer,
  PriceChanges,
  PriceList,
  PriceListItem,
  PriceListSummary,
  PricePageLimit,
  ProductPricePage,
  Quotation,
  QuotationStatus,
  SalesDocumentService,
  SalesOrder,
  SalesOrderLine,
  SalesOrderStatus,
  SalesQuotation,
  SalesCustomerFields,
  SalesService,
  ScheduledPriceProducts,
  DeliveryPage,
  OrderPage,
  QuotationPage,
  SalesLists,
  CustomerPage,
  OrdersDelivery,
  ReturnPage,
} from "./mod.ts"

const CreatedCustomer = Customer.pipe(HttpApiSchema.status(201))
const CreatedPartyCustomer = PartyCustomer.pipe(HttpApiSchema.status(201))
const CreatedOrder = SalesOrder.pipe(HttpApiSchema.status(201))
const CreatedSalesQuotation = SalesQuotation.pipe(HttpApiSchema.status(201))

const {
  principal: _proofPrincipal,
  tenantId: _proofTenant,
  deliveryId: _provenDelivery,
  ...proofFields
} = RecordDeliveryProofInput.fields

const {
  principal: _returnPrincipal,
  tenantId: _returnTenant,
  deliveryId: _returnedDelivery,
  ...returnFields
} = RequestReturnInput.fields

const ProofPayload = Schema.Struct(proofFields)
const ReturnPayload = Schema.Struct(returnFields)

export const SalesHttpGroup = HttpApiGroup.make("Sales").add(
  ...documentListEndpoints(
    { one: "LegalEntityCustomer", many: "LegalEntityCustomers", page: CustomerPage },
    "/sales/customer-list",
  ),
  ...documentListEndpoints(
    { one: "CustomerReturn", many: "CustomerReturns", page: ReturnPage },
    "/sales/customer-return-list",
  ),
  ...documentListEndpoints(
    { one: "SalesOrder", many: "SalesOrders", page: OrderPage },
    "/sales/order-list",
  ),
  ...documentListEndpoints(
    { one: "SalesQuotation", many: "SalesQuotations", page: QuotationPage },
    "/sales/quotation-list",
  ),
  ...documentListEndpoints(
    { one: "Delivery", many: "Deliveries", page: DeliveryPage },
    "/sales/delivery-list",
  ),
  HttpApiEndpoint.get("listCustomers", "/sales/customers", {
    headers: tenantHeaders,
    query: {
      search: Schema.optionalKey(ShortString),
      /** Exact values of custom fields, as a JSON object by field key. */
      fields: Schema.optionalKey(CustomFieldFiltersParameter),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(Customer),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("getCustomer", "/sales/customers/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: Customer,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("createCustomer", "/sales/customers", {
    headers: tenantHeaders,
    payload: Schema.Struct({ name: ShortString, email: Email }),
    success: CreatedCustomer,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("createPartyCustomer", "/sales/party-customers", {
    headers: tenantHeaders,
    payload: Schema.Struct({ partyRelationshipId: Uuid, email: Email }),
    success: CreatedPartyCustomer,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("listQuotations", "/sales/quotations", {
    headers: tenantHeaders,
    query: {
      customerId: Schema.optionalKey(Uuid),
      status: Schema.optionalKey(QuotationStatus),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(Quotation),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("getQuotation", "/sales/quotations/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: Quotation,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("listOrders", "/sales/orders", {
    headers: tenantHeaders,
    query: {
      customerId: Schema.optionalKey(Uuid),
      status: Schema.optionalKey(SalesOrderStatus),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(SalesOrder),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("getOrder", "/sales/orders/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: SalesOrder,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("createOrder", "/sales/orders", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      orderId: CreateOrderInput.fields.orderId,
      customerId: Uuid,
      quotationId: Schema.optionalKey(Uuid),
      currency: CreateOrderInput.fields.currency,
      lines: BoundedArray(SalesOrderLine).check(Schema.isMinLength(1)),
    }),
    success: CreatedOrder,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("getOrderDraft", "/sales/orders/:id/draft", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: OrderDraft,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("changeOrderDraft", "/sales/orders/:id/draft", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      revision: ChangeOrderDraftInput.fields.revision,
      lines: ChangeOrderDraftInput.fields.lines,
    }),
    success: OrderDraft,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("confirmOrder", "/sales/orders/:id/confirm", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      commandId: ShortString,
      correlationId: ShortString,
      causationId: Schema.optionalKey(Schema.NullOr(ShortString)),
      idempotencyKey: ShortString,
    }),
    success: SalesOrder,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("cancelOrder", "/sales/orders/:id/cancel", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: SalesOrder,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("draftQuotation", "/sales/quotation-documents", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      quotationId: DraftQuotationInput.fields.quotationId,
      customerId: Uuid,
      validUntil: CalendarDate,
      currency: DraftQuotationInput.fields.currency,
      lines: DraftQuotationInput.fields.lines,
    }),
    success: CreatedSalesQuotation,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("getQuotationDraft", "/sales/quotation-documents/:id/draft", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: QuotationDraft,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.put("changeQuotationDraft", "/sales/quotation-documents/:id/draft", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      revision: ChangeQuotationDraftInput.fields.revision,
      validUntil: CalendarDate,
      lines: ChangeQuotationDraftInput.fields.lines,
    }),
    success: QuotationDraft,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getQuotationDocument", "/sales/quotation-documents/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: SalesQuotation,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("listSalesCustomFields", "/sales/custom-fields", {
    headers: tenantHeaders,
    success: Schema.Array(CustomFieldDefinition),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("describeCustomerFields", "/sales/custom-fields/schema", {
    headers: tenantHeaders,
    success: CustomFieldsJsonSchema,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("countCustomerFieldUsage", "/sales/custom-fields/usage", {
    headers: tenantHeaders,
    success: Schema.Array(CustomFieldUsage),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("defineSalesCustomField", "/sales/custom-fields", {
    headers: tenantHeaders,
    payload: DefineFieldPayload,
    success: CustomFieldDefinition.pipe(HttpApiSchema.status(201)),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("changeCustomerFieldOptions", "/sales/custom-fields/:key/options", {
    params: { key: CustomFieldKey },
    headers: tenantHeaders,
    payload: ChangeOptionsPayload,
    success: CustomFieldDefinition,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get(
    "getCustomerFieldReferences",
    "/sales/customers/:id/custom-fields/references",
    {
      params: { id: Uuid },
      headers: tenantHeaders,
      success: ReferenceLabels,
      error: errors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.get(
    "searchCustomerFieldCandidates",
    "/sales/customers/:id/custom-fields/:key/candidates",
    {
      params: { id: Uuid, key: CustomFieldKey },
      headers: tenantHeaders,
      query: { search: Schema.String.check(Schema.isMaxLength(200)) },
      success: Schema.Array(ReferencedDocument),
      error: errors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.get("getCustomerCustomFields", "/sales/customers/:id/custom-fields", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: CustomFieldValues,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("setCustomerCustomFields", "/sales/customers/:id/custom-fields", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ values: CustomFieldValues }),
    success: CustomFieldValues,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getCreditStanding", "/sales/customers/:id/credit", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: CreditStanding,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("setCreditLimit", "/sales/customers/:id/credit-limit", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ creditLimit: Schema.NullOr(FinancialMajorAmount) }),
    success: CreditStanding,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createPriceList", "/sales/price-lists", {
    headers: tenantHeaders,
    payload: Schema.Struct({ name: ShortString, currency: CreatePriceListInput.fields.currency }),
    success: PriceList.pipe(HttpApiSchema.status(201)),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setPrice", "/sales/price-lists/:id/prices/:productId", {
    params: { id: Uuid, productId: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      unitPrice: FinancialMajorAmount,
      effectiveFrom: Schema.optionalKey(CalendarDate),
    }),
    success: PriceListItem,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listPriceLists", "/sales/price-lists", {
    headers: tenantHeaders,
    success: Schema.Array(PriceListSummary),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("listPrices", "/sales/price-lists/:id/prices", {
    params: { id: Uuid },
    headers: tenantHeaders,
    query: {
      afterProductId: Schema.optionalKey(Uuid),
      limit: Schema.optionalKey(Schema.NumberFromString.pipe(Schema.decodeTo(PricePageLimit))),
    },
    success: ProductPricePage,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  // On `PriceChanged` nothing is saved; the caller reads the prices again to see which ones differ.
  HttpApiEndpoint.post("savePrices", "/sales/price-lists/prices", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      effectiveFrom: Schema.optionalKey(CalendarDate),
      effectiveTo: Schema.optionalKey(CalendarDate),
      prices: PriceChanges,
    }),
    success: Schema.Struct({ saved: Schema.Int }),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("cancelScheduledPrices", "/sales/price-lists/:id/prices/cancel-scheduled", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ productIds: ScheduledPriceProducts }),
    success: Schema.Struct({ cancelled: Schema.Int }),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listCustomerGroups", "/sales/customer-groups", {
    headers: tenantHeaders,
    success: Schema.Array(CustomerGroupSummary),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createCustomerGroup", "/sales/customer-groups", {
    headers: tenantHeaders,
    payload: Schema.Struct({ name: CustomerGroupName }),
    success: CustomerGroup.pipe(HttpApiSchema.status(201)),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("renameCustomerGroup", "/sales/customer-groups/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ name: CustomerGroupName }),
    success: CustomerGroup,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getGroupOfCustomer", "/sales/customers/:id/group", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: CustomerGroupMembership,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("assignCustomerGroup", "/sales/customers/:id/group", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ customerGroupId: Schema.NullOr(Uuid) }),
    success: CustomerGroupMembership,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("assignCustomerPriceList", "/sales/customers/:id/price-list", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ priceListId: Schema.NullOr(Uuid) }),
    success: PartyCustomer,
    error: errors,
  }).middleware(BearerAuth),
  // Takes no date: a caller-chosen one could expire quotations that are still valid.
  HttpApiEndpoint.post("expireQuotations", "/sales/quotation-documents/expire", {
    headers: tenantHeaders,
    success: Schema.Struct({ quotationIds: Schema.Array(Uuid) }),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("sendQuotation", "/sales/quotation-documents/:id/send", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: SalesQuotation,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("acceptQuotation", "/sales/quotation-documents/:id/accept", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: SalesQuotation,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("rejectQuotation", "/sales/quotation-documents/:id/reject", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: SalesQuotation,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("convertQuotation", "/sales/quotation-documents/:id/convert", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: Schema.Struct({ orderId: Uuid }),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("closeOrderRest", "/sales/orders/:id/close-rest", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      orderLineIds: CloseOrderRestInput.fields.orderLineIds,
      reason: CloseOrderRestInput.fields.reason,
    }),
    success: OrderFulfillment,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getOrderFulfillment", "/sales/orders/:id/fulfillment", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: OrderFulfillment,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.put("setInvoicingTerms", "/sales/customers/:id/invoicing-terms", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: InvoicingTerms,
    success: InvoicingTerms,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("recordDeliveryProof", "/sales/deliveries/:id/proof", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: ProofPayload,
    success: DeliveryProof.pipe(HttpApiSchema.status(201)),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("requestOrderApproval", "/sales/orders/:id/approval", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: OrderApproval,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("requestAdvance", "/sales/orders/:id/advance-requests", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      requestId: RequestAdvanceInput.fields.requestId,
      amount: RequestAdvanceInput.fields.amount,
      dueOn: RequestAdvanceInput.fields.dueOn,
      holdsDelivery: RequestAdvanceInput.fields.holdsDelivery,
    }),
    success: AdvanceRequest.pipe(HttpApiSchema.status(201)),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("cancelAdvanceRequest", "/sales/advance-requests/:id/cancel", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: AdvanceRequest,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("recordOrderDate", "/sales/orders/:id/dates", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      kind: RecordOrderDateInput.fields.kind,
      dueOn: RecordOrderDateInput.fields.dueOn,
      orderLineIds: RecordOrderDateInput.fields.orderLineIds,
      reason: RecordOrderDateInput.fields.reason,
    }),
    success: OrderDates,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("getOrderDates", "/sales/orders/:id/dates", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: OrderDates,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("listDueDeliveries", "/sales/due-deliveries", {
    headers: tenantHeaders,
    query: { legalEntityId: Uuid, until: RecordOrderDateInput.fields.dueOn },
    success: Schema.Array(DueDelivery),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("getDeliveryPunctuality", "/sales/punctuality", {
    headers: tenantHeaders,
    query: { legalEntityId: Uuid, ...PunctualityPeriod },
    success: DeliveryPunctuality,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getDelivery", "/sales/deliveries/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: OrdersDelivery,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("requestReturn", "/sales/deliveries/:id/returns", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: ReturnPayload,
    success: CustomerReturn.pipe(HttpApiSchema.status(201)),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getReturn", "/sales/returns/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: CustomerReturn,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("acceptReturn", "/sales/returns/:id/accept", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: CustomerReturn,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("cancelReturn", "/sales/returns/:id/cancel", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: CustomerReturn,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("closeReturn", "/sales/returns/:id/close", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: CustomerReturn,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getOrderObligations", "/sales/orders/:id/obligations", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: OrderObligations,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listOpenReturnWork", "/sales/open-return-work", {
    headers: tenantHeaders,
    query: { legalEntityId: Uuid },
    success: OpenReturnWork,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listReturnableDeliveries", "/sales/returnable-deliveries", {
    headers: tenantHeaders,
    query: {
      legalEntityId: Uuid,
      partyId: Uuid,
      number: ReturnableDeliveriesInput.fields.number,
    },
    success: Schema.Array(ReturnableDelivery),
    error: errors,
  }).middleware(BearerAuth),
)

const SalesHttpApi = moduleApi(SalesHttpGroup)

export const SalesHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  CustomerAlreadyExists: "conflict",
  CustomerLegalEntityRequired: "conflict",
  CustomerNotFound: "not_found",
  CustomerPartyRoleInvalid: "conflict",
  DeliveryExceedsOrder: "conflict",
  DeliveryIdInUse: "conflict",
  DeliveryNotFound: "not_found",
  DeliveryNotProven: "conflict",
  DeliveryProofConflict: "conflict",
  DeliveryProofInvalid: "conflict",
  ReturnApprovalRequired: "conflict",
  ReturnExceedsDelivery: "conflict",
  ReturnOfOneOrder: "conflict",
  ReturnIdInUse: "conflict",
  SalesDocumentIdInUse: "conflict",
  SalesDraftChanged: "conflict",
  OrderFollowsQuotation: "conflict",
  OrderLineHasDates: "conflict",
  ReturnInvalidState: "conflict",
  ReturnNotFound: "not_found",
  AdvanceOutstanding: "conflict",
  AdvanceRequestIdInUse: "conflict",
  AdvanceRequestNotFound: "not_found",
  OrderDateReasonRequired: "conflict",
  OrderNothingDelivered: "conflict",
  SalesOrderHasDeliveries: "conflict",
  OrderLineNotFound: "not_found",
  PartyNotFound: "not_found",
  PartyRelationshipNotFound: "not_found",
  PriceChanged: "conflict",
  PriceDatePassed: "conflict",
  CustomerGroupAlreadyExists: "conflict",
  CustomerGroupNotFound: "not_found",
  PriceListAlreadyExists: "conflict",
  PriceListNotFound: "not_found",
  PricePeriodInvalid: "conflict",
  PriceProductNotFound: "not_found",
  ProductPriceNotFound: "not_found",
  ProductInactive: "conflict",
  SalesPriceCurrencyConflict: "conflict",
  SalesPriceCurrencyRequired: "invalid_request",
  QuotationCustomerMismatch: "conflict",
  QuotationInvalidState: "conflict",
  ApprovalLegalEntityMismatch: "conflict",
  ApprovalRateMissing: "conflict",
  QuotationApprovalRequired: "conflict",
  SalesOrderApprovalRequired: "conflict",
  QuotationLapsed: "conflict",
  QuotationNotFound: "not_found",
  SalesOrderConfirmationIdempotencyConflict: "conflict",
  CreditLimitExceeded: "conflict",
  CreditRateMissing: "conflict",
  CustomFieldAlreadyDefined: "conflict",
  CustomFieldDocumentTypeNotReleased: "conflict",
  CustomFieldFilterTooBroad: "conflict",
  CustomFieldNotDefined: "conflict",
  CustomFieldReferenceNotReleased: "conflict",
  CustomFieldRequired: "conflict",
  CustomFieldValueInvalid: "conflict",
  SalesOrderInvalidState: "conflict",
  SalesOrderLegalEntityMismatch: "conflict",
  SalesOrderNotFound: "not_found",
  TenantTimeZoneUnknown: "service_unavailable",
})

const coreApiEffect = SalesHttpErrors.apiEffect

export const SalesHttpHandlers = HttpApiBuilder.group(SalesHttpApi, "Sales", (handlers) =>
  Effect.gen(function* () {
    const auth = yield* AuthService
    const sales = yield* SalesService
    const documents = yield* SalesDocumentService
    const groups = yield* CustomerGroupService
    const customerFields = yield* SalesCustomerFields

    // An unknown tenant has no date. Every service denies it before it uses this one.
    const currentDate = (tenantId: string) =>
      auth.currentTenantDate(tenantId).pipe(Effect.map((today) => today ?? "1970-01-01"))

    const lists = yield* SalesLists
    const orderList = documentListOperations(lists.orders)
    const quotationList = documentListOperations(lists.quotations)
    const deliveryList = documentListOperations(lists.deliveries)

    const customerList = documentListOperations(lists.customers)
    const returnList = documentListOperations(lists.returns)

    return handlers
      .handle("listLegalEntityCustomers", customerList.list)
      .handle("describeLegalEntityCustomerFilters", customerList.describe)
      .handle("countLegalEntityCustomers", customerList.count)
      .handle("countLegalEntityCustomerValues", customerList.countValues)
      .handle("listCustomerReturns", returnList.list)
      .handle("describeCustomerReturnFilters", returnList.describe)
      .handle("countCustomerReturns", returnList.count)
      .handle("countCustomerReturnValues", returnList.countValues)
      .handle("listSalesOrders", orderList.list)
      .handle("describeSalesOrderFilters", orderList.describe)
      .handle("countSalesOrders", orderList.count)
      .handle("countSalesOrderValues", orderList.countValues)
      .handle("listSalesQuotations", quotationList.list)
      .handle("describeSalesQuotationFilters", quotationList.describe)
      .handle("countSalesQuotations", quotationList.count)
      .handle("countSalesQuotationValues", quotationList.countValues)
      .handle("listDeliveries", deliveryList.list)
      .handle("describeDeliveryFilters", deliveryList.describe)
      .handle("countDeliveries", deliveryList.count)
      .handle("countDeliveryValues", deliveryList.countValues)
      .handle(
        "listCustomers",
        Effect.fn("Http.Sales.listCustomers")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              const { fields: filters, ...listed } = query
              const scope = { principal, tenantId: headers["x-tenant-id"] }

              const ids =
                filters === undefined
                  ? undefined
                  : yield* customerFields.filterDocuments({ ...scope, filters })

              return yield* sales.listCustomers({
                ...scope,
                ...listed,
                ...(ids === undefined ? undefined : { ids }),
              })
            }),
          )
        }),
      )
      .handle(
        "getCustomer",
        Effect.fn("Http.Sales.getCustomer")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            sales.getCustomer({
              principal,
              tenantId: headers["x-tenant-id"],
              customerId: params.id,
            }),
          )
        }),
      )
      .handle(
        "createCustomer",
        Effect.fn("Http.Sales.createCustomer")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            sales.createCustomer({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "createPartyCustomer",
        Effect.fn("Http.Sales.createPartyCustomer")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.createPartyCustomer({
              principal,
              tenantId: headers["x-tenant-id"],
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listQuotations",
        Effect.fn("Http.Sales.listQuotations")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            sales.listQuotations({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "getQuotation",
        Effect.fn("Http.Sales.getQuotation")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            sales.getQuotation({
              principal,
              tenantId: headers["x-tenant-id"],
              quotationId: params.id,
            }),
          )
        }),
      )
      .handle(
        "listOrders",
        Effect.fn("Http.Sales.listOrders")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            sales.listOrders({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "getOrder",
        Effect.fn("Http.Sales.getOrder")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            sales.getOrder({
              principal,
              tenantId: headers["x-tenant-id"],
              orderId: params.id,
            }),
          )
        }),
      )
      .handle(
        "createOrder",
        Effect.fn("Http.Sales.createOrder")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            sales.createOrder({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "getOrderDraft",
        Effect.fn("Http.Sales.getOrderDraft")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]

          return yield* coreApiEffect(
            documents.getOrderDraft({ principal, tenantId, orderId: params.id }),
          )
        }),
      )
      .handle(
        "changeOrderDraft",
        Effect.fn("Http.Sales.changeOrderDraft")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]

          return yield* coreApiEffect(
            documents.changeOrderDraft({ principal, tenantId, orderId: params.id, ...payload }),
          )
        }),
      )
      .handle(
        "getQuotationDraft",
        Effect.fn("Http.Sales.getQuotationDraft")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]

          return yield* coreApiEffect(
            documents.getQuotationDraft({ principal, tenantId, quotationId: params.id }),
          )
        }),
      )
      .handle(
        "changeQuotationDraft",
        Effect.fn("Http.Sales.changeQuotationDraft")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]
          const today = yield* coreApiEffect(currentDate(tenantId))

          return yield* coreApiEffect(
            documents.changeQuotationDraft({
              principal,
              tenantId,
              quotationId: params.id,
              today,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "confirmOrder",
        Effect.fn("Http.Sales.confirmOrder")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            sales.confirmOrder({
              principal,
              tenantId: headers["x-tenant-id"],
              orderId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "cancelOrder",
        Effect.fn("Http.Sales.cancelOrder")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            sales.cancelConfirmedOrder({
              principal,
              tenantId: headers["x-tenant-id"],
              orderId: params.id,
            }),
          )
        }),
      )
      .handle(
        "draftQuotation",
        Effect.fn("Http.Sales.draftQuotation")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]
          const today = yield* coreApiEffect(currentDate(tenantId))

          return yield* coreApiEffect(
            documents.draftQuotation({ principal, tenantId, today, ...payload }),
          )
        }),
      )
      .handle(
        "getQuotationDocument",
        Effect.fn("Http.Sales.getQuotationDocument")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.getQuotation({
              principal,
              tenantId: headers["x-tenant-id"],
              quotationId: params.id,
            }),
          )
        }),
      )
      .handle(
        "listSalesCustomFields",
        Effect.fn("Http.Sales.listSalesCustomFields")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            customerFields.listFields({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "describeCustomerFields",
        Effect.fn("Http.Sales.describeCustomerFields")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            customerFields.describeFields({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "countCustomerFieldUsage",
        Effect.fn("Http.Sales.countCustomerFieldUsage")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            customerFields.countUsage({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "defineSalesCustomField",
        Effect.fn("Http.Sales.defineSalesCustomField")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            customerFields.defineField({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "changeCustomerFieldOptions",
        Effect.fn("Http.Sales.changeCustomerFieldOptions")(function* ({
          headers,
          params,
          payload,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            customerFields.changeOptions({
              principal,
              tenantId: headers["x-tenant-id"],
              key: params.key,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "getCustomerFieldReferences",
        Effect.fn("Http.Sales.getCustomerFieldReferences")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            customerFields.getReferences({
              principal,
              tenantId: headers["x-tenant-id"],
              documentId: params.id,
            }),
          )
        }),
      )
      .handle(
        "searchCustomerFieldCandidates",
        Effect.fn("Http.Sales.searchCustomerFieldCandidates")(function* ({
          headers,
          params,
          query,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            customerFields.searchCandidates({
              principal,
              tenantId: headers["x-tenant-id"],
              documentId: params.id,
              key: params.key,
              ...query,
            }),
          )
        }),
      )
      .handle(
        "getCustomerCustomFields",
        Effect.fn("Http.Sales.getCustomerCustomFields")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            customerFields.getValues({
              principal,
              tenantId: headers["x-tenant-id"],
              documentId: params.id,
            }),
          )
        }),
      )
      .handle(
        "setCustomerCustomFields",
        Effect.fn("Http.Sales.setCustomerCustomFields")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            customerFields.setValues({
              principal,
              tenantId: headers["x-tenant-id"],
              documentId: params.id,
              values: payload.values,
            }),
          )
        }),
      )
      .handle(
        "getCreditStanding",
        Effect.fn("Http.Sales.getCreditStanding")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.getCreditStanding({
              principal,
              tenantId: headers["x-tenant-id"],
              customerId: params.id,
            }),
          )
        }),
      )
      .handle(
        "setCreditLimit",
        Effect.fn("Http.Sales.setCreditLimit")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.setCreditLimit({
              principal,
              tenantId: headers["x-tenant-id"],
              customerId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "createPriceList",
        Effect.fn("Http.Sales.createPriceList")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.createPriceList({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "setPrice",
        Effect.fn("Http.Sales.setPrice")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]
          const today = yield* coreApiEffect(currentDate(tenantId))

          return yield* coreApiEffect(
            documents.setPrice({
              principal,
              tenantId,
              priceListId: params.id,
              productId: params.productId,
              today,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listPriceLists",
        Effect.fn("Http.Sales.listPriceLists")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]
          const today = yield* coreApiEffect(currentDate(tenantId))

          return yield* coreApiEffect(documents.listPriceLists({ principal, tenantId, today }))
        }),
      )
      .handle(
        "listPrices",
        Effect.fn("Http.Sales.listPrices")(function* ({ headers, params, query }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]
          const today = yield* coreApiEffect(currentDate(tenantId))

          return yield* coreApiEffect(
            documents.listPrices({ principal, tenantId, priceListId: params.id, today, ...query }),
          )
        }),
      )
      .handle(
        "savePrices",
        Effect.fn("Http.Sales.savePrices")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]
          const today = yield* coreApiEffect(currentDate(tenantId))

          return yield* coreApiEffect(
            documents.savePrices({ principal, tenantId, today, ...payload }),
          )
        }),
      )
      .handle(
        "cancelScheduledPrices",
        Effect.fn("Http.Sales.cancelScheduledPrices")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]
          const today = yield* coreApiEffect(currentDate(tenantId))

          return yield* coreApiEffect(
            documents.cancelScheduledPrices({
              principal,
              tenantId,
              priceListId: params.id,
              today,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listCustomerGroups",
        Effect.fn("Http.Sales.listCustomerGroups")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            groups.listGroups({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "createCustomerGroup",
        Effect.fn("Http.Sales.createCustomerGroup")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            groups.createGroup({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "renameCustomerGroup",
        Effect.fn("Http.Sales.renameCustomerGroup")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            groups.renameGroup({
              principal,
              tenantId: headers["x-tenant-id"],
              customerGroupId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "getGroupOfCustomer",
        Effect.fn("Http.Sales.getGroupOfCustomer")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            groups.getGroupOfCustomer({
              principal,
              tenantId: headers["x-tenant-id"],
              customerId: params.id,
            }),
          )
        }),
      )
      .handle(
        "assignCustomerGroup",
        Effect.fn("Http.Sales.assignCustomerGroup")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            groups.assignGroup({
              principal,
              tenantId: headers["x-tenant-id"],
              customerId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "assignCustomerPriceList",
        Effect.fn("Http.Sales.assignCustomerPriceList")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.assignCustomerPriceList({
              principal,
              tenantId: headers["x-tenant-id"],
              customerId: params.id,
              priceListId: payload.priceListId,
            }),
          )
        }),
      )
      .handle(
        "expireQuotations",
        Effect.fn("Http.Sales.expireQuotations")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]
          const asOf = yield* coreApiEffect(currentDate(tenantId))

          const quotationIds = yield* coreApiEffect(
            documents.expireQuotations({ principal, tenantId, asOf }),
          )

          return { quotationIds }
        }),
      )
      .handle(
        "sendQuotation",
        Effect.fn("Http.Sales.sendQuotation")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.sendQuotation({
              principal,
              tenantId: headers["x-tenant-id"],
              quotationId: params.id,
            }),
          )
        }),
      )
      .handle(
        "setInvoicingTerms",
        Effect.fn("Http.Sales.setInvoicingTerms")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.setInvoicingTerms({
              principal,
              tenantId: headers["x-tenant-id"],
              customerId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "requestOrderApproval",
        Effect.fn("Http.Sales.requestOrderApproval")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.requestOrderApproval({
              principal,
              tenantId: headers["x-tenant-id"],
              orderId: params.id,
            }),
          )
        }),
      )
      .handle(
        "recordOrderDate",
        Effect.fn("Http.Sales.recordOrderDate")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.recordOrderDate({
              principal,
              tenantId: headers["x-tenant-id"],
              orderId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "getOrderDates",
        Effect.fn("Http.Sales.getOrderDates")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.getOrderDates({
              principal,
              tenantId: headers["x-tenant-id"],
              orderId: params.id,
            }),
          )
        }),
      )
      .handle(
        "getDeliveryPunctuality",
        Effect.fn("Http.Sales.getDeliveryPunctuality")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.deliveryPunctuality({
              principal,
              tenantId: headers["x-tenant-id"],
              ...query,
            }),
          )
        }),
      )
      .handle(
        "listDueDeliveries",
        Effect.fn("Http.Sales.listDueDeliveries")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.listDueDeliveries({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "requestAdvance",
        Effect.fn("Http.Sales.requestAdvance")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.requestAdvance({
              principal,
              tenantId: headers["x-tenant-id"],
              orderId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "cancelAdvanceRequest",
        Effect.fn("Http.Sales.cancelAdvanceRequest")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.cancelAdvanceRequest({
              principal,
              tenantId: headers["x-tenant-id"],
              requestId: params.id,
            }),
          )
        }),
      )
      .handle(
        "recordDeliveryProof",
        Effect.fn("Http.Sales.recordDeliveryProof")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.recordDeliveryProof({
              principal,
              tenantId: headers["x-tenant-id"],
              deliveryId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "requestReturn",
        Effect.fn("Http.Sales.requestReturn")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.requestReturn({
              principal,
              tenantId: headers["x-tenant-id"],
              deliveryId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "getDelivery",
        Effect.fn("Http.Sales.getDelivery")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.getDelivery({
              principal,
              tenantId: headers["x-tenant-id"],
              deliveryId: params.id,
            }),
          )
        }),
      )
      .handle(
        "getReturn",
        Effect.fn("Http.Sales.getReturn")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.getReturn({
              principal,
              tenantId: headers["x-tenant-id"],
              returnId: params.id,
            }),
          )
        }),
      )
      .handle(
        "acceptReturn",
        Effect.fn("Http.Sales.acceptReturn")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal
          const today = yield* coreApiEffect(currentDate(headers["x-tenant-id"]))

          return yield* coreApiEffect(
            documents.acceptReturn({
              principal,
              tenantId: headers["x-tenant-id"],
              returnId: params.id,
              today,
            }),
          )
        }),
      )
      .handle(
        "cancelReturn",
        Effect.fn("Http.Sales.cancelReturn")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.cancelReturn({
              principal,
              tenantId: headers["x-tenant-id"],
              returnId: params.id,
            }),
          )
        }),
      )
      .handle(
        "closeReturn",
        Effect.fn("Http.Sales.closeReturn")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.closeReturn({
              principal,
              tenantId: headers["x-tenant-id"],
              returnId: params.id,
            }),
          )
        }),
      )
      .handle(
        "getOrderObligations",
        Effect.fn("Http.Sales.getOrderObligations")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.getObligations({
              principal,
              tenantId: headers["x-tenant-id"],
              orderId: params.id,
            }),
          )
        }),
      )
      .handle(
        "listOpenReturnWork",
        Effect.fn("Http.Sales.listOpenReturnWork")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.listOpenReturnWork({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "listReturnableDeliveries",
        Effect.fn("Http.Sales.listReturnableDeliveries")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.listReturnableDeliveries({
              principal,
              tenantId: headers["x-tenant-id"],
              ...query,
            }),
          )
        }),
      )
      .handle(
        "acceptQuotation",
        Effect.fn("Http.Sales.acceptQuotation")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]
          const today = yield* coreApiEffect(currentDate(tenantId))

          return yield* coreApiEffect(
            documents.acceptQuotation({
              principal,
              tenantId,
              quotationId: params.id,
              today,
            }),
          )
        }),
      )
      .handle(
        "rejectQuotation",
        Effect.fn("Http.Sales.rejectQuotation")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.rejectQuotation({
              principal,
              tenantId: headers["x-tenant-id"],
              quotationId: params.id,
            }),
          )
        }),
      )
      .handle(
        "convertQuotation",
        Effect.fn("Http.Sales.convertQuotation")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.convertQuotation({
              principal,
              tenantId: headers["x-tenant-id"],
              quotationId: params.id,
            }),
          )
        }),
      )
      .handle(
        "closeOrderRest",
        Effect.fn("Http.Sales.closeOrderRest")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.closeOrderRest({
              principal,
              tenantId: headers["x-tenant-id"],
              orderId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "getOrderFulfillment",
        Effect.fn("Http.Sales.getOrderFulfillment")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            documents.getFulfillment({
              principal,
              tenantId: headers["x-tenant-id"],
              orderId: params.id,
            }),
          )
        }),
      )
  }),
)
