import { type RequestFailure } from "../../shared/api.ts"
import type { AccountingConfiguration } from "../../shared/contracts/generated/accounting.ts"
import { type ApiScope, runRequest } from "../../shared/runtime.ts"
import { createServerQuery } from "../../shared/server-query.ts"
import {
  getPrintLayouts,
  getTemplate,
  getTemplateFields,
  listImages,
  listLegalEntities,
  listTemplateDocuments,
  listTemplates,
  type PrintLayouts,
  type StoredTemplate,
  type TemplateDocument,
  type TemplateFields,
  type TemplateImage,
  type TemplateSummary,
} from "./service.ts"

const root = ["document-templates"] as const

export const createDocumentsQuery = (scope: ApiScope) =>
  createServerQuery<ReadonlyArray<TemplateDocument>, RequestFailure>({
    tenantId: scope.tenantId,
    key: [...root, "documents"],
    cache: "lookup",
    load: ({ signal }) => runRequest(scope, listTemplateDocuments(), signal),
  })

export const createFieldsQuery = (scope: ApiScope, documentType: string) =>
  createServerQuery<TemplateFields, RequestFailure>({
    tenantId: scope.tenantId,
    key: [...root, documentType, "fields"],
    cache: "lookup",
    load: ({ signal }) => runRequest(scope, getTemplateFields(documentType), signal),
  })

export const createTemplatesQuery = (scope: ApiScope, documentType: string) =>
  createServerQuery<ReadonlyArray<TemplateSummary>, RequestFailure>({
    tenantId: scope.tenantId,
    key: [...root, documentType, "templates"],
    cache: "collection",
    load: ({ signal }) => runRequest(scope, listTemplates(documentType), signal),
  })

export interface OpenTemplate {
  readonly stored: StoredTemplate
  readonly images: ReadonlyArray<TemplateImage>
}

/** A form that is opened is read again each time: what is edited is the newest draft. */
export const loadTemplate = async (
  scope: ApiScope,
  documentType: string,
  id: string,
  signal: AbortSignal,
): Promise<OpenTemplate> => {
  const [stored, images] = await Promise.all([
    runRequest(scope, getTemplate(documentType, id), signal),
    runRequest(scope, listImages(documentType), signal),
  ])

  return { stored, images }
}

export const createLegalEntitiesQuery = (scope: ApiScope) =>
  createServerQuery<ReadonlyArray<AccountingConfiguration>, RequestFailure>({
    tenantId: scope.tenantId,
    key: [...root, "legal-entities"],
    cache: "lookup",
    load: ({ signal }) => runRequest(scope, listLegalEntities(), signal),
  })

export const loadPrintLayouts = (
  scope: ApiScope,
  documentType: string,
  legalEntityId: string,
): Promise<PrintLayouts> => runRequest(scope, getPrintLayouts(documentType, legalEntityId))
