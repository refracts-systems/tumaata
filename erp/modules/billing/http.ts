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
  PositiveQuantity,
  sha256Hex,
} from "../../../framework/foundation/mod.ts"
import {
  customFieldEndpoints,
  CustomFieldErrorPolicy,
  customFieldOperations,
} from "../../../framework/modules/custom-fields/mod.ts"
import {
  ApiConflict,
  ApiErrors,
  ApiServiceUnavailable,
  BaseApiErrorPolicy,
  BearerAuth,
  CurrentPrincipal,
  ShortString,
  TenantHeaders,
  Uuid,
  apiErrorMapping,
  type ApiFailure,
  moduleApi,
  ReadLimit,
} from "../../../framework/modules/http/mod.ts"
import {
  type ListCondition,
  ListConditionRefused,
  ListConditionsParameter,
  ListFieldDescription,
} from "../../../framework/modules/list-filters/mod.ts"
import {
  listViewEndpoints,
  ListViewErrorPolicy,
  listViewOperations,
} from "../../../framework/modules/list-views/mod.ts"
import {
  printLayoutEndpoints,
  PrintLayoutErrorPolicy,
  printLayoutOperations,
} from "../../../framework/modules/print-layouts/mod.ts"
import {
  ApplyCreditInput,
  BillCount,
  BillFields,
  BillListCursor,
  BillListService,
  BillPage,
  BillValueCount,
  BillViews,
  CountBillsInput,
  CountBillValuesInput,
  BillPurchaseOrdersInput,
  BillingOpeningService,
  OpeningItem,
  BillingDocument,
  BillingDocumentNotFound,
  BillingInvoiceLayout,
  BillingService,
  BillingSide,
  BillTolerance,
  ConfigureBillLookalikeRulesPayload,
  ConfigureBillTolerancePayload,
  BillLookalike,
  BillLookalikeSettings,
  BillVarianceRequest,
  CheckSupplierInvoiceInput,
  BillException,
  ClearMissingGoodsInput,
  EndBillExceptionInput,
  SetBillExceptionInput,
  HeldBill,
  MissingGoods,
  MissingGoodsClearing,
  RequestMissingGoodsInput,
  TakeBackMissingGoodsInput,
  RecordedLookalike,
  RequestBillVarianceInput,
  CombinedInvoiceProposals,
  InvoiceRenderEvaluationService,
  InvoiceRenderArtifact,
  OpenItem,
  PrintedDocument,
} from "./mod.ts"

const BillQuestion = {
  legalEntityId: Uuid,
  /** The conditions as a JSON list, so the address of a page holds them (ADR-0288). */
  filter: Schema.optionalKey(ListConditionsParameter),
  search: CountBillsInput.fields.search,
}

const CountedValues = Schema.Array(Schema.String.check(Schema.isMaxLength(80))).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(20),
)

export const BillingHttpGroup = HttpApiGroup.make("Billing").add(
  HttpApiEndpoint.get("listBillingDocuments", "/billing/documents", {
    headers: TenantHeaders,
    query: {
      legalEntityId: Uuid,
      partyId: Schema.optionalKey(Uuid),
      side: Schema.optionalKey(BillingSide),
      to: Schema.optionalKey(CalendarDate),
    },
    success: Schema.Array(BillingDocument),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getBillingDocument", "/billing/documents/:id", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: BillingDocument,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getPrintedBillingDocument", "/billing/documents/:id/print", {
    params: { id: Uuid },
    headers: TenantHeaders,
    query: { layoutId: Schema.optionalKey(Uuid) },
    success: PrintedDocument,
    error: ApiErrors,
  }).middleware(BearerAuth),
  ...printLayoutEndpoints("Invoice", "/billing/print-layouts/customer-invoice"),
  HttpApiEndpoint.get("listOpenItems", "/billing/open-items", {
    headers: TenantHeaders,
    query: {
      legalEntityId: Uuid,
      side: BillingSide,
      partyId: Schema.optionalKey(Uuid),
      asOf: CalendarDate,
    },
    success: Schema.Array(OpenItem),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("loadOpeningItem", "/billing/opening-items", {
    headers: TenantHeaders,
    payload: Schema.Struct({ invoiceId: Uuid, ...OpeningItem.fields }),
    success: BillingDocument.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("invoiceSalesOrder", "/billing/invoices", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      orderId: Uuid,
      invoiceDate: CalendarDate,
      invoiceId: Schema.optionalKey(Uuid),
    }),
    success: BillingDocument.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("proposeCombinedInvoices", "/billing/combined-invoices/proposals", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      legalEntityId: Uuid,
      through: CalendarDate,
      customerId: Schema.optionalKey(Uuid),
      excludeDeliveryIds: Schema.optionalKey(Schema.Array(Uuid)),
    }),
    success: CombinedInvoiceProposals,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("postCombinedInvoice", "/billing/combined-invoices", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      legalEntityId: Uuid,
      customerId: Uuid,
      through: CalendarDate,
      excludeDeliveryIds: Schema.optionalKey(Schema.Array(Uuid)),
      fingerprint: Schema.String,
      invoiceDate: CalendarDate,
      invoiceId: Schema.optionalKey(Uuid),
    }),
    success: BillingDocument.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("billPurchaseOrder", "/billing/supplier-bills", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      billId: Schema.optionalKey(Uuid),
      purchaseOrderId: Uuid,
      billDate: CalendarDate,
      dueDate: BillPurchaseOrdersInput.fields.dueDate,
      supplierReference: ShortString,
      lines: Schema.Array(
        Schema.Struct({
          purchaseOrderLineId: Uuid,
          quantity: PositiveQuantity,
          unitPrice: FinancialMajorAmount,
        }),
      ),
    }),
    success: BillingDocument.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("billPurchaseOrders", "/billing/combined-supplier-bills", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      billId: BillPurchaseOrdersInput.fields.billId,
      billDate: BillPurchaseOrdersInput.fields.billDate,
      dueDate: BillPurchaseOrdersInput.fields.dueDate,
      supplierReference: BillPurchaseOrdersInput.fields.supplierReference,
      orders: BillPurchaseOrdersInput.fields.orders,
    }),
    success: BillingDocument.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listHeldBills", "/billing/held-bills", {
    headers: TenantHeaders,
    query: { legalEntityId: Uuid },
    success: Schema.Array(HeldBill),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listMissingGoods", "/billing/missing-goods", {
    headers: TenantHeaders,
    query: { legalEntityId: Uuid },
    success: Schema.Array(MissingGoods),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listMissingGoodsClearings", "/billing/missing-goods-clearings", {
    headers: TenantHeaders,
    query: { legalEntityId: Uuid },
    success: Schema.Array(MissingGoodsClearing),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getMissingGoodsClearing", "/billing/missing-goods-clearings/:id", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: MissingGoodsClearing,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("requestMissingGoods", "/billing/missing-goods-clearings", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      clearingId: RequestMissingGoodsInput.fields.clearingId,
      purchaseOrderId: RequestMissingGoodsInput.fields.purchaseOrderId,
      outcome: RequestMissingGoodsInput.fields.outcome,
      reason: RequestMissingGoodsInput.fields.reason,
      lines: RequestMissingGoodsInput.fields.lines,
    }),
    success: MissingGoodsClearing,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("clearMissingGoods", "/billing/missing-goods-clearings/:id/clear", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({ postingDate: ClearMissingGoodsInput.fields.postingDate }),
    success: MissingGoodsClearing,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("takeBackMissingGoods", "/billing/missing-goods-clearings/:id/take-back", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      postingDate: TakeBackMissingGoodsInput.fields.postingDate,
      reason: TakeBackMissingGoodsInput.fields.reason,
    }),
    success: MissingGoodsClearing,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("requestBillVariance", "/billing/supplier-bills/:id/variance-requests", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({ reason: RequestBillVarianceInput.fields.reason }),
    success: BillVarianceRequest,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getBillTolerance", "/billing/bill-tolerances/:legalEntityId", {
    params: { legalEntityId: Uuid },
    headers: TenantHeaders,
    success: BillTolerance,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("configureBillTolerance", "/billing/bill-tolerances/:legalEntityId", {
    params: { legalEntityId: Uuid },
    headers: TenantHeaders,
    payload: ConfigureBillTolerancePayload,
    success: BillTolerance,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getBillLookalikeRules", "/billing/bill-lookalike-rules/:legalEntityId", {
    params: { legalEntityId: Uuid },
    headers: TenantHeaders,
    success: BillLookalikeSettings,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put(
    "configureBillLookalikeRules",
    "/billing/bill-lookalike-rules/:legalEntityId",
    {
      params: { legalEntityId: Uuid },
      headers: TenantHeaders,
      payload: ConfigureBillLookalikeRulesPayload,
      success: BillLookalikeSettings,
      error: ApiErrors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.get("listBillExceptions", "/billing/bill-exceptions", {
    headers: TenantHeaders,
    query: { legalEntityId: Uuid, partyId: Schema.optionalKey(Uuid) },
    success: Schema.Array(BillException),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setBillException", "/billing/bill-exceptions/:legalEntityId/:partyId", {
    params: { legalEntityId: Uuid, partyId: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      validTo: SetBillExceptionInput.fields.validTo,
      reason: SetBillExceptionInput.fields.reason,
      lookalikes: SetBillExceptionInput.fields.lookalikes,
    }),
    success: Schema.Array(BillException),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("endBillException", "/billing/bill-exceptions/:legalEntityId/:partyId/end", {
    params: { legalEntityId: Uuid, partyId: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({ reason: EndBillExceptionInput.fields.reason }),
    success: Schema.Array(BillException),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("checkSupplierInvoice", "/billing/supplier-invoice-check", {
    headers: TenantHeaders,
    query: {
      legalEntityId: Uuid,
      partyId: Uuid,
      supplierReference: CheckSupplierInvoiceInput.fields.supplierReference,
      billDate: CalendarDate,
      total: FinancialMajorAmount,
    },
    success: Schema.Array(BillLookalike),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listBillLookalikes", "/billing/bill-lookalikes", {
    headers: TenantHeaders,
    query: { legalEntityId: Uuid, billId: Schema.optionalKey(Uuid) },
    success: Schema.Array(RecordedLookalike),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("creditReturn", "/billing/customer-returns/:id/credit-notes", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({ creditDate: CalendarDate }),
    success: Schema.Array(BillingDocument).pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("applyCredit", "/billing/credit-notes/:id/applications", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      invoiceId: ApplyCreditInput.fields.invoiceId,
      amount: ApplyCreditInput.fields.amount,
      appliedOn: ApplyCreditInput.fields.appliedOn,
    }),
    success: BillingDocument,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("creditBillingDocument", "/billing/documents/:id/credit-notes", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      creditNoteId: Schema.optionalKey(Uuid),
      creditDate: CalendarDate,
      lines: Schema.Array(Schema.Struct({ invoiceLineId: Uuid, quantity: PositiveQuantity })),
    }),
    success: BillingDocument.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listSupplierBills", "/billing/supplier-bills", {
    headers: TenantHeaders,
    query: { ...BillQuestion, after: Schema.optionalKey(BillListCursor), limit: ReadLimit },
    success: BillPage,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("describeSupplierBillFilters", "/billing/supplier-bills/filters", {
    headers: TenantHeaders,
    query: { legalEntityId: Uuid },
    success: Schema.Array(ListFieldDescription),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("countSupplierBills", "/billing/supplier-bills/count", {
    headers: TenantHeaders,
    query: {
      ...BillQuestion,
      /** The whole number, instead of one that stops at 1,000. */
      exact: Schema.optionalKey(Schema.Literal("true")),
    },
    success: BillCount,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("countSupplierBillValues", "/billing/supplier-bills/values", {
    headers: TenantHeaders,
    query: {
      ...BillQuestion,
      field: CountBillValuesInput.fields.field,
      /** A JSON list of the values to count. */
      values: Schema.optionalKey(Schema.fromJsonString(CountedValues)),
    },
    success: Schema.Array(BillValueCount),
    error: ApiErrors,
  }).middleware(BearerAuth),
  ...customFieldEndpoints("SupplierBill", "/billing/supplier-bills"),
  ...listViewEndpoints("SupplierBill", "/billing/supplier-bills"),
)

const BillingHttpApi = moduleApi(BillingHttpGroup)

const billingErrorPolicy = {
  DocumentCurrencyMismatch: "conflict",
  InvoiceIssuanceFactsMissing: "conflict",
  InvoiceIssuanceConflict: "conflict",
  PartyNotFound: "not_found",
  CustomerGroupNotFound: "not_found",
  LegalEntityNotFound: "not_found",
  ...BaseApiErrorPolicy,
  AccountNotFound: "not_found",
  AccountingLegalEntityNotFound: "not_found",
  AccountingPeriodNotOpen: "conflict",
  BillLineNotOnOrder: "conflict",
  BillOrdersOfOneSupplier: "conflict",
  BillPaymentHeld: "conflict",
  ApprovalLegalEntityMismatch: "conflict",
  BillVariancePolicyMissing: "conflict",
  BillDueBeforeItsDate: "conflict",
  BillExceptionPeriodInvalid: "conflict",
  GoodsNotMissing: "conflict",
  MissingGoodsApprovalRequired: "conflict",
  MissingGoodsPolicyMissing: "conflict",
  BillingDocumentNotFound: "not_found",
  CreditExceedsInvoice: "conflict",
  CreditNotApplicable: "conflict",
  CombinedInvoiceChanged: "conflict",
  NothingToCredit: "conflict",
  ReturnNotFound: "not_found",
  DocumentNotIssuedHere: "conflict",
  OpeningItemAlreadyLoaded: "conflict",
  OpeningItemConflict: "conflict",
  EventIdempotencyConflict: "conflict",
  CustomerLegalEntityRequired: "conflict",
  FinancialEngineActivated: "conflict",
  InvalidJournalLine: "conflict",
  JournalIdempotencyConflict: "conflict",
  MigrationSignedOff: "conflict",
  NothingToInvoice: "conflict",
  PartyRelationshipNotFound: "not_found",
  PostingRuleNotFound: "conflict",
  ...PrintLayoutErrorPolicy,
  ProductNotFound: "not_found",
  PurchaseOrderInvalidState: "conflict",
  PurchaseOrderNotFound: "not_found",
  SalesOrderInvalidState: "conflict",
  SalesOrderNotFound: "not_found",
  SettlementConflict: "conflict",
  BillingDocumentIdInUse: "conflict",
  SupplierInvoiceAlreadyBilled: "conflict",
  SettlementExceedsOpenAmount: "conflict",
  TaxCodeNotFound: "not_found",
  UnbalancedJournal: "conflict",
  ...CustomFieldErrorPolicy,
  ...ListViewErrorPolicy,
} as const

const { toApiError } = apiErrorMapping(billingErrorPolicy)

type BillingFailure = ListConditionRefused | ApiFailure<typeof billingErrorPolicy>

export const BillingHttpErrors = {
  apiEffect: <A, E extends BillingFailure, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.mapError(effect, (error: BillingFailure) =>
      // A refused condition says what the list takes instead.
      error instanceof ListConditionRefused
        ? new ApiConflict({
            code: error._tag,
            problems: error.allowed.map((detail) => ({
              kind: error.wrong,
              node: error.field,
              detail,
            })),
          })
        : toApiError(error),
    ),
}

// Evaluation-only: this group is not registered in the production manifest.
export const BillingArtifactEvaluationHttpGroup = HttpApiGroup.make(
  "BillingArtifactEvaluation",
).add(
  HttpApiEndpoint.get("getArtifact", "/billing/invoices/:id/artifact", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(
      Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array({ contentType: "application/pdf" })),
      {
        "cache-control": Schema.Literal("no-store"),
        "x-content-type-options": Schema.Literal("nosniff"),
        "x-content-sha256": Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
      },
    ),
    error: ApiErrors,
  }).middleware(BearerAuth),
)

export const BillingArtifactEvaluationHttpApi = moduleApi(BillingArtifactEvaluationHttpGroup)

const artifactErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  BillingDocumentNotFound: "not_found",
})

const validStoredPdf = (
  artifact: Schema.Schema.Type<typeof InvoiceRenderArtifact>,
  tenantId: string,
  invoiceId: string,
) =>
  artifact.tenantId === tenantId &&
  artifact.invoiceId === invoiceId &&
  artifact.content.byteLength >= 5 &&
  artifact.content.byteLength <= 50_000_000 &&
  artifact.content[0] === 0x25 &&
  artifact.content[1] === 0x50 &&
  artifact.content[2] === 0x44 &&
  artifact.content[3] === 0x46 &&
  artifact.content[4] === 0x2d

export const BillingArtifactEvaluationHttpHandlers = HttpApiBuilder.group(
  BillingArtifactEvaluationHttpApi,
  "BillingArtifactEvaluation",
  (handlers) =>
    Effect.gen(function* () {
      const billing = yield* InvoiceRenderEvaluationService

      return handlers.handle("getArtifact", ({ headers, params }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]

          const artifact = yield* artifactErrors.apiEffect(
            billing.getArtifact({ principal, tenantId, invoiceId: params.id }),
          )

          if (artifact === null)
            return yield* artifactErrors.apiEffect(
              Effect.fail(new BillingDocumentNotFound({ tenantId, invoiceId: params.id })),
            )

          if (!validStoredPdf(artifact, tenantId, params.id))
            return yield* Effect.fail(new ApiServiceUnavailable({ code: "service_unavailable" }))

          const hash = yield* sha256Hex(artifact.content).pipe(
            Effect.mapError(() => new ApiServiceUnavailable({ code: "service_unavailable" })),
          )

          if (hash !== artifact.contentHash)
            return yield* Effect.fail(new ApiServiceUnavailable({ code: "service_unavailable" }))

          return HttpApiSchema.withHeaders({
            body: artifact.content,
            headers: {
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
              "x-content-sha256": hash,
            },
          })
        }),
      )
    }),
)

export const BillingHttpHandlers = HttpApiBuilder.group(BillingHttpApi, "Billing", (handlers) =>
  Effect.gen(function* () {
    const billing = yield* BillingService
    const layouts = printLayoutOperations(yield* BillingInvoiceLayout)
    const opening = yield* BillingOpeningService
    const bills = yield* BillListService
    const fields = customFieldOperations(yield* BillFields)
    const views = listViewOperations(yield* BillViews)

    /** A question about the bill list, with the caller who asks it. */
    const asked = <
      const Query extends { readonly filter?: ReadonlyArray<ListCondition> | undefined },
    >({
      headers,
      query: { filter, ...query },
    }: {
      readonly headers: { readonly "x-tenant-id": string }
      readonly query: Query
    }) =>
      Effect.map(CurrentPrincipal, (principal) => ({
        principal,
        tenantId: headers["x-tenant-id"],
        ...query,
        ...(filter !== undefined && { conditions: filter }),
      }))

    return handlers
      .handle(
        "loadOpeningItem",
        Effect.fn("Http.Billing.loadOpeningItem")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            opening.loadItem({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "listBillingDocuments",
        Effect.fn("Http.Billing.listBillingDocuments")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.listDocuments({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "getBillingDocument",
        Effect.fn("Http.Billing.getBillingDocument")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.getDocument({
              principal,
              tenantId: headers["x-tenant-id"],
              invoiceId: params.id,
            }),
          )
        }),
      )
      .handle(
        "getPrintedBillingDocument",
        Effect.fn("Http.Billing.getPrintedBillingDocument")(function* ({ headers, params, query }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.getPrintedDocument({
              principal,
              tenantId: headers["x-tenant-id"],
              invoiceId: params.id,
              ...query,
            }),
          )
        }),
      )
      .handle("getInvoicePrintLayout", (request) =>
        BillingHttpErrors.apiEffect(layouts.get(request)),
      )
      .handle("createInvoicePrintLayout", (request) =>
        BillingHttpErrors.apiEffect(layouts.create(request)),
      )
      .handle("updateInvoicePrintLayout", (request) =>
        BillingHttpErrors.apiEffect(layouts.update(request)),
      )
      .handle("removeInvoicePrintLayout", (request) =>
        BillingHttpErrors.apiEffect(layouts.remove(request)),
      )
      .handle("saveInvoicePrintLayout", (request) =>
        BillingHttpErrors.apiEffect(layouts.save(request)),
      )
      .handle(
        "listOpenItems",
        Effect.fn("Http.Billing.listOpenItems")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.listOpenItems({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "invoiceSalesOrder",
        Effect.fn("Http.Billing.invoiceSalesOrder")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.invoiceSalesOrder({
              principal,
              tenantId: headers["x-tenant-id"],
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "proposeCombinedInvoices",
        Effect.fn("Http.Billing.proposeCombinedInvoices")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.proposeCombinedInvoices({
              principal,
              tenantId: headers["x-tenant-id"],
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "postCombinedInvoice",
        Effect.fn("Http.Billing.postCombinedInvoice")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.postCombinedInvoice({
              principal,
              tenantId: headers["x-tenant-id"],
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "billPurchaseOrder",
        Effect.fn("Http.Billing.billPurchaseOrder")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.billPurchaseOrder({
              principal,
              tenantId: headers["x-tenant-id"],
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "billPurchaseOrders",
        Effect.fn("Http.Billing.billPurchaseOrders")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.billPurchaseOrders({
              principal,
              tenantId: headers["x-tenant-id"],
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listHeldBills",
        Effect.fn("Http.Billing.listHeldBills")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.listHeldBills({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "listMissingGoods",
        Effect.fn("Http.Billing.listMissingGoods")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.listMissingGoods({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "listMissingGoodsClearings",
        Effect.fn("Http.Billing.listMissingGoodsClearings")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.listMissingGoodsClearings({
              principal,
              tenantId: headers["x-tenant-id"],
              ...query,
            }),
          )
        }),
      )
      .handle(
        "getMissingGoodsClearing",
        Effect.fn("Http.Billing.getMissingGoodsClearing")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.getMissingGoodsClearing({
              principal,
              tenantId: headers["x-tenant-id"],
              clearingId: params.id,
            }),
          )
        }),
      )
      .handle(
        "requestMissingGoods",
        Effect.fn("Http.Billing.requestMissingGoods")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.requestMissingGoods({
              principal,
              tenantId: headers["x-tenant-id"],
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "clearMissingGoods",
        Effect.fn("Http.Billing.clearMissingGoods")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.clearMissingGoods({
              principal,
              tenantId: headers["x-tenant-id"],
              clearingId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "takeBackMissingGoods",
        Effect.fn("Http.Billing.takeBackMissingGoods")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.takeBackMissingGoods({
              principal,
              tenantId: headers["x-tenant-id"],
              clearingId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "requestBillVariance",
        Effect.fn("Http.Billing.requestBillVariance")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.requestBillVariance({
              principal,
              tenantId: headers["x-tenant-id"],
              billId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "getBillTolerance",
        Effect.fn("Http.Billing.getBillTolerance")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.getBillTolerance({ principal, tenantId: headers["x-tenant-id"], ...params }),
          )
        }),
      )
      .handle(
        "configureBillTolerance",
        Effect.fn("Http.Billing.configureBillTolerance")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.configureBillTolerance({
              principal,
              tenantId: headers["x-tenant-id"],
              ...params,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "getBillLookalikeRules",
        Effect.fn("Http.Billing.getBillLookalikeRules")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.getBillLookalikeRules({
              principal,
              tenantId: headers["x-tenant-id"],
              ...params,
            }),
          )
        }),
      )
      .handle(
        "configureBillLookalikeRules",
        Effect.fn("Http.Billing.configureBillLookalikeRules")(function* ({
          headers,
          params,
          payload,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.configureBillLookalikeRules({
              principal,
              tenantId: headers["x-tenant-id"],
              ...params,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listBillExceptions",
        Effect.fn("Http.Billing.listBillExceptions")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.listBillExceptions({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "setBillException",
        Effect.fn("Http.Billing.setBillException")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.setBillException({
              principal,
              tenantId: headers["x-tenant-id"],
              ...params,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "endBillException",
        Effect.fn("Http.Billing.endBillException")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.endBillException({
              principal,
              tenantId: headers["x-tenant-id"],
              ...params,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "checkSupplierInvoice",
        Effect.fn("Http.Billing.checkSupplierInvoice")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.checkSupplierInvoice({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "listBillLookalikes",
        Effect.fn("Http.Billing.listBillLookalikes")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.listBillLookalikes({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "creditReturn",
        Effect.fn("Http.Billing.creditReturn")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.creditReturn({
              principal,
              tenantId: headers["x-tenant-id"],
              returnId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "applyCredit",
        Effect.fn("Http.Billing.applyCredit")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.applyCredit({
              principal,
              tenantId: headers["x-tenant-id"],
              creditNoteId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "creditBillingDocument",
        Effect.fn("Http.Billing.creditBillingDocument")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.creditInvoice({
              principal,
              tenantId: headers["x-tenant-id"],
              invoiceId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle("listSupplierBills", (request) =>
        BillingHttpErrors.apiEffect(Effect.flatMap(asked(request), bills.list)),
      )
      .handle("describeSupplierBillFilters", ({ headers, query }) =>
        BillingHttpErrors.apiEffect(
          Effect.flatMap(CurrentPrincipal, (principal) =>
            bills.fields({ principal, tenantId: headers["x-tenant-id"], ...query }),
          ),
        ),
      )
      .handle("countSupplierBills", ({ headers, query: { exact, ...query } }) =>
        BillingHttpErrors.apiEffect(
          Effect.flatMap(asked({ headers, query }), (question) =>
            bills.count({ ...question, exact: exact !== undefined }),
          ),
        ),
      )
      .handle("countSupplierBillValues", (request) =>
        BillingHttpErrors.apiEffect(Effect.flatMap(asked(request), bills.countValues)),
      )
      .handle("listSupplierBillCustomFields", (request) =>
        BillingHttpErrors.apiEffect(fields.list(request)),
      )
      .handle("describeSupplierBillCustomFields", (request) =>
        BillingHttpErrors.apiEffect(fields.describe(request)),
      )
      .handle("countSupplierBillCustomFieldUsage", (request) =>
        BillingHttpErrors.apiEffect(fields.countUsage(request)),
      )
      .handle("defineSupplierBillCustomField", (request) =>
        BillingHttpErrors.apiEffect(fields.define(request)),
      )
      .handle("changeSupplierBillCustomFieldOptions", (request) =>
        BillingHttpErrors.apiEffect(fields.changeOptions(request)),
      )
      .handle("getSupplierBillCustomFieldReferences", (request) =>
        BillingHttpErrors.apiEffect(fields.references(request)),
      )
      .handle("searchSupplierBillCustomFieldCandidates", (request) =>
        BillingHttpErrors.apiEffect(fields.candidates(request)),
      )
      .handle("getSupplierBillCustomFields", (request) =>
        BillingHttpErrors.apiEffect(fields.values(request)),
      )
      .handle("setSupplierBillCustomFields", (request) =>
        BillingHttpErrors.apiEffect(fields.setValues(request)),
      )
      .handle("listSupplierBillViews", (request) =>
        BillingHttpErrors.apiEffect(views.list(request)),
      )
      .handle("saveSupplierBillView", (request) => BillingHttpErrors.apiEffect(views.save(request)))
      .handle("removeSupplierBillView", (request) =>
        BillingHttpErrors.apiEffect(views.remove(request)),
      )
      .handle("pinSupplierBillViews", (request) => BillingHttpErrors.apiEffect(views.pin(request)))
  }),
)
