// HTTP adapter for this module (ADR-0094). Only the composition root imports this file.
import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as Schema from "effect/Schema"

import {
  ApiErrors,
  BaseApiErrorPolicy,
  BearerAuth,
  CurrentPrincipal,
  TenantHeaders,
  Uuid,
  apiErrorMapping,
  moduleApi,
} from "../../framework/modules/http/mod.ts"
import {
  ExportTaxInvoicesInput,
  LocalizationIdService,
  ProposeTaxInvoicesInput,
  RecordTaxInvoiceOutcomesInput,
  SetUnitCodeInput,
  SetupResult,
  TaxInvoice,
  TaxInvoiceBatch,
  TaxInvoiceProposal,
  TaxInvoiceService,
  TaxInvoiceStatus,
  UnitCode,
  UnitCodeService,
  CancelWithholdingInput,
  RecordCertificateInput,
  SetWithholdingObjectInput,
  UnwithheldLines,
  WithholdFromBillInput,
  Withholding,
  WithholdingObject,
  WithholdingService,
} from "./mod.ts"

const { legalEntityId, from, to, sellerPlaceId } = ProposeTaxInvoicesInput.fields
const { batchId, invoices } = ExportTaxInvoicesInput.fields

const { withholdingId, billId, lineIds, objectCode, withheldOn, base } =
  WithholdFromBillInput.fields

const { code, effectiveFrom, name, rate, doubledWithoutNumber, accountId } =
  SetWithholdingObjectInput.fields

export const LocalizationIdHttpGroup = HttpApiGroup.make("LocalizationId").add(
  HttpApiEndpoint.get("listWithholdingObjects", "/localization-id/withholding-objects", {
    headers: TenantHeaders,
    success: Schema.Array(WithholdingObject),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put(
    "setWithholdingObject",
    "/localization-id/withholding-objects/:code/:effectiveFrom",
    {
      params: { code, effectiveFrom },
      headers: TenantHeaders,
      payload: Schema.Struct({ name, rate, doubledWithoutNumber, accountId }),
      success: WithholdingObject,
      error: ApiErrors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.get("listWithholdings", "/localization-id/withholdings", {
    headers: TenantHeaders,
    query: { legalEntityId, from, to },
    success: Schema.Array(Withholding),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listUnwithheldLines", "/localization-id/withholdings/unwithheld", {
    headers: TenantHeaders,
    query: { legalEntityId, from, to },
    success: UnwithheldLines,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("withholdFromBill", "/localization-id/withholdings/:id", {
    params: { id: withholdingId },
    headers: TenantHeaders,
    payload: Schema.Struct({ billId, lineIds, objectCode, withheldOn, base }),
    success: Withholding,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("cancelWithholding", "/localization-id/withholdings/:id/cancel", {
    params: { id: withholdingId },
    headers: TenantHeaders,
    payload: Schema.Struct({
      cancelledOn: CancelWithholdingInput.fields.cancelledOn,
      reason: CancelWithholdingInput.fields.reason,
    }),
    success: Withholding,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put(
    "recordWithholdingCertificate",
    "/localization-id/withholdings/:id/certificate",
    {
      params: { id: withholdingId },
      headers: TenantHeaders,
      payload: Schema.Struct({
        certificateNumber: RecordCertificateInput.fields.certificateNumber,
      }),
      success: Withholding,
      error: ApiErrors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.get("proposeTaxInvoices", "/localization-id/tax-invoices/proposal", {
    headers: TenantHeaders,
    query: { legalEntityId, from, to, sellerPlaceId },
    success: TaxInvoiceProposal,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listTaxInvoices", "/localization-id/tax-invoices", {
    headers: TenantHeaders,
    query: { legalEntityId, from, to, status: Schema.optionalKey(TaxInvoiceStatus) },
    success: Schema.Array(TaxInvoice),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("recordTaxInvoiceOutcomes", "/localization-id/tax-invoices/outcomes", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      legalEntityId,
      outcomes: RecordTaxInvoiceOutcomesInput.fields.outcomes,
    }),
    success: Schema.Array(TaxInvoice),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("exportTaxInvoices", "/localization-id/tax-invoice-files/:id", {
    params: { id: batchId },
    headers: TenantHeaders,
    payload: Schema.Struct({ legalEntityId, sellerPlaceId, invoices }),
    success: TaxInvoiceBatch,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getTaxInvoiceFile", "/localization-id/tax-invoice-files/:id", {
    params: { id: batchId },
    headers: TenantHeaders,
    success: TaxInvoiceBatch,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listTaxUnitCodes", "/localization-id/unit-codes", {
    headers: TenantHeaders,
    success: Schema.Array(UnitCode),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setTaxUnitCode", "/localization-id/unit-codes/:unit", {
    params: { unit: SetUnitCodeInput.fields.unit },
    headers: TenantHeaders,
    payload: Schema.Struct({ code: SetUnitCodeInput.fields.code }),
    success: UnitCode,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("setupIndonesia", "/localization-id/setup", {
    headers: TenantHeaders,
    payload: Schema.Struct({ legalEntityId: Uuid }),
    success: SetupResult,
    error: ApiErrors,
  }).middleware(BearerAuth),
)

const LocalizationIdHttpApi = moduleApi(LocalizationIdHttpGroup)

export const LocalizationIdHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  AccountingLegalEntityNotFound: "not_found",
  ChartTemplateNotFound: "not_found",
  BillingDocumentNotFound: "not_found",
  LegalEntityNotFound: "not_found",
  PartyNotFound: "not_found",
  ProductNotFound: "not_found",
  RupiahRequired: "conflict",
  TaxCodeNotFound: "not_found",
  CustomerLegalEntityRequired: "conflict",
  DocumentHashFailure: "service_unavailable",
  SalesOrderNotFound: "not_found",
  TaxInvoiceAlreadyExported: "conflict",
  TaxInvoiceBatchIdInUse: "conflict",
  TaxInvoiceNotFound: "not_found",
  TaxInvoiceOutcomeRefused: "conflict",
  TaxInvoicesNotReady: "conflict",
  AccountNotFound: "not_found",
  AccountingPeriodNotOpen: "conflict",
  FinancialEngineActivated: "conflict",
  InvalidJournalLine: "conflict",
  JournalIdempotencyConflict: "conflict",
  MigrationSignedOff: "conflict",
  PostingRuleNotFound: "conflict",
  SettlementConflict: "conflict",
  BillPaymentHeld: "conflict",
  SettlementExceedsOpenAmount: "conflict",
  UnbalancedJournal: "conflict",
  LineAlreadyWithheld: "conflict",
  WithholdingConflict: "conflict",
  WithholdingIdInUse: "conflict",
  WithholdingNotFound: "not_found",
  WithholdingObjectUnknown: "conflict",
  WithholdingRefused: "conflict",
})

export const LocalizationIdHttpHandlers = HttpApiBuilder.group(
  LocalizationIdHttpApi,
  "LocalizationId",
  (handlers) =>
    Effect.gen(function* () {
      const localization = yield* LocalizationIdService
      const taxInvoices = yield* TaxInvoiceService
      const unitCodes = yield* UnitCodeService
      const withholdings = yield* WithholdingService

      /** The tenant of the request with the person who makes it. */
      const scoped = (headers: { readonly "x-tenant-id": string }) =>
        Effect.map(CurrentPrincipal, (principal) => ({
          principal,
          tenantId: headers["x-tenant-id"],
        }))

      return handlers
        .handle(
          "setupIndonesia",
          Effect.fn("Http.LocalizationId.setupIndonesia")(function* ({ headers, payload }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              localization.setup({ ...(yield* scoped(headers)), ...payload }),
            )
          }),
        )
        .handle(
          "proposeTaxInvoices",
          Effect.fn("Http.LocalizationId.proposeTaxInvoices")(function* ({ headers, query }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              taxInvoices.propose({ ...(yield* scoped(headers)), ...query }),
            )
          }),
        )
        .handle(
          "listTaxInvoices",
          Effect.fn("Http.LocalizationId.listTaxInvoices")(function* ({ headers, query }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              taxInvoices.list({ ...(yield* scoped(headers)), ...query }),
            )
          }),
        )
        .handle(
          "recordTaxInvoiceOutcomes",
          Effect.fn("Http.LocalizationId.recordTaxInvoiceOutcomes")(function* ({
            headers,
            payload,
          }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              taxInvoices.record({ ...(yield* scoped(headers)), ...payload }),
            )
          }),
        )
        .handle(
          "exportTaxInvoices",
          Effect.fn("Http.LocalizationId.exportTaxInvoices")(function* ({
            headers,
            params,
            payload,
          }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              taxInvoices.export({ ...(yield* scoped(headers)), batchId: params.id, ...payload }),
            )
          }),
        )
        .handle(
          "getTaxInvoiceFile",
          Effect.fn("Http.LocalizationId.getTaxInvoiceFile")(function* ({ headers, params }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              taxInvoices.getBatch({ ...(yield* scoped(headers)), batchId: params.id }),
            )
          }),
        )
        .handle(
          "listTaxUnitCodes",
          Effect.fn("Http.LocalizationId.listTaxUnitCodes")(function* ({ headers }) {
            return yield* LocalizationIdHttpErrors.apiEffect(unitCodes.list(yield* scoped(headers)))
          }),
        )
        .handle(
          "setTaxUnitCode",
          Effect.fn("Http.LocalizationId.setTaxUnitCode")(function* ({ headers, params, payload }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              unitCodes.set({ ...(yield* scoped(headers)), unit: params.unit, ...payload }),
            )
          }),
        )
        .handle(
          "listWithholdingObjects",
          Effect.fn("Http.LocalizationId.listWithholdingObjects")(function* ({ headers }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              withholdings.listObjects(yield* scoped(headers)),
            )
          }),
        )
        .handle(
          "setWithholdingObject",
          Effect.fn("Http.LocalizationId.setWithholdingObject")(function* ({
            headers,
            params,
            payload,
          }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              withholdings.setObject({ ...(yield* scoped(headers)), ...params, ...payload }),
            )
          }),
        )
        .handle(
          "listWithholdings",
          Effect.fn("Http.LocalizationId.listWithholdings")(function* ({ headers, query }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              withholdings.list({ ...(yield* scoped(headers)), ...query }),
            )
          }),
        )
        .handle(
          "listUnwithheldLines",
          Effect.fn("Http.LocalizationId.listUnwithheldLines")(function* ({ headers, query }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              withholdings.listUnwithheld({ ...(yield* scoped(headers)), ...query }),
            )
          }),
        )
        .handle(
          "withholdFromBill",
          Effect.fn("Http.LocalizationId.withholdFromBill")(function* ({
            headers,
            params,
            payload,
          }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              withholdings.withhold({
                ...(yield* scoped(headers)),
                withholdingId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "cancelWithholding",
          Effect.fn("Http.LocalizationId.cancelWithholding")(function* ({
            headers,
            params,
            payload,
          }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              withholdings.cancel({
                ...(yield* scoped(headers)),
                withholdingId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "recordWithholdingCertificate",
          Effect.fn("Http.LocalizationId.recordWithholdingCertificate")(function* ({
            headers,
            params,
            payload,
          }) {
            return yield* LocalizationIdHttpErrors.apiEffect(
              withholdings.recordCertificate({
                ...(yield* scoped(headers)),
                withholdingId: params.id,
                ...payload,
              }),
            )
          }),
        )
    }),
)
