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
  XlsxBase64,
} from "../../../framework/foundation/mod.ts"
import {
  ApiErrors,
  BaseApiErrorPolicy,
  BearerAuth,
  NeedsStepUp,
  CurrentPrincipal,
  ReadLimit,
  TenantHeaders,
  Uuid,
  apiErrorMapping,
  moduleApi,
} from "../../../framework/modules/http/mod.ts"
import {
  documentListEndpoints,
  documentListOperations,
} from "../../../framework/modules/list-filters/mod.ts"
import { RuleChangeNote } from "../../../framework/modules/authorization/mod.ts"
import {
  AgingReport,
  Allocation,
  BankLineMatch,
  BankLineRepeat,
  BankLineRepeatStatus,
  BankReconciliation,
  BankRepeatDecision,
  BankRepeatDecisions,
  BankAccountNumbers,
  BankFile,
  BankFileFormat,
  BankStatement,
  BankStatementBalances,
  CashClose,
  CashCloseService,
  CashDays,
  CashDrawer,
  CountCashInput,
  CreatePaymentTermInput,
  ReturnCashCloseInput,
  CustomerStatement,
  OrderAdvanceInput,
  OrderAdvances,
  OrderAdvancesService,
  RequestOrderAdvanceInput,
  RequestPaymentInput,
  PaymentApproval,
  PaymentRequest,
  PayeeAccountCheckService,
  PayeeAccountChoice,
  Payment,
  ReleaseAllocationInput,
  ReversePaymentInput,
  PaymentDirection,
  PaymentToOwnEntry,
  PaymentTerm,
  PaymentTermUsage,
  RefundInput,
  SettlementService,
  SettlementSide,
  Withholding,
  PaymentList,
  PaymentPage,
} from "./mod.ts"

const PaymentFields = {
  paymentId: Schema.optionalKey(Uuid),
  legalEntityId: Uuid,
  partyId: Uuid,
  paymentDate: CalendarDate,
  amount: FinancialMajorAmount,
  cashAccountId: Schema.optionalKey(Uuid),
  allocations: Schema.Array(Allocation),
}

const PaymentPayload = Schema.Struct({ ...PaymentFields, payeeAccountId: Schema.optionalKey(Uuid) })

const RequestPaymentPayload = Schema.Struct({
  ...PaymentPayload.fields,
  paymentId: Uuid,
  reason: RequestPaymentInput.fields.reason,
})

const AdvancePayload = Schema.Struct({
  paymentId: OrderAdvanceInput.fields.paymentId,
  paymentDate: OrderAdvanceInput.fields.paymentDate,
  amount: OrderAdvanceInput.fields.amount,
  cashAccountId: OrderAdvanceInput.fields.cashAccountId,
  payeeAccountId: OrderAdvanceInput.fields.payeeAccountId,
})

const ReceiptPayload = Schema.Struct({
  ...PaymentFields,
  withholding: Schema.optionalKey(Withholding),
})

export const SettlementHttpGroup = HttpApiGroup.make("Settlement").add(
  ...documentListEndpoints(
    { one: "RecordedPayment", many: "RecordedPayments", page: PaymentPage },
    "/settlement/payment-list",
  ),
  HttpApiEndpoint.get("listCashDays", "/settlement/legal-entities/:id/cash-days", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: CashDays,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("configureCashDrawer", "/settlement/legal-entities/:id/cash-drawer", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: CashDrawer,
    success: CashDays,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("countCash", "/settlement/legal-entities/:id/cash-days", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      closeId: CountCashInput.fields.closeId,
      day: CountCashInput.fields.day,
      counted: CountCashInput.fields.counted,
      reason: CountCashInput.fields.reason,
    }),
    success: CashClose,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("approveCashClose", "/settlement/cash-closes/:id/approve", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: CashClose,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("returnCashClose", "/settlement/cash-closes/:id/return", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({ reason: ReturnCashCloseInput.fields.reason }),
    success: CashClose,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("reopenCashDay", "/settlement/cash-closes/:id/reopen", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({ reason: ReturnCashCloseInput.fields.reason }),
    success: CashClose,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createPaymentTerm", "/settlement/payment-terms", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      code: CreatePaymentTermInput.fields.code,
      name: CreatePaymentTermInput.fields.name,
      netDays: CreatePaymentTermInput.fields.netDays,
    }),
    success: PaymentTerm.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listPaymentTerms", "/settlement/payment-terms", {
    headers: TenantHeaders,
    success: Schema.Array(PaymentTermUsage),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("changePaymentTerm", "/settlement/payment-terms/:id", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      name: CreatePaymentTermInput.fields.name,
      netDays: CreatePaymentTermInput.fields.netDays,
      ...RuleChangeNote,
    }),
    success: PaymentTerm,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("assignPartyTerm", "/settlement/parties/:id/payment-terms/:side", {
    params: { id: Uuid, side: SettlementSide },
    headers: TenantHeaders,
    payload: Schema.Struct({ paymentTermId: Uuid, ...RuleChangeNote }),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("clearPartyTerm", "/settlement/parties/:id/payment-terms/:side/removal", {
    params: { id: Uuid, side: SettlementSide },
    headers: TenantHeaders,
    payload: Schema.Struct(RuleChangeNote),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("receivePayment", "/settlement/receipts", {
    headers: TenantHeaders,
    payload: ReceiptPayload,
    success: Payment.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("makePayment", "/settlement/payments", {
    headers: TenantHeaders,
    payload: PaymentPayload,
    success: Payment.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.post("requestPayment", "/settlement/payment-requests", {
    headers: TenantHeaders,
    payload: RequestPaymentPayload,
    success: PaymentApproval,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listPayeeAccounts", "/settlement/payee-accounts", {
    headers: TenantHeaders,
    query: { legalEntityId: Uuid, partyId: Uuid },
    success: Schema.Array(PayeeAccountChoice),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getPaymentRequest", "/settlement/payment-requests/:id", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: PaymentRequest,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("requestOrderAdvance", "/settlement/purchase-orders/:id/advance-requests", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      ...AdvancePayload.fields,
      paymentId: RequestOrderAdvanceInput.fields.paymentId,
      reason: RequestOrderAdvanceInput.fields.reason,
    }),
    success: PaymentApproval,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("receiveOrderAdvance", "/settlement/sales-orders/:id/advances", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: AdvancePayload,
    success: Payment.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("payOrderAdvance", "/settlement/purchase-orders/:id/advances", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: AdvancePayload,
    success: Payment.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.get("salesOrderAdvances", "/settlement/sales-orders/:id/advances", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: OrderAdvances,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("purchaseOrderAdvances", "/settlement/purchase-orders/:id/advances", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: OrderAdvances,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("refund", "/settlement/refunds", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      paymentId: RefundInput.fields.paymentId,
      legalEntityId: RefundInput.fields.legalEntityId,
      partyId: RefundInput.fields.partyId,
      direction: RefundInput.fields.direction,
      paymentDate: RefundInput.fields.paymentDate,
      cashAccountId: RefundInput.fields.cashAccountId,
      payeeAccountId: RefundInput.fields.payeeAccountId,
      claims: RefundInput.fields.claims,
    }),
    success: Payment.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.post("allocatePayment", "/settlement/payments/:id/allocations", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      allocatedOn: CalendarDate,
      allocations: Schema.Array(Allocation),
    }),
    success: Payment,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("releaseAllocation", "/settlement/payments/:id/releases", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      invoiceId: ReleaseAllocationInput.fields.invoiceId,
      releasedOn: ReleaseAllocationInput.fields.releasedOn,
      reason: ReleaseAllocationInput.fields.reason,
    }),
    success: Payment,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("reversePayment", "/settlement/payments/:id/reversal", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      reversedOn: ReversePaymentInput.fields.reversedOn,
      reason: ReversePaymentInput.fields.reason,
    }),
    success: Payment,
    error: ApiErrors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.get("listPayments", "/settlement/payments", {
    headers: TenantHeaders,
    query: {
      legalEntityId: Uuid,
      direction: Schema.optionalKey(PaymentDirection),
      partyId: Schema.optionalKey(Uuid),
      limit: ReadLimit,
    },
    success: Schema.Array(Payment),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("paymentsToOwnEntry", "/settlement/payments-to-own-entry", {
    headers: TenantHeaders,
    query: { legalEntityId: Uuid, from: CalendarDate, to: CalendarDate },
    success: Schema.Array(PaymentToOwnEntry),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("agingReport", "/settlement/aging", {
    headers: TenantHeaders,
    query: { legalEntityId: Uuid, side: SettlementSide, asOf: CalendarDate },
    success: AgingReport,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("customerStatement", "/settlement/statements", {
    headers: TenantHeaders,
    query: { legalEntityId: Uuid, partyId: Uuid, from: CalendarDate, to: CalendarDate },
    success: CustomerStatement,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("importBankStatement", "/settlement/bank-statements", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      legalEntityId: Uuid,
      bankAccountId: Uuid,
      sourceName: Schema.String,
      content: Schema.optionalKey(Schema.String),
      xlsx: Schema.optionalKey(XlsxBase64),
      balances: Schema.optionalKey(BankStatementBalances),
    }),
    success: BankStatement.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("importBankFile", "/settlement/bank-files", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      legalEntityId: Uuid,
      bankAccountId: Uuid,
      sourceName: Schema.String,
      format: BankFileFormat,
      content: Schema.String,
    }),
    success: BankFile.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listBankAccountNumbers", "/settlement/bank-account-numbers", {
    headers: TenantHeaders,
    query: { legalEntityId: Uuid, bankAccountId: Uuid },
    success: BankAccountNumbers,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("recordBankAccountNumber", "/settlement/bank-account-numbers", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      legalEntityId: Uuid,
      bankAccountId: Uuid,
      number: Schema.String,
    }),
    success: BankAccountNumbers.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("matchBankLine", "/settlement/bank-matches", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      matchId: Schema.optionalKey(Uuid),
      lineId: Uuid,
      paymentId: Uuid,
      amount: FinancialMajorAmount,
    }),
    success: BankLineMatch.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("reverseBankMatch", "/settlement/bank-matches/:id/reversal", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: BankLineMatch,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listBankRepeats", "/settlement/bank-repeats", {
    headers: TenantHeaders,
    query: {
      legalEntityId: Uuid,
      bankAccountId: Uuid,
      status: Schema.optionalKey(BankLineRepeatStatus),
      afterLineId: Schema.optionalKey(Uuid),
      limit: ReadLimit,
    },
    success: Schema.Array(BankLineRepeat),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("decideBankRepeats", "/settlement/bank-repeats/decisions", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      lineId: Schema.optionalKey(Uuid),
      statementId: Schema.optionalKey(Uuid),
      decision: BankRepeatDecision,
    }),
    success: BankRepeatDecisions,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("bankReconciliation", "/settlement/bank-reconciliation", {
    headers: TenantHeaders,
    query: {
      legalEntityId: Uuid,
      bankAccountId: Uuid,
      afterMatchId: Schema.optionalKey(Uuid),
      lineOffset: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 })),
        ),
      ),
      paymentOffset: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 })),
        ),
      ),
      limit: ReadLimit,
    },
    success: BankReconciliation,
    error: ApiErrors,
  }).middleware(BearerAuth),
)

const SettlementHttpApi = moduleApi(SettlementHttpGroup)

export const SettlementHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  AccountNotFound: "not_found",
  AccountingLegalEntityNotFound: "not_found",
  AccountingPeriodNotOpen: "conflict",
  AllocationBeforePayment: "conflict",
  AllocationExceedsPayment: "conflict",
  AllocationMismatch: "conflict",
  AdvanceExceedsOrder: "conflict",
  CustomerLegalEntityRequired: "conflict",
  PartyRelationshipNotFound: "not_found",
  PurchaseOrderInvalidState: "conflict",
  PurchaseOrderNotFound: "not_found",
  SalesOrderInvalidState: "conflict",
  SalesOrderNotFound: "not_found",
  RefundExceedsClaim: "conflict",
  RefundMismatch: "conflict",
  AllocationReleaseRefused: "conflict",
  PaymentAlreadyAllocated: "conflict",
  PaymentReversalRefused: "conflict",
  BankLineNotFound: "not_found",
  BankLineRepeatConflict: "conflict",
  BankMatchExceedsAvailable: "conflict",
  SettlementIdInUse: "conflict",
  CashCloseInvalid: "conflict",
  CashCloseNotFound: "not_found",
  CashDayClosed: "conflict",
  CashDrawerNotConfigured: "conflict",
  LegalEntityNotFound: "not_found",
  TenantTimeZoneUnknown: "service_unavailable",
  BankMatchMismatch: "conflict",
  BankMatchNotFound: "not_found",
  BankStatementNotFound: "not_found",
  BankStatementUnbalanced: "invalid_request",
  BankFileRefused: "conflict",
  InvalidBankAccountNumber: "invalid_request",
  BillingDocumentNotFound: "not_found",
  FinancialEngineActivated: "conflict",
  InvalidBankStatement: "invalid_request",
  InvalidJournalLine: "conflict",
  InvalidWithholding: "conflict",
  JournalIdempotencyConflict: "conflict",
  MigrationSignedOff: "conflict",
  PayeeAccountRefused: "conflict",
  ApprovalRateMissing: "conflict",
  PaymentApprovalRequired: "conflict",
  PaymentNotFound: "not_found",
  PaymentRequestChanged: "conflict",
  PaymentRequestNotFound: "not_found",
  PartyTermAlreadyAssigned: "conflict",
  PaymentTermAlreadyExists: "conflict",
  PaymentTermNotFound: "not_found",
  PaymentTermPartyNotFound: "not_found",
  PostingRuleNotFound: "conflict",
  SettlementConflict: "conflict",
  BillPaymentHeld: "conflict",
  SettlementExceedsOpenAmount: "conflict",
  UnbalancedJournal: "conflict",
})

export const SettlementHttpHandlers = HttpApiBuilder.group(
  SettlementHttpApi,
  "Settlement",
  (handlers) =>
    Effect.gen(function* () {
      const settlement = yield* SettlementService
      const cashCloses = yield* CashCloseService
      const advances = yield* OrderAdvancesService
      const payeeAccounts = yield* PayeeAccountCheckService

      const paymentList = documentListOperations(yield* PaymentList)

      return handlers
        .handle("listRecordedPayments", paymentList.list)
        .handle("describeRecordedPaymentFilters", paymentList.describe)
        .handle("countRecordedPayments", paymentList.count)
        .handle("countRecordedPaymentValues", paymentList.countValues)
        .handle(
          "listCashDays",
          Effect.fn("Http.Settlement.listCashDays")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              cashCloses.list({
                principal,
                tenantId: headers["x-tenant-id"],
                legalEntityId: params.id,
              }),
            )
          }),
        )
        .handle(
          "configureCashDrawer",
          Effect.fn("Http.Settlement.configureCashDrawer")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              cashCloses.configureDrawer({
                principal,
                tenantId: headers["x-tenant-id"],
                legalEntityId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "countCash",
          Effect.fn("Http.Settlement.countCash")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              cashCloses.count({
                principal,
                tenantId: headers["x-tenant-id"],
                legalEntityId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "approveCashClose",
          Effect.fn("Http.Settlement.approveCashClose")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              cashCloses.approve({
                principal,
                tenantId: headers["x-tenant-id"],
                closeId: params.id,
              }),
            )
          }),
        )
        .handle(
          "returnCashClose",
          Effect.fn("Http.Settlement.returnCashClose")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              cashCloses.sendBack({
                principal,
                tenantId: headers["x-tenant-id"],
                closeId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "reopenCashDay",
          Effect.fn("Http.Settlement.reopenCashDay")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              cashCloses.reopen({
                principal,
                tenantId: headers["x-tenant-id"],
                closeId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "createPaymentTerm",
          Effect.fn("Http.Settlement.createPaymentTerm")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.createPaymentTerm({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "listPaymentTerms",
          Effect.fn("Http.Settlement.listPaymentTerms")(function* ({ headers }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.listPaymentTerms({ principal, tenantId: headers["x-tenant-id"] }),
            )
          }),
        )
        .handle(
          "changePaymentTerm",
          Effect.fn("Http.Settlement.changePaymentTerm")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.changePaymentTerm({
                principal,
                tenantId: headers["x-tenant-id"],
                paymentTermId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "clearPartyTerm",
          Effect.fn("Http.Settlement.clearPartyTerm")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.clearPartyTerm({
                principal,
                tenantId: headers["x-tenant-id"],
                partyId: params.id,
                side: params.side,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "assignPartyTerm",
          Effect.fn("Http.Settlement.assignPartyTerm")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement
                .assignPartyTerm({
                  principal,
                  tenantId: headers["x-tenant-id"],
                  partyId: params.id,
                  side: params.side,
                  ...payload,
                })
                .pipe(Effect.asVoid),
            )
          }),
        )
        .handle(
          "receivePayment",
          Effect.fn("Http.Settlement.receivePayment")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.receivePayment({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "makePayment",
          Effect.fn("Http.Settlement.makePayment")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.makePayment({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "requestPayment",
          Effect.fn("Http.Settlement.requestPayment")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.requestPayment({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "listPayeeAccounts",
          Effect.fn("Http.Settlement.listPayeeAccounts")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.listPayeeAccounts({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "getPaymentRequest",
          Effect.fn("Http.Settlement.getPaymentRequest")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.getPaymentRequest({
                principal,
                tenantId: headers["x-tenant-id"],
                paymentId: params.id,
              }),
            )
          }),
        )
        .handle(
          "requestOrderAdvance",
          Effect.fn("Http.Settlement.requestOrderAdvance")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              advances.requestForPurchaseOrder({
                principal,
                tenantId: headers["x-tenant-id"],
                orderId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "receiveOrderAdvance",
          Effect.fn("Http.Settlement.receiveOrderAdvance")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              advances.receiveForSalesOrder({
                principal,
                tenantId: headers["x-tenant-id"],
                orderId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "payOrderAdvance",
          Effect.fn("Http.Settlement.payOrderAdvance")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              advances.payForPurchaseOrder({
                principal,
                tenantId: headers["x-tenant-id"],
                orderId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "salesOrderAdvances",
          Effect.fn("Http.Settlement.salesOrderAdvances")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              advances.ofSalesOrder({
                principal,
                tenantId: headers["x-tenant-id"],
                orderId: params.id,
              }),
            )
          }),
        )
        .handle(
          "purchaseOrderAdvances",
          Effect.fn("Http.Settlement.purchaseOrderAdvances")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              advances.ofPurchaseOrder({
                principal,
                tenantId: headers["x-tenant-id"],
                orderId: params.id,
              }),
            )
          }),
        )
        .handle(
          "refund",
          Effect.fn("Http.Settlement.refund")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.refund({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "allocatePayment",
          Effect.fn("Http.Settlement.allocatePayment")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.allocatePayment({
                principal,
                tenantId: headers["x-tenant-id"],
                paymentId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "releaseAllocation",
          Effect.fn("Http.Settlement.releaseAllocation")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.releaseAllocation({
                principal,
                tenantId: headers["x-tenant-id"],
                paymentId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "reversePayment",
          Effect.fn("Http.Settlement.reversePayment")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.reversePayment({
                principal,
                tenantId: headers["x-tenant-id"],
                paymentId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "listPayments",
          Effect.fn("Http.Settlement.listPayments")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.listPayments({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "paymentsToOwnEntry",
          Effect.fn("Http.Settlement.paymentsToOwnEntry")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              payeeAccounts.paymentsToOwnEntry({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "agingReport",
          Effect.fn("Http.Settlement.agingReport")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.aging({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "customerStatement",
          Effect.fn("Http.Settlement.customerStatement")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.customerStatement({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "importBankStatement",
          Effect.fn("Http.Settlement.importBankStatement")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.importBankStatement({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "importBankFile",
          Effect.fn("Http.Settlement.importBankFile")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.importBankFile({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "listBankAccountNumbers",
          Effect.fn("Http.Settlement.listBankAccountNumbers")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.listBankAccountNumbers({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "recordBankAccountNumber",
          Effect.fn("Http.Settlement.recordBankAccountNumber")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.recordBankAccountNumber({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "matchBankLine",
          Effect.fn("Http.Settlement.matchBankLine")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.matchBankLine({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "reverseBankMatch",
          Effect.fn("Http.Settlement.reverseBankMatch")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.reverseBankMatch({
                principal,
                tenantId: headers["x-tenant-id"],
                matchId: params.id,
              }),
            )
          }),
        )
        .handle(
          "listBankRepeats",
          Effect.fn("Http.Settlement.listBankRepeats")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.listBankRepeats({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "decideBankRepeats",
          Effect.fn("Http.Settlement.decideBankRepeats")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.decideBankRepeats({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "bankReconciliation",
          Effect.fn("Http.Settlement.bankReconciliation")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* SettlementHttpErrors.apiEffect(
              settlement.bankReconciliation({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
    }),
)
