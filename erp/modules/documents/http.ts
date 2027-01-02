// HTTP adapter for this module (ADR-0094). Only the composition root imports this file.
import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"

import * as Schema from "effect/Schema"

import { TrimmedText } from "../../../framework/foundation/mod.ts"
import {
  ApiErrors,
  BaseApiErrorPolicy,
  BearerAuth,
  ForPeople,
  CurrentPrincipal,
  TenantHeaders,
  Uuid,
  apiErrorMapping,
  moduleApi,
} from "../../../framework/modules/http/mod.ts"
import {
  Correspondents,
  CorrespondentsInput,
  CustomerPosition,
  CustomerPositionInput,
  DocumentChain,
  DocumentReference,
  DocumentSearch,
  DocumentsService,
  FlowEntryType,
  LotTrace,
  Lookup,
  ObjectKind,
  ObjectTypes,
  PayableStage,
  Pipeline,
  ReceivableStage,
  Search,
  SearchInput,
  StageDocuments,
  ReferencesInput,
  SerialTrace,
} from "./mod.ts"

const StageQuery = {
  legalEntityId: Uuid,
  limit: Schema.optionalKey(
    Schema.NumberFromString.pipe(
      Schema.check(Schema.isInt()),
      Schema.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
    ),
  ),
}

export const DocumentsHttpGroup = HttpApiGroup.make("Documents")
  .add(
    HttpApiEndpoint.get("documentChain", "/documents/chain", {
      headers: TenantHeaders,
      query: { documentType: FlowEntryType, documentId: Uuid },
      success: DocumentChain,
      error: ApiErrors,
    })
      .middleware(BearerAuth)
      .annotate(ForPeople, true),
  )
  .add(
    HttpApiEndpoint.get("documentLookup", "/documents/lookup", {
      headers: TenantHeaders,
      query: { number: TrimmedText(64) },
      success: Lookup,
      error: ApiErrors,
    })
      .middleware(BearerAuth)
      .annotate(ForPeople, true),
  )
  .add(
    HttpApiEndpoint.get("searchDocuments", "/documents/search", {
      headers: TenantHeaders,
      query: { legalEntityId: Uuid, text: SearchInput.fields.text },
      success: Search,
      error: ApiErrors,
    })
      .middleware(BearerAuth)
      .annotate(ForPeople, true),
  )
  .add(
    HttpApiEndpoint.get("correspondents", "/documents/correspondents", {
      headers: TenantHeaders,
      query: { email: CorrespondentsInput.fields.email },
      success: Correspondents,
      error: ApiErrors,
    })
      .middleware(BearerAuth)
      .annotate(ForPeople, true),
  )
  .add(
    HttpApiEndpoint.get("documentSerial", "/documents/serial", {
      headers: TenantHeaders,
      query: { serial: TrimmedText(64) },
      success: Schema.Array(SerialTrace),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("documentLot", "/documents/lot", {
      headers: TenantHeaders,
      query: { itemId: Uuid, code: TrimmedText(64) },
      success: Schema.NullOr(LotTrace),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("customerPosition", "/documents/customers/:id/position", {
      params: { id: Uuid },
      headers: TenantHeaders,
      query: {
        legalEntityId: Uuid,
        /** Today when omitted. */
        asOf: Schema.optionalKey(CustomerPositionInput.fields.asOf),
      },
      success: CustomerPosition,
      error: ApiErrors,
    })
      .middleware(BearerAuth)
      .annotate(ForPeople, true),
  )
  .add(
    HttpApiEndpoint.get("documentPipeline", "/documents/pipeline", {
      headers: TenantHeaders,
      query: { legalEntityId: Uuid },
      success: Pipeline,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("receivableStage", "/documents/pipeline/receivable/:stage", {
      params: { stage: ReceivableStage },
      headers: TenantHeaders,
      query: StageQuery,
      success: StageDocuments,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("payableStage", "/documents/pipeline/payable/:stage", {
      params: { stage: PayableStage },
      headers: TenantHeaders,
      query: StageQuery,
      success: StageDocuments,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    // A read: the references go in the body because a list asks for up to 100 at once.
    HttpApiEndpoint.post("documentReferences", "/documents/references", {
      headers: TenantHeaders,
      payload: Schema.Struct({ references: ReferencesInput.fields.references }),
      success: Schema.Array(DocumentReference),
      error: ApiErrors,
    })
      .middleware(BearerAuth)
      .annotate(ForPeople, true),
  )
  .add(
    // The same for every tenant: what this build of tumaata has (ADR-0313).
    HttpApiEndpoint.get("objectTypes", "/documents/object-types", {
      success: Schema.Array(ObjectKind),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )

const DocumentsHttpApi = moduleApi(DocumentsHttpGroup)

export const DocumentsHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  DocumentNotFound: "not_found",
  CustomerNotFound: "not_found",
})

export const DocumentsHttpHandlers = HttpApiBuilder.group(
  DocumentsHttpApi,
  "Documents",
  (handlers) =>
    Effect.gen(function* () {
      const documents = yield* DocumentsService
      const everywhere = yield* DocumentSearch
      const kinds = yield* ObjectTypes

      return handlers
        .handle(
          "documentChain",
          Effect.fn("Http.Documents.documentChain")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* DocumentsHttpErrors.apiEffect(
              documents.chain({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "documentLookup",
          Effect.fn("Http.Documents.documentLookup")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* DocumentsHttpErrors.apiEffect(
              documents.lookup({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "searchDocuments",
          Effect.fn("Http.Documents.searchDocuments")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* DocumentsHttpErrors.apiEffect(
              everywhere.search({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "correspondents",
          Effect.fn("Http.Documents.correspondents")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* DocumentsHttpErrors.apiEffect(
              documents.correspondents({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "documentSerial",
          Effect.fn("Http.Documents.documentSerial")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* DocumentsHttpErrors.apiEffect(
              documents.serialLookup({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "documentLot",
          Effect.fn("Http.Documents.documentLot")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* DocumentsHttpErrors.apiEffect(
              documents.lotTrace({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "receivableStage",
          Effect.fn("Http.Documents.receivableStage")(function* ({ headers, params, query }) {
            const principal = yield* CurrentPrincipal

            return yield* DocumentsHttpErrors.apiEffect(
              documents.stageDocuments({
                principal,
                tenantId: headers["x-tenant-id"],
                at: { side: "receivable", stage: params.stage },
                ...query,
              }),
            )
          }),
        )
        .handle(
          "payableStage",
          Effect.fn("Http.Documents.payableStage")(function* ({ headers, params, query }) {
            const principal = yield* CurrentPrincipal

            return yield* DocumentsHttpErrors.apiEffect(
              documents.stageDocuments({
                principal,
                tenantId: headers["x-tenant-id"],
                at: { side: "payable", stage: params.stage },
                ...query,
              }),
            )
          }),
        )
        .handle(
          "customerPosition",
          Effect.fn("Http.Documents.customerPosition")(function* ({ headers, params, query }) {
            const principal = yield* CurrentPrincipal

            return yield* DocumentsHttpErrors.apiEffect(
              documents.customerPosition({
                principal,
                tenantId: headers["x-tenant-id"],
                customerId: params.id,
                legalEntityId: query.legalEntityId,
                asOf: query.asOf ?? new Date().toISOString().slice(0, 10),
              }),
            )
          }),
        )
        .handle(
          "documentPipeline",
          Effect.fn("Http.Documents.documentPipeline")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal

            return yield* DocumentsHttpErrors.apiEffect(
              documents.pipeline({ principal, tenantId: headers["x-tenant-id"], ...query }),
            )
          }),
        )
        .handle(
          "documentReferences",
          Effect.fn("Http.Documents.documentReferences")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* DocumentsHttpErrors.apiEffect(
              documents.references({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle("objectTypes", () => Effect.succeed(kinds))
    }),
)
