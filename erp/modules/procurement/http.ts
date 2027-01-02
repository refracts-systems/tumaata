// HTTP adapter for this module (ADR-0094). Only the composition root imports this file.
import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as Schema from "effect/Schema"
import * as Option from "effect/Option"

import {
  CalendarDate,
  ConsistencyToken,
  CurrentConsistencyToken,
  FinancialMajorAmount,
  PositiveQuantity,
  PostgresReadYourWrites,
  PunctualityPeriod,
} from "../../../framework/foundation/mod.ts"
import {
  ApiErrors as errors,
  BaseApiErrorPolicy,
  BearerAuth,
  ForPeople,
  BoundedArray,
  ConsistencyHeaders as consistencyHeaders,
  CurrentPrincipal,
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
  printLayoutEndpoints,
  PrintLayoutErrorPolicy,
  printLayoutOperations,
} from "../../../framework/modules/print-layouts/mod.ts"
import {
  GoodsReceipt,
  ChangedPurchaseDraft,
  ChangePurchaseDraftInput,
  DraftedPurchaseOrder,
  DraftPurchaseOrderInput,
  PurchaseDraft,
  PrintedPurchaseOrder,
  PricedPurchaseOrder,
  ProcurementService,
  PurchaseCurrency,
  PurchaseDocumentService,
  PurchaseOrderLayout,
  ReturnToSupplierInput,
  ArrivalPunctuality,
  DueArrival,
  PurchaseDates,
  ClosePurchaseRestInput,
  PurchaseMatching,
  RecordPurchaseDateInput,
  OrdersReceipt,
  PurchaseStockDocument,
  ReceiveOrdersInput,
  PurchaseOrder,
  PurchaseOrderLine,
  PurchaseOrderStatus,
  SupplierAccount,
  SupplierPrice,
  PurchaseLists,
  PurchaseOrderPage,
  ReceiptPage,
  PurchaseReturnPage,
} from "./mod.ts"

const CreatedSupplierAccount = SupplierAccount.pipe(HttpApiSchema.status(201))

const CreatedPurchaseOrder = HttpApiSchema.WithHeaders(
  PurchaseOrder.pipe(HttpApiSchema.status(201)),
  { "x-tumaata-consistency-token": Schema.optionalKey(ConsistencyToken) },
)

const CreatedPricedPurchaseOrder = DraftedPurchaseOrder.pipe(HttpApiSchema.status(201))
const CreatedOrdersReceipt = OrdersReceipt.pipe(HttpApiSchema.status(201))

const CreatedPurchaseStockDocument = PurchaseStockDocument.pipe(HttpApiSchema.status(201))

const DocumentLines = BoundedArray(
  Schema.Struct({ purchaseOrderLineId: Uuid, quantity: PositiveQuantity }),
).check(Schema.isMinLength(1))

export const ProcurementHttpGroup = HttpApiGroup.make("Procurement").add(
  ...documentListEndpoints(
    { one: "PurchaseReturn", many: "PurchaseReturns", page: PurchaseReturnPage },
    "/procurement/return-list",
  ),
  ...documentListEndpoints(
    { one: "PurchaseOrder", many: "PurchaseOrderDocuments", page: PurchaseOrderPage },
    "/procurement/purchase-order-list",
  ),
  ...documentListEndpoints(
    { one: "Receipt", many: "Receipts", page: ReceiptPage },
    "/procurement/receipt-list",
  ),
  HttpApiEndpoint.get("listSupplierAccounts", "/procurement/supplier-accounts", {
    headers: tenantHeaders,
    query: {
      search: Schema.optionalKey(ShortString),
      relationshipId: Schema.optionalKey(Uuid),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(SupplierAccount),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("createSupplierAccount", "/procurement/supplier-accounts", {
    headers: tenantHeaders,
    payload: Schema.Struct({ supplierRelationshipId: Uuid }),
    success: CreatedSupplierAccount,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listPurchaseOrders", "/procurement/purchase-orders", {
    headers: tenantHeaders,
    query: {
      supplierAccountId: Schema.optionalKey(Uuid),
      status: Schema.optionalKey(PurchaseOrderStatus),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(PurchaseOrder),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("createPurchaseOrder", "/procurement/purchase-orders", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      supplierAccountId: Uuid,
      currency: PurchaseCurrency,
      lines: BoundedArray(PurchaseOrderLine).check(Schema.isMinLength(1)),
    }),
    success: CreatedPurchaseOrder,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("getPurchaseOrder", "/procurement/purchase-orders/:id", {
    params: { id: Uuid },
    headers: consistencyHeaders,
    success: PurchaseOrder,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("confirmPurchaseOrder", "/procurement/purchase-orders/:id/confirm", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ idempotencyKey: ShortString }),
    success: PurchaseOrder,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("cancelPurchaseOrder", "/procurement/purchase-orders/:id/cancel", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: PurchaseOrder,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listPurchaseReceipts", "/procurement/purchase-orders/:id/receipts", {
    params: { id: Uuid },
    headers: tenantHeaders,
    query: {
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(GoodsReceipt),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listSupplierPrices", "/procurement/supplier-prices", {
    headers: tenantHeaders,
    query: { supplierAccountId: Uuid },
    success: Schema.Array(SupplierPrice),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("setSupplierPrice", "/procurement/supplier-prices", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      supplierAccountId: Uuid,
      productId: Uuid,
      unitPrice: FinancialMajorAmount,
      currency: PurchaseCurrency,
    }),
    success: SupplierPrice,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("draftPurchaseOrder", "/procurement/purchase-order-drafts", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      purchaseOrderId: DraftPurchaseOrderInput.fields.purchaseOrderId,
      supplierAccountId: Uuid,
      currency: PurchaseCurrency,
      lines: DraftPurchaseOrderInput.fields.lines,
    }),
    success: CreatedPricedPurchaseOrder,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getPurchaseDraft", "/procurement/purchase-orders/:id/draft", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: PurchaseDraft,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("changePurchaseDraft", "/procurement/purchase-orders/:id/draft", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      revision: ChangePurchaseDraftInput.fields.revision,
      currency: PurchaseCurrency,
      lines: ChangePurchaseDraftInput.fields.lines,
    }),
    success: ChangedPurchaseDraft,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("closePurchaseRest", "/procurement/purchase-orders/:id/close-rest", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      purchaseOrderLineIds: ClosePurchaseRestInput.fields.purchaseOrderLineIds,
      reason: ClosePurchaseRestInput.fields.reason,
    }),
    success: PurchaseMatching,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("recordPurchaseDate", "/procurement/purchase-orders/:id/dates", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      kind: RecordPurchaseDateInput.fields.kind,
      dueOn: CalendarDate,
      purchaseOrderLineIds: RecordPurchaseDateInput.fields.purchaseOrderLineIds,
      reason: RecordPurchaseDateInput.fields.reason,
    }),
    success: PurchaseDates,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("getPurchaseDates", "/procurement/purchase-orders/:id/dates", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: PurchaseDates,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.get("getArrivalPunctuality", "/procurement/punctuality", {
    headers: tenantHeaders,
    query: { legalEntityId: Uuid, ...PunctualityPeriod },
    success: ArrivalPunctuality,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listDueArrivals", "/procurement/due-arrivals", {
    headers: tenantHeaders,
    query: { legalEntityId: Uuid, until: CalendarDate },
    success: Schema.Array(DueArrival),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(ForPeople, true),
  HttpApiEndpoint.post("requestPurchaseApproval", "/procurement/purchase-orders/:id/approval", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: PricedPurchaseOrder,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("setPurchaseOrderCurrency", "/procurement/purchase-orders/:id/currency", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ currency: PurchaseCurrency }),
    success: PurchaseMatching,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("releasePurchaseOrder", "/procurement/purchase-orders/:id/release", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ idempotencyKey: ShortString }),
    success: PurchaseMatching,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getPurchaseMatching", "/procurement/purchase-orders/:id/matching", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: PurchaseMatching,
    error: errors,
  }).middleware(BearerAuth),
  // A POST, because an unofficial copy is recorded with who made it.
  HttpApiEndpoint.post("printPurchaseOrder", "/procurement/purchase-orders/:id/print", {
    params: { id: Uuid },
    headers: tenantHeaders,
    query: { layoutId: Schema.optionalKey(Uuid) },
    success: PrintedPurchaseOrder,
    error: errors,
  }).middleware(BearerAuth),
  ...printLayoutEndpoints("PurchaseOrder", "/procurement/print-layouts/purchase-order"),
  HttpApiEndpoint.post("receiveValued", "/procurement/purchase-orders/:id/valued-receipts", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      receiptId: Schema.optionalKey(Uuid),
      warehouseId: Uuid,
      receiptDate: CalendarDate,
      lines: DocumentLines,
    }),
    success: CreatedPurchaseStockDocument,
    error: errors,
  }).middleware(BearerAuth),
  // One truck that brings goods of several orders of one supplier (PRC-VRCPT-2).
  HttpApiEndpoint.post("receiveOrders", "/procurement/combined-receipts", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      receiptId: Schema.optionalKey(Uuid),
      warehouseId: Uuid,
      receiptDate: CalendarDate,
      orders: ReceiveOrdersInput.fields.orders,
    }),
    success: CreatedOrdersReceipt,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("returnToSupplier", "/procurement/purchase-orders/:id/returns", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      returnId: Schema.optionalKey(Uuid),
      warehouseId: Uuid,
      returnDate: CalendarDate,
      lines: ReturnToSupplierInput.fields.lines,
    }),
    success: CreatedPurchaseStockDocument,
    error: errors,
  }).middleware(BearerAuth),
)

const ProcurementHttpApi = moduleApi(ProcurementHttpGroup)

export const ProcurementHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  ...PrintLayoutErrorPolicy,
  InventoryReferenceNotFound: "not_found",
  LegalEntityNotFound: "not_found",
  PartyRelationshipNotFound: "not_found",
  ProductInactive: "conflict",
  PurchaseDateReasonRequired: "conflict",
  PurchaseNothingReceived: "conflict",
  PurchaseOrderLineNotFound: "not_found",
  ProductNotFound: "not_found",
  ApprovalLegalEntityMismatch: "conflict",
  ApprovalRateMissing: "conflict",
  PurchaseOrderApprovalRequired: "conflict",
  PurchaseReturnExceedsReceipt: "conflict",
  PurchaseDocumentIdInUse: "conflict",
  PurchaseDraftChanged: "conflict",
  PurchaseLineHasDates: "conflict",
  ReceiptOrdersOfOneSupplier: "conflict",
  StockUnavailable: "conflict",
  TrackedIdentityInvalid: "conflict",
  TrackedIdentityRequired: "conflict",
  TrackedIdentityUnavailable: "conflict",
  LotExpired: "conflict",
  LotRetestDue: "conflict",
  StockDayClosed: "conflict",
  ItemTrackingLocked: "conflict",
  StockValuationUnavailable: "conflict",
  SupplierPriceNotFound: "not_found",
  AccountNotFound: "not_found",
  AccountingLegalEntityNotFound: "not_found",
  AccountingPeriodNotOpen: "conflict",
  DocumentCurrencyMismatch: "conflict",
  FinancialEngineActivated: "conflict",
  InvalidJournalLine: "conflict",
  JournalIdempotencyConflict: "conflict",
  MigrationSignedOff: "conflict",
  PostingRuleNotFound: "conflict",
  UnbalancedJournal: "conflict",
  PurchaseOrderConfirmationIdempotencyConflict: "conflict",
  PurchaseOrderCurrencyRequired: "conflict",
  PurchaseOrderHasReceipts: "conflict",
  PurchaseOrderInvalidState: "conflict",
  PurchaseOrderNotFound: "not_found",
  PurchaseReceiptIdempotencyConflict: "conflict",
  PurchaseReceiptInventoryReferenceNotFound: "not_found",
  PurchaseReceiptLineDuplicate: "conflict",
  PurchaseReceiptLineNotFound: "not_found",
  PurchaseReceiptQuantityExceeded: "conflict",
  PurchaseReceiptWarehouseLegalEntityMismatch: "conflict",
  SupplierAccountAlreadyExists: "conflict",
  SupplierAccountNotFound: "not_found",
  SupplierPriceCurrencyMismatch: "conflict",
  TaxCodeNotFound: "not_found",
  SupplierRelationshipNotEligible: "conflict",
})

const coreApiEffect = ProcurementHttpErrors.apiEffect

export const ProcurementHttpHandlers = HttpApiBuilder.group(
  ProcurementHttpApi,
  "Procurement",
  (handlers) =>
    Effect.gen(function* () {
      const procurement = yield* ProcurementService
      const documents = yield* PurchaseDocumentService
      const layouts = printLayoutOperations(yield* PurchaseOrderLayout)
      const readYourWrites = yield* Effect.serviceOption(PostgresReadYourWrites)

      const lists = yield* PurchaseLists
      const orderList = documentListOperations(lists.orders)
      const receiptList = documentListOperations(lists.receipts)

      const returnList = documentListOperations(lists.returns)

      return handlers
        .handle("listPurchaseReturns", returnList.list)
        .handle("describePurchaseReturnFilters", returnList.describe)
        .handle("countPurchaseReturns", returnList.count)
        .handle("countPurchaseReturnValues", returnList.countValues)
        .handle("listPurchaseOrderDocuments", orderList.list)
        .handle("describePurchaseOrderFilters", orderList.describe)
        .handle("countPurchaseOrderDocuments", orderList.count)
        .handle("countPurchaseOrderValues", orderList.countValues)
        .handle("listReceipts", receiptList.list)
        .handle("describeReceiptFilters", receiptList.describe)
        .handle("countReceipts", receiptList.count)
        .handle("countReceiptValues", receiptList.countValues)
        .handle(
          "listSupplierAccounts",
          Effect.fn("Http.Procurement.listSupplierAccounts")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              procurement.listSupplierAccounts({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "createSupplierAccount",
          Effect.fn("Http.Procurement.createSupplierAccount")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              procurement.createSupplierAccount({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "listPurchaseOrders",
          Effect.fn("Http.Procurement.listPurchaseOrders")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              procurement.listPurchaseOrders({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "createPurchaseOrder",
          Effect.fn("Http.Procurement.createPurchaseOrder")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            const order = yield* coreApiEffect(
              procurement.createPurchaseOrder({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )

            // ponytail: best-effort post-commit token capture; create has no idempotency key, so a
            // capture outage must not turn a committed success into a retryable failure.
            const token = Option.isSome(readYourWrites)
              ? yield* readYourWrites.value
                  .capture(headers["x-tenant-id"])
                  .pipe(Effect.catch(() => Effect.succeed(undefined)))
              : undefined

            return HttpApiSchema.withHeaders({
              body: order,
              headers: { "x-tumaata-consistency-token": token },
            })
          }),
        )
        .handle(
          "getPurchaseOrder",
          Effect.fn("Http.Procurement.getPurchaseOrder")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              procurement.getPurchaseOrder({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
              }),
            ).pipe(
              Effect.provideService(
                CurrentConsistencyToken,
                headers["x-tumaata-consistency-token"],
              ),
            )
          }),
        )
        .handle(
          "confirmPurchaseOrder",
          Effect.fn("Http.Procurement.confirmPurchaseOrder")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              procurement.confirmPurchaseOrder({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "cancelPurchaseOrder",
          Effect.fn("Http.Procurement.cancelPurchaseOrder")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              procurement.cancelPurchaseOrder({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
              }),
            )
          }),
        )
        .handle(
          "listPurchaseReceipts",
          Effect.fn("Http.Procurement.listPurchaseReceipts")(function* ({
            headers,
            params,
            query,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              procurement.listPurchaseReceipts({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
                ...query,
              }),
            )
          }),
        )
        .handle(
          "listSupplierPrices",
          Effect.fn("Http.Procurement.listSupplierPrices")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.listSupplierPrices({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "setSupplierPrice",
          Effect.fn("Http.Procurement.setSupplierPrice")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.setSupplierPrice({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "draftPurchaseOrder",
          Effect.fn("Http.Procurement.draftPurchaseOrder")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.draftPurchaseOrder({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "getPurchaseDraft",
          Effect.fn("Http.Procurement.getPurchaseDraft")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal
            const tenantId = headers["x-tenant-id"]

            return yield* coreApiEffect(
              documents.getPurchaseDraft({ principal, tenantId, purchaseOrderId: params.id }),
            )
          }),
        )
        .handle(
          "changePurchaseDraft",
          Effect.fn("Http.Procurement.changePurchaseDraft")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal
            const tenantId = headers["x-tenant-id"]

            return yield* coreApiEffect(
              documents.changePurchaseDraft({
                principal,
                tenantId,
                purchaseOrderId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "closePurchaseRest",
          Effect.fn("Http.Procurement.closePurchaseRest")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.closePurchaseRest({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "recordPurchaseDate",
          Effect.fn("Http.Procurement.recordPurchaseDate")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.recordPurchaseDate({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "getPurchaseDates",
          Effect.fn("Http.Procurement.getPurchaseDates")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.getPurchaseDates({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
              }),
            )
          }),
        )
        .handle(
          "getArrivalPunctuality",
          Effect.fn("Http.Procurement.getArrivalPunctuality")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.arrivalPunctuality({
                principal,
                tenantId: headers["x-tenant-id"],
                ...query,
              }),
            )
          }),
        )
        .handle(
          "listDueArrivals",
          Effect.fn("Http.Procurement.listDueArrivals")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.listDueArrivals({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "requestPurchaseApproval",
          Effect.fn("Http.Procurement.requestPurchaseApproval")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.requestPurchaseApproval({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
              }),
            )
          }),
        )
        .handle(
          "setPurchaseOrderCurrency",
          Effect.fn("Http.Procurement.setPurchaseOrderCurrency")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.setPurchaseOrderCurrency({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "releasePurchaseOrder",
          Effect.fn("Http.Procurement.releasePurchaseOrder")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.releasePurchaseOrder({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "getPurchaseMatching",
          Effect.fn("Http.Procurement.getPurchaseMatching")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.getMatching({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
              }),
            )
          }),
        )
        .handle(
          "printPurchaseOrder",
          Effect.fn("Http.Procurement.printPurchaseOrder")(function* ({ headers, params, query }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.printPurchaseOrder({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
                ...query,
              }),
            )
          }),
        )
        .handle("getPurchaseOrderPrintLayout", (request) => coreApiEffect(layouts.get(request)))
        .handle("createPurchaseOrderPrintLayout", (request) =>
          coreApiEffect(layouts.create(request)),
        )
        .handle("updatePurchaseOrderPrintLayout", (request) =>
          coreApiEffect(layouts.update(request)),
        )
        .handle("removePurchaseOrderPrintLayout", (request) =>
          coreApiEffect(layouts.remove(request)),
        )
        .handle("savePurchaseOrderPrintLayout", (request) => coreApiEffect(layouts.save(request)))
        .handle(
          "receiveValued",
          Effect.fn("Http.Procurement.receiveValued")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.receiveValued({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "receiveOrders",
          Effect.fn("Http.Procurement.receiveOrders")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.receiveOrders({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "returnToSupplier",
          Effect.fn("Http.Procurement.returnToSupplier")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              documents.returnToSupplier({
                principal,
                tenantId: headers["x-tenant-id"],
                purchaseOrderId: params.id,
                ...payload,
              }),
            )
          }),
        )
    }),
)
