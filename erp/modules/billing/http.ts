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
  ApiErrors,
  ApiServiceUnavailable,
  BaseApiErrorPolicy,
  BearerAuth,
  CurrentPrincipal,
  ShortString,
  TenantHeaders,
  Uuid,
  apiErrorMapping,
  moduleApi,
} from "../../../framework/modules/http/mod.ts"
import {
  PrintLayout,
  PrintLayoutName,
  PrintLayoutRule,
  PrintLayoutSettings,
  PrintLayoutVersion,
  ReleasedPrintOptions,
} from "../../../framework/modules/print-layouts/mod.ts"
import {
  ApplyCreditInput,
  BillingOpeningService,
  OpeningItem,
  BillingDocument,
  BillingDocumentNotFound,
  BillingInvoiceLayout,
  BillingService,
  BillingSide,
  BillVarianceRequest,
  CombinedInvoiceProposals,
  InvoiceRenderEvaluationService,
  InvoiceRenderArtifact,
  OpenItem,
  PrintedDocument,
} from "./mod.ts"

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
  HttpApiEndpoint.get("getInvoicePrintLayout", "/billing/print-layouts/customer-invoice", {
    headers: TenantHeaders,
    query: { legalEntityId: Uuid },
    success: Schema.Struct({
      released: ReleasedPrintOptions,
      active: Schema.NullOr(PrintLayoutVersion),
      layouts: Schema.Array(PrintLayout),
    }),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post(
    "createInvoicePrintLayout",
    "/billing/print-layouts/customer-invoice/named",
    {
      headers: TenantHeaders,
      payload: Schema.Struct({
        legalEntityId: Uuid,
        name: PrintLayoutName,
        rule: PrintLayoutRule,
        settings: PrintLayoutSettings,
      }),
      success: PrintLayout.pipe(HttpApiSchema.status(201)),
      error: ApiErrors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.put(
    "updateInvoicePrintLayout",
    "/billing/print-layouts/customer-invoice/named/:id",
    {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({
        legalEntityId: Uuid,
        name: PrintLayoutName,
        rule: Schema.optionalKey(PrintLayoutRule),
      }),
      success: PrintLayout,
      error: ApiErrors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.delete(
    "removeInvoicePrintLayout",
    "/billing/print-layouts/customer-invoice/named/:id",
    {
      params: { id: Uuid },
      headers: TenantHeaders,
      query: { legalEntityId: Uuid },
      error: ApiErrors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.post("saveInvoicePrintLayout", "/billing/print-layouts/customer-invoice", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      legalEntityId: Uuid,
      /** Without it the default layout is saved. */
      layoutId: Schema.optionalKey(Uuid),
      expectedVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      settings: PrintLayoutSettings,
    }),
    success: PrintLayoutVersion.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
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
  HttpApiEndpoint.post("requestBillVariance", "/billing/supplier-bill-variances", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      billId: Uuid,
      purchaseOrderId: Uuid,
      billDate: CalendarDate,
      supplierReference: ShortString,
      lines: Schema.Array(
        Schema.Struct({
          purchaseOrderLineId: Uuid,
          quantity: PositiveQuantity,
          unitPrice: FinancialMajorAmount,
        }),
      ),
      reason: ShortString,
    }),
    success: BillVarianceRequest,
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
)

const BillingHttpApi = moduleApi(BillingHttpGroup)

export const BillingHttpErrors = apiErrorMapping({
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
  BillExceedsReceipt: "conflict",
  BillExcessWithoutValue: "conflict",
  BillVarianceContentChanged: "conflict",
  ApprovalLegalEntityMismatch: "conflict",
  BillVariancePolicyMissing: "conflict",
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
  PrintLayoutDocumentTypeNotReleased: "conflict",
  PrintLayoutNotFound: "not_found",
  PrintLayoutOptionNotReleased: "conflict",
  PrintLayoutRefused: "conflict",
  PrintLayoutVersionConflict: "conflict",
  ProductNotFound: "not_found",
  PurchaseOrderInvalidState: "conflict",
  PurchaseOrderNotFound: "not_found",
  SalesOrderInvalidState: "conflict",
  SalesOrderNotFound: "not_found",
  SettlementConflict: "conflict",
  BillingDocumentIdInUse: "conflict",
  SettlementExceedsOpenAmount: "conflict",
  TaxCodeNotFound: "not_found",
  UnbalancedJournal: "conflict",
})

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
    const invoiceLayout = yield* BillingInvoiceLayout
    const opening = yield* BillingOpeningService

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
      .handle(
        "getInvoicePrintLayout",
        Effect.fn("Http.Billing.getInvoicePrintLayout")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            invoiceLayout.getLayout({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "createInvoicePrintLayout",
        Effect.fn("Http.Billing.createInvoicePrintLayout")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            invoiceLayout.createLayout({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "updateInvoicePrintLayout",
        Effect.fn("Http.Billing.updateInvoicePrintLayout")(function* ({
          headers,
          params,
          payload,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            invoiceLayout.updateLayout({
              principal,
              tenantId: headers["x-tenant-id"],
              layoutId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "removeInvoicePrintLayout",
        Effect.fn("Http.Billing.removeInvoicePrintLayout")(function* ({ headers, params, query }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            invoiceLayout.removeLayout({
              principal,
              tenantId: headers["x-tenant-id"],
              layoutId: params.id,
              ...query,
            }),
          )
        }),
      )
      .handle(
        "saveInvoicePrintLayout",
        Effect.fn("Http.Billing.saveInvoicePrintLayout")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            invoiceLayout.saveLayout({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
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
        "requestBillVariance",
        Effect.fn("Http.Billing.requestBillVariance")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* BillingHttpErrors.apiEffect(
            billing.requestBillVariance({
              principal,
              tenantId: headers["x-tenant-id"],
              ...payload,
            }),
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
  }),
)
