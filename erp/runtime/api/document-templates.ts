import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as Schema from "effect/Schema"

import {
  DocumentContract,
  FormDraft,
  FormEdit,
  FormFrame,
} from "../../../framework/foundation/document-template/mod.ts"
import {
  DocumentTemplate,
  DocumentTemplateImage,
  DocumentTemplateName,
  DocumentTemplateEditRefused,
  DocumentTemplateInvalid,
  DocumentTemplateService,
  DocumentTemplateSummary,
  DocumentTemplateVersion,
  DraftProblem,
  DraftSchemas,
  TemplateDocument,
  TemplateDocumentType,
  TemplateImageName,
  TemplateStarter,
} from "../../../framework/modules/document-templates/mod.ts"
import {
  ApiConflict,
  ApiErrors,
  apiErrorMapping,
  type ApiFailure,
  BaseApiErrorPolicy,
  BearerAuth,
  CurrentPrincipal,
  moduleApi,
  TenantHeaders,
  Uuid,
} from "../../../framework/modules/http/mod.ts"

const DocumentParams = { documentType: TemplateDocumentType }
const TemplateParams = { ...DocumentParams, id: Uuid }
const root = "/document-templates"

/**
 * The form templates of every document type a module released (ADR-0235). The type is part of the
 * path, and its owner's capabilities decide each request.
 */
export const DocumentTemplatesGroup = HttpApiGroup.make("DocumentTemplates").add(
  HttpApiEndpoint.get("listTemplateDocuments", root, {
    headers: TenantHeaders,
    success: Schema.Array(TemplateDocument),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getTemplateFields", `${root}/:documentType/fields`, {
    params: DocumentParams,
    headers: TenantHeaders,
    success: Schema.Struct({
      contract: DocumentContract,
      frame: FormFrame,
      starters: Schema.Array(TemplateStarter),
    }),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listDocumentTemplates", `${root}/:documentType/templates`, {
    params: DocumentParams,
    headers: TenantHeaders,
    success: Schema.Array(DocumentTemplateSummary),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createDocumentTemplate", `${root}/:documentType/templates`, {
    params: DocumentParams,
    headers: TenantHeaders,
    payload: Schema.Struct({ name: DocumentTemplateName, draft: FormDraft }),
    success: DocumentTemplate.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getDocumentTemplate", `${root}/:documentType/templates/:id`, {
    params: TemplateParams,
    headers: TenantHeaders,
    success: DocumentTemplate,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("saveDocumentTemplate", `${root}/:documentType/templates/:id`, {
    params: TemplateParams,
    headers: TenantHeaders,
    payload: Schema.Struct({
      expectedRevision: DocumentTemplateSummary.fields.revision,
      name: DocumentTemplateName,
      draft: FormDraft,
    }),
    success: DocumentTemplate,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("developDocumentTemplate", `${root}/:documentType/templates/:id/advanced`, {
    params: TemplateParams,
    headers: TenantHeaders,
    payload: Schema.Struct({
      expectedRevision: DocumentTemplateSummary.fields.revision,
      name: DocumentTemplateName,
    }),
    success: DocumentTemplate.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("editDocumentTemplate", `${root}/:documentType/templates/:id/edits`, {
    params: TemplateParams,
    headers: TenantHeaders,
    payload: Schema.Struct({
      expectedRevision: DocumentTemplateSummary.fields.revision,
      edits: Schema.Array(FormEdit).check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    }),
    success: Schema.Struct({ template: DocumentTemplate, problems: Schema.Array(DraftProblem) }),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getTemplateSchemas", `${root}/:documentType/schema`, {
    params: DocumentParams,
    headers: TenantHeaders,
    success: DraftSchemas,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("checkTemplateDraft", `${root}/:documentType/check`, {
    params: DocumentParams,
    headers: TenantHeaders,
    payload: Schema.Struct({ draft: Schema.Json }),
    success: Schema.Struct({ problems: Schema.Array(DraftProblem) }),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.delete("archiveDocumentTemplate", `${root}/:documentType/templates/:id`, {
    params: TemplateParams,
    headers: TenantHeaders,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("publishDocumentTemplate", `${root}/:documentType/templates/:id/versions`, {
    params: TemplateParams,
    headers: TenantHeaders,
    payload: Schema.Struct({ expectedRevision: DocumentTemplateSummary.fields.revision }),
    success: DocumentTemplateVersion.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getDocumentTemplateVersion", `${root}/:documentType/versions/:id`, {
    params: TemplateParams,
    headers: TenantHeaders,
    success: DocumentTemplateVersion,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listTemplateImages", `${root}/:documentType/images`, {
    params: DocumentParams,
    headers: TenantHeaders,
    success: Schema.Array(DocumentTemplateImage),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("addTemplateImage", `${root}/:documentType/images`, {
    params: DocumentParams,
    headers: TenantHeaders,
    payload: Schema.Struct({ label: DocumentTemplateName, content: Schema.Uint8ArrayFromBase64 }),
    success: DocumentTemplateImage.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getTemplateImage", `${root}/:documentType/images/:name`, {
    params: { ...DocumentParams, name: TemplateImageName },
    headers: TenantHeaders,
    success: Schema.Struct({ content: Schema.Uint8ArrayFromBase64 }),
    error: ApiErrors,
  }).middleware(BearerAuth),
)

const policy = {
  ...BaseApiErrorPolicy,
  DocumentTemplateEditRefused: "conflict",
  DocumentTemplateImageNotFound: "not_found",
  DocumentTemplateImageRefused: "conflict",
  DocumentTemplateInvalid: "conflict",
  DocumentTemplateLevelFixed: "conflict",
  DocumentTemplateNameTaken: "conflict",
  DocumentTemplateNotFound: "not_found",
  DocumentTemplateRevisionConflict: "conflict",
  DocumentTemplateTypeNotReleased: "not_found",
} as const

const { toApiError } = apiErrorMapping(policy)

type Failure =
  | DocumentTemplateEditRefused
  | DocumentTemplateInvalid
  | ApiFailure<Omit<typeof policy, "DocumentTemplateEditRefused" | "DocumentTemplateInvalid">>

/** A refused form says what is wrong and in which part, so that its writer can mend it. */
const apiError = (error: Failure) => {
  if (error instanceof DocumentTemplateInvalid) {
    return new ApiConflict({ code: error._tag, problems: error.problems })
  }

  if (error instanceof DocumentTemplateEditRefused) {
    const { kind, node, detail } = error

    return new ApiConflict({ code: error._tag, problems: [{ kind, node, detail }] })
  }

  return toApiError(error)
}

const apiEffect = <A, E extends Failure, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.mapError(effect, apiError)

interface Request {
  readonly headers: { readonly "x-tenant-id": string }
  readonly params: { readonly documentType: string }
}

const scopeOf = ({ headers, params }: Request) =>
  Effect.map(CurrentPrincipal, (principal) => ({
    principal,
    tenantId: headers["x-tenant-id"],
    documentType: params.documentType,
  }))

const templateOf = (
  request: Request & { readonly params: { readonly documentType: string; readonly id: string } },
) => Effect.map(scopeOf(request), (scope) => ({ ...scope, templateId: request.params.id }))

const DocumentTemplatesApi = moduleApi(DocumentTemplatesGroup)

export const DocumentTemplateHandlers = HttpApiBuilder.group(
  DocumentTemplatesApi,
  "DocumentTemplates",
  (handlers) =>
    Effect.gen(function* () {
      const templates = yield* DocumentTemplateService

      return handlers
        .handle("listTemplateDocuments", ({ headers }) =>
          CurrentPrincipal.pipe(
            Effect.flatMap((principal) =>
              templates.documents({ principal, tenantId: headers["x-tenant-id"] }),
            ),
            apiEffect,
          ),
        )
        .handle("getTemplateFields", (request) =>
          scopeOf(request).pipe(Effect.flatMap(templates.fields), apiEffect),
        )
        .handle("listDocumentTemplates", (request) =>
          scopeOf(request).pipe(Effect.flatMap(templates.list), apiEffect),
        )
        .handle("createDocumentTemplate", (request) =>
          scopeOf(request).pipe(
            Effect.flatMap((scope) => templates.create({ ...scope, ...request.payload })),
            apiEffect,
          ),
        )
        .handle("getDocumentTemplate", (request) =>
          templateOf(request).pipe(Effect.flatMap(templates.get), apiEffect),
        )
        .handle("saveDocumentTemplate", (request) =>
          templateOf(request).pipe(
            Effect.flatMap((template) => templates.saveDraft({ ...template, ...request.payload })),
            apiEffect,
          ),
        )
        .handle("developDocumentTemplate", (request) =>
          templateOf(request).pipe(
            Effect.flatMap((template) => templates.develop({ ...template, ...request.payload })),
            apiEffect,
          ),
        )
        .handle("editDocumentTemplate", (request) =>
          templateOf(request).pipe(
            Effect.flatMap((template) => templates.editDraft({ ...template, ...request.payload })),
            apiEffect,
          ),
        )
        .handle("getTemplateSchemas", (request) =>
          scopeOf(request).pipe(Effect.flatMap(templates.schemas), apiEffect),
        )
        .handle("checkTemplateDraft", (request) =>
          scopeOf(request).pipe(
            Effect.flatMap((scope) => templates.check({ ...scope, ...request.payload })),
            Effect.map((problems) => ({ problems })),
            apiEffect,
          ),
        )
        .handle("archiveDocumentTemplate", (request) =>
          templateOf(request).pipe(Effect.flatMap(templates.archive), apiEffect),
        )
        .handle("publishDocumentTemplate", (request) =>
          templateOf(request).pipe(
            Effect.flatMap((template) => templates.publish({ ...template, ...request.payload })),
            apiEffect,
          ),
        )
        .handle("getDocumentTemplateVersion", (request) =>
          scopeOf(request).pipe(
            Effect.flatMap((scope) =>
              templates.version({ ...scope, versionId: request.params.id }),
            ),
            apiEffect,
          ),
        )
        .handle("listTemplateImages", (request) =>
          scopeOf(request).pipe(Effect.flatMap(templates.listImages), apiEffect),
        )
        .handle("addTemplateImage", (request) =>
          scopeOf(request).pipe(
            Effect.flatMap((scope) => templates.addImage({ ...scope, ...request.payload })),
            apiEffect,
          ),
        )
        .handle("getTemplateImage", (request) =>
          scopeOf(request).pipe(
            Effect.flatMap((scope) => templates.image({ ...scope, name: request.params.name })),
            Effect.map((content) => ({ content })),
            apiEffect,
          ),
        )
    }),
)
