import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as Schema from "effect/Schema"

import {
  DocumentContract,
  FormTemplate,
} from "../../../framework/foundation/document-template/mod.ts"
import {
  DocumentTemplate,
  DocumentTemplateImage,
  DocumentTemplateName,
  DocumentTemplateService,
  DocumentTemplateSummary,
  DocumentTemplateVersion,
  TemplateDocument,
  TemplateDocumentType,
  TemplateImageName,
  TemplateStarter,
} from "../../../framework/modules/document-templates/mod.ts"
import {
  ApiErrors,
  apiErrorMapping,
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
    payload: Schema.Struct({ name: DocumentTemplateName, draft: FormTemplate }),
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
      draft: FormTemplate,
    }),
    success: DocumentTemplate,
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

const { apiEffect } = apiErrorMapping({
  ...BaseApiErrorPolicy,
  DocumentTemplateImageNotFound: "not_found",
  DocumentTemplateImageRefused: "conflict",
  DocumentTemplateInvalid: "conflict",
  DocumentTemplateNameTaken: "conflict",
  DocumentTemplateNotFound: "not_found",
  DocumentTemplateRevisionConflict: "conflict",
  DocumentTemplateTypeNotReleased: "not_found",
})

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
