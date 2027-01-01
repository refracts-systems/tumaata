// HTTP adapter for this extension (ADR-0094, ADR-0197). Only the composition root imports this file.
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"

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
  AddRecallLotsInput,
  AppliedInspectionRule,
  CategoryInspectionRule,
  ClearCategoryRuleInput,
  ClearItemRuleInput,
  CloseRecallInput,
  DecideInspectionInput,
  Inspection,
  InspectionRule,
  InspectionStatus,
  OpenInspectionInput,
  OpenRecallInput,
  QualityService,
  Recall,
  RecallContact,
  RecallDetail,
  RecallService,
  RecallStatus,
  RecordRecallContactInput,
  SetCategoryRuleInput,
  SetInspectionRuleInput,
  SupplierQuality,
} from "./mod.ts"

const limit = Schema.NumberFromString.pipe(
  Schema.check(Schema.isInt()),
  Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
)

/** What a rule asks, for an item and for a category alike. */
const ruleFields = {
  onReceipt: SetInspectionRuleInput.fields.onReceipt,
  secondRelease: SetInspectionRuleInput.fields.secondRelease,
  characteristics: SetInspectionRuleInput.fields.characteristics,
  sampling: SetInspectionRuleInput.fields.sampling,
  supplierLevels: SetInspectionRuleInput.fields.supplierLevels,
  reason: SetInspectionRuleInput.fields.reason,
  reference: SetInspectionRuleInput.fields.reference,
}

export const QualityHttpGroup = HttpApiGroup.make("Quality")
  .add(
    HttpApiEndpoint.get("listInspectionRules", "/quality/inspection-rules", {
      headers: TenantHeaders,
      success: Schema.Array(InspectionRule),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("setInspectionRule", "/quality/items/:id/inspection-rule", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct(ruleFields),
      success: InspectionRule,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("getInspectionRule", "/quality/items/:id/inspection-rule", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: AppliedInspectionRule,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("clearInspectionRule", "/quality/items/:id/inspection-rule/removal", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({
        reason: ClearItemRuleInput.fields.reason,
        reference: ClearItemRuleInput.fields.reference,
      }),
      success: AppliedInspectionRule,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listCategoryInspectionRules", "/quality/category-inspection-rules", {
      headers: TenantHeaders,
      success: Schema.Array(CategoryInspectionRule),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("setCategoryInspectionRule", "/quality/category-inspection-rules", {
      headers: TenantHeaders,
      payload: Schema.Struct({
        category: SetCategoryRuleInput.fields.category,
        ...ruleFields,
      }),
      success: CategoryInspectionRule,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post(
      "clearCategoryInspectionRule",
      "/quality/category-inspection-rules/removal",
      {
        headers: TenantHeaders,
        // A category is free text, so it does not go in the path.
        payload: Schema.Struct({
          category: ClearCategoryRuleInput.fields.category,
          reason: ClearCategoryRuleInput.fields.reason,
          reference: ClearCategoryRuleInput.fields.reference,
        }),
        error: ApiErrors,
      },
    ).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listInspections", "/quality/inspections", {
      headers: TenantHeaders,
      query: {
        status: Schema.optionalKey(InspectionStatus),
        itemId: Schema.optionalKey(Uuid),
        warehouseId: Schema.optionalKey(Uuid),
        limit: Schema.optionalKey(limit),
      },
      success: Schema.Array(Inspection),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listSupplierLevels", "/quality/supplier-levels", {
      headers: TenantHeaders,
      query: { itemId: Schema.optionalKey(Uuid), supplierPartyId: Schema.optionalKey(Uuid) },
      success: Schema.Array(SupplierQuality),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("getInspection", "/quality/inspections/:id", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Inspection,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("openInspection", "/quality/inspections", {
      headers: TenantHeaders,
      payload: Schema.Struct({
        inspectionId: OpenInspectionInput.fields.inspectionId,
        warehouseId: OpenInspectionInput.fields.warehouseId,
        itemId: OpenInspectionInput.fields.itemId,
        quantity: OpenInspectionInput.fields.quantity,
        from: OpenInspectionInput.fields.from,
        identity: OpenInspectionInput.fields.identity,
        supplierPartyId: OpenInspectionInput.fields.supplierPartyId,
        reason: OpenInspectionInput.fields.reason,
      }),
      success: Inspection,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("decideInspection", "/quality/inspections/:id/decisions", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({
        checkedQuantity: DecideInspectionInput.fields.checkedQuantity,
        defectiveQuantity: DecideInspectionInput.fields.defectiveQuantity,
        findings: DecideInspectionInput.fields.findings,
        parts: DecideInspectionInput.fields.parts,
        note: DecideInspectionInput.fields.note,
      }),
      success: Inspection,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("completeInspection", "/quality/inspections/:id/complete", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: Inspection,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listRecalls", "/quality/recalls", {
      headers: TenantHeaders,
      query: { status: Schema.optionalKey(RecallStatus), limit: Schema.optionalKey(limit) },
      success: Schema.Array(Recall),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("getRecall", "/quality/recalls/:id", {
      params: { id: Uuid },
      headers: TenantHeaders,
      success: RecallDetail,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("openRecall", "/quality/recalls", {
      headers: TenantHeaders,
      payload: Schema.Struct({
        recallId: OpenRecallInput.fields.recallId,
        legalEntityId: OpenRecallInput.fields.legalEntityId,
        origin: OpenRecallInput.fields.origin,
        reference: OpenRecallInput.fields.reference,
        reason: OpenRecallInput.fields.reason,
        lots: OpenRecallInput.fields.lots,
      }),
      success: Recall,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("addRecallLots", "/quality/recalls/:id/lots", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({
        reason: AddRecallLotsInput.fields.reason,
        lots: AddRecallLotsInput.fields.lots,
      }),
      success: Recall,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("recordRecallContact", "/quality/recalls/:id/contacts", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({
        contactId: RecordRecallContactInput.fields.contactId,
        partyId: RecordRecallContactInput.fields.partyId,
        kind: RecordRecallContactInput.fields.kind,
        method: RecordRecallContactInput.fields.method,
        person: RecordRecallContactInput.fields.person,
        happenedOn: RecordRecallContactInput.fields.happenedOn,
        note: RecordRecallContactInput.fields.note,
        answers: RecordRecallContactInput.fields.answers,
      }),
      success: RecallContact,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("closeRecall", "/quality/recalls/:id/close", {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({
        note: CloseRecallInput.fields.note,
      }),
      success: RecallDetail,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )

const QualityHttpApi = moduleApi(QualityHttpGroup)

export const QualityHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  ApprovalLegalEntityMismatch: "conflict",
  ApprovalRateMissing: "conflict",
  InspectionCategoryUnknown: "not_found",
  InspectionDecisionInvalid: "conflict",
  InspectionInvalidState: "conflict",
  InspectionNotFound: "not_found",
  InspectionReleaseRequired: "conflict",
  InspectionSupplierRefused: "conflict",
  InventoryReferenceNotFound: "not_found",
  LotOnHold: "conflict",
  RecallClosed: "conflict",
  RecallContactRefused: "conflict",
  RecallNotFound: "not_found",
  RecallStillOpen: "conflict",
  SecondReleaseNotConfigured: "conflict",
  StockConditionChangeConflict: "conflict",
  StockConditionReasonUnknown: "conflict",
  StockUnavailable: "conflict",
  TrackedIdentityInvalid: "conflict",
  TrackedIdentityRequired: "conflict",
  TrackedIdentityUnavailable: "conflict",
})

export const QualityHttpHandlers = HttpApiBuilder.group(QualityHttpApi, "Quality", (handlers) =>
  Effect.gen(function* () {
    const quality = yield* QualityService
    const recalls = yield* RecallService

    /** The tenant of the request with the person who makes it. */
    const scoped = (headers: { readonly "x-tenant-id": string }) =>
      Effect.map(CurrentPrincipal, (principal) => ({
        principal,
        tenantId: headers["x-tenant-id"],
      }))

    return handlers
      .handle(
        "listInspectionRules",
        Effect.fn("Http.Quality.listInspectionRules")(function* ({ headers }) {
          return yield* QualityHttpErrors.apiEffect(quality.listRules(yield* scoped(headers)))
        }),
      )
      .handle(
        "setInspectionRule",
        Effect.fn("Http.Quality.setInspectionRule")(function* ({ headers, params, payload }) {
          return yield* QualityHttpErrors.apiEffect(
            quality.setRule({ ...(yield* scoped(headers)), itemId: params.id, ...payload }),
          )
        }),
      )
      .handle(
        "getInspectionRule",
        Effect.fn("Http.Quality.getInspectionRule")(function* ({ headers, params }) {
          return yield* QualityHttpErrors.apiEffect(
            quality.getRule({ ...(yield* scoped(headers)), itemId: params.id }),
          )
        }),
      )
      .handle(
        "clearInspectionRule",
        Effect.fn("Http.Quality.clearInspectionRule")(function* ({ headers, params, payload }) {
          return yield* QualityHttpErrors.apiEffect(
            quality.clearRule({ ...(yield* scoped(headers)), itemId: params.id, ...payload }),
          )
        }),
      )
      .handle(
        "listCategoryInspectionRules",
        Effect.fn("Http.Quality.listCategoryInspectionRules")(function* ({ headers }) {
          return yield* QualityHttpErrors.apiEffect(
            quality.listCategoryRules(yield* scoped(headers)),
          )
        }),
      )
      .handle(
        "setCategoryInspectionRule",
        Effect.fn("Http.Quality.setCategoryInspectionRule")(function* ({ headers, payload }) {
          return yield* QualityHttpErrors.apiEffect(
            quality.setCategoryRule({ ...(yield* scoped(headers)), ...payload }),
          )
        }),
      )
      .handle(
        "clearCategoryInspectionRule",
        Effect.fn("Http.Quality.clearCategoryInspectionRule")(function* ({ headers, payload }) {
          return yield* QualityHttpErrors.apiEffect(
            quality.clearCategoryRule({ ...(yield* scoped(headers)), ...payload }),
          )
        }),
      )
      .handle(
        "listInspections",
        Effect.fn("Http.Quality.listInspections")(function* ({ headers, query }) {
          return yield* QualityHttpErrors.apiEffect(
            quality.list({ ...(yield* scoped(headers)), ...query }),
          )
        }),
      )
      .handle(
        "listSupplierLevels",
        Effect.fn("Http.Quality.listSupplierLevels")(function* ({ headers, query }) {
          return yield* QualityHttpErrors.apiEffect(
            quality.listSupplierLevels({ ...(yield* scoped(headers)), ...query }),
          )
        }),
      )
      .handle(
        "getInspection",
        Effect.fn("Http.Quality.getInspection")(function* ({ headers, params }) {
          return yield* QualityHttpErrors.apiEffect(
            quality.get({ ...(yield* scoped(headers)), inspectionId: params.id }),
          )
        }),
      )
      .handle(
        "openInspection",
        Effect.fn("Http.Quality.openInspection")(function* ({ headers, payload }) {
          return yield* QualityHttpErrors.apiEffect(
            quality.open({ ...(yield* scoped(headers)), ...payload }),
          )
        }),
      )
      .handle(
        "decideInspection",
        Effect.fn("Http.Quality.decideInspection")(function* ({ headers, params, payload }) {
          return yield* QualityHttpErrors.apiEffect(
            quality.decide({
              ...(yield* scoped(headers)),
              inspectionId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "completeInspection",
        Effect.fn("Http.Quality.completeInspection")(function* ({ headers, params }) {
          return yield* QualityHttpErrors.apiEffect(
            quality.complete({ ...(yield* scoped(headers)), inspectionId: params.id }),
          )
        }),
      )
      .handle(
        "listRecalls",
        Effect.fn("Http.Quality.listRecalls")(function* ({ headers, query }) {
          return yield* QualityHttpErrors.apiEffect(
            recalls.list({ ...(yield* scoped(headers)), ...query }),
          )
        }),
      )
      .handle(
        "getRecall",
        Effect.fn("Http.Quality.getRecall")(function* ({ headers, params }) {
          return yield* QualityHttpErrors.apiEffect(
            recalls.get({ ...(yield* scoped(headers)), recallId: params.id }),
          )
        }),
      )
      .handle(
        "openRecall",
        Effect.fn("Http.Quality.openRecall")(function* ({ headers, payload }) {
          return yield* QualityHttpErrors.apiEffect(
            recalls.open({ ...(yield* scoped(headers)), ...payload }),
          )
        }),
      )
      .handle(
        "addRecallLots",
        Effect.fn("Http.Quality.addRecallLots")(function* ({ headers, params, payload }) {
          return yield* QualityHttpErrors.apiEffect(
            recalls.addLots({ ...(yield* scoped(headers)), recallId: params.id, ...payload }),
          )
        }),
      )
      .handle(
        "recordRecallContact",
        Effect.fn("Http.Quality.recordRecallContact")(function* ({ headers, params, payload }) {
          return yield* QualityHttpErrors.apiEffect(
            recalls.recordContact({ ...(yield* scoped(headers)), recallId: params.id, ...payload }),
          )
        }),
      )
      .handle(
        "closeRecall",
        Effect.fn("Http.Quality.closeRecall")(function* ({ headers, params, payload }) {
          return yield* QualityHttpErrors.apiEffect(
            recalls.close({ ...(yield* scoped(headers)), recallId: params.id, ...payload }),
          )
        }),
      )
  }),
)
