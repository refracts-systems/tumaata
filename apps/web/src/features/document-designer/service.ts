import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  DocumentContract,
  FormDraft,
  FormFrame,
  formLevels,
  FormTemplate,
  LocalizedText,
} from "../../../../../framework/foundation/document-template/mod.ts"
import {
  decodeInput,
  decodeResponse,
  mutationRequest,
  querySuffix,
  requestJson,
  unknownOutcome,
} from "../../shared/api.ts"
import {
  AccountingConfiguration,
  accountingRoutes,
} from "../../shared/contracts/generated/accounting.ts"
import { largeAnswer } from "../../shared/document-engine/printed-form.ts"
import { Uuid } from "../../shared/schemas.ts"

/** Browser view of the document template contract (ADR-0235). */
const root = "/document-templates"

const DocumentType = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/))
export const TemplateName = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(80))
const ImageName = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}\.(png|jpg)$/))

const TemplateDocument = Schema.Struct({
  documentType: DocumentType,
  label: LocalizedText,
  mayDesign: Schema.Boolean,
  mayPublish: Schema.Boolean,
})

export type TemplateDocument = typeof TemplateDocument.Type

const PublishedVersion = Schema.Struct({
  id: Uuid,
  version: Schema.Int,
  publishedBy: Schema.String,
  publishedAt: Schema.String,
})

const TemplateSummary = Schema.Struct({
  id: Uuid,
  name: TemplateName,
  revision: Schema.Int,
  level: Schema.Literals(formLevels),
  origin: Schema.NullOr(Schema.Struct({ id: Uuid, name: Schema.String, revision: Schema.Int })),
  updatedBy: Schema.String,
  updatedAt: Schema.String,
  published: Schema.NullOr(PublishedVersion),
})

export type TemplateSummary = typeof TemplateSummary.Type

const StoredTemplate = Schema.Struct({
  ...TemplateSummary.fields,
  draft: FormDraft,
  versions: Schema.Array(PublishedVersion),
})

export type StoredTemplate = typeof StoredTemplate.Type

const TemplateFields = Schema.Struct({
  contract: DocumentContract,
  frame: FormFrame,
  starters: Schema.Array(Schema.Struct({ name: LocalizedText, template: FormTemplate })),
})

export type TemplateFields = typeof TemplateFields.Type

const TemplateImage = Schema.Struct({
  name: ImageName,
  label: Schema.String,
  width: Schema.Int,
  height: Schema.Int,
})

export type TemplateImage = typeof TemplateImage.Type

const typePath = (documentType: string, rest: string) =>
  `${root}/${encodeURIComponent(documentType)}/${rest}`

const read = <S extends Schema.Constraint>(schema: S, path: string) =>
  requestJson(path, "GET", undefined, largeAnswer).pipe(
    Effect.flatMap((body) => decodeResponse(schema, body)),
  )

const change = <S extends Schema.Constraint, Payload>(
  schema: S,
  path: string,
  method: "POST" | "PUT",
  payload: Payload,
) =>
  requestJson(path, method, payload, largeAnswer).pipe(
    Effect.mapError(unknownOutcome),
    Effect.flatMap((body) => decodeResponse(schema, body, "unknown-outcome")),
  )

export const listTemplateDocuments = () => read(Schema.Array(TemplateDocument), root)

export const getTemplateFields = (documentType: string) =>
  read(TemplateFields, typePath(documentType, "fields"))

export const listTemplates = (documentType: string) =>
  read(Schema.Array(TemplateSummary), typePath(documentType, "templates"))

export const getTemplate = (documentType: string, id: string) =>
  read(StoredTemplate, typePath(documentType, `templates/${id}`))

export const createTemplate = (input: {
  readonly documentType: string
  readonly name: string
  readonly draft: FormDraft
}) =>
  change(StoredTemplate, typePath(input.documentType, "templates"), "POST", {
    name: input.name,
    draft: input.draft,
  })

/** Makes an advanced form that starts from what a simple one builds (ADR-0237). */
export const developTemplate = (input: {
  readonly documentType: string
  readonly id: string
  readonly expectedRevision: number
  readonly name: string
}) =>
  change(StoredTemplate, typePath(input.documentType, `templates/${input.id}/advanced`), "POST", {
    expectedRevision: input.expectedRevision,
    name: input.name,
  })

export const saveTemplate = (input: {
  readonly documentType: string
  readonly id: string
  readonly expectedRevision: number
  readonly name: string
  readonly draft: FormDraft
}) =>
  change(StoredTemplate, typePath(input.documentType, `templates/${input.id}`), "PUT", {
    expectedRevision: input.expectedRevision,
    name: input.name,
    draft: input.draft,
  })

export const publishTemplate = (input: {
  readonly documentType: string
  readonly id: string
  readonly expectedRevision: number
}) =>
  change(PublishedVersion, typePath(input.documentType, `templates/${input.id}/versions`), "POST", {
    expectedRevision: input.expectedRevision,
  })

export const archiveTemplate = (documentType: string, id: string) =>
  mutationRequest(typePath(documentType, `templates/${id}`), "DELETE")

export const listImages = (documentType: string) =>
  read(Schema.Array(TemplateImage), typePath(documentType, "images"))

export const addImage = (input: {
  readonly documentType: string
  readonly label: string
  readonly content: Uint8Array
}) =>
  Schema.encodeEffect(Schema.Uint8ArrayFromBase64)(input.content).pipe(
    Effect.orDie,
    Effect.flatMap((content) =>
      change(TemplateImage, typePath(input.documentType, "images"), "POST", {
        label: input.label,
        content,
      }),
    ),
  )

/** The print layouts of a document type, where its owner serves them (ADR-0173). */
const layoutPaths = new Map([
  ["billing.customer_invoice", "/billing/print-layouts/customer-invoice"],
  ["procurement.purchase_order", "/procurement/print-layouts/purchase-order"],
])

const LayoutSettings = Schema.Struct({
  headerText: Schema.NullOr(Schema.String),
  footerText: Schema.NullOr(Schema.String),
  fields: Schema.Array(Schema.String),
  columns: Schema.Array(Schema.String),
  paperSize: Schema.Literals(["A4", "Letter"]),
  formVersionId: Schema.optionalKey(Schema.NullOr(Uuid)),
})

const PrintLayouts = Schema.Struct({
  released: Schema.Struct({ columns: Schema.Array(Schema.String) }),
  layouts: Schema.Array(
    Schema.Struct({
      id: Uuid,
      name: Schema.String,
      active: Schema.Struct({ version: Schema.Int, settings: LayoutSettings }),
    }),
  ),
})

export type PrintLayouts = typeof PrintLayouts.Type

export const mayPrintWith = (documentType: string) => layoutPaths.has(documentType)

export const getPrintLayouts = Effect.fn("Frontend.DocumentDesigner.getPrintLayouts")(function* (
  documentType: string,
  legalEntityId: string,
) {
  const query = yield* decodeInput(Schema.Struct({ legalEntityId: Uuid }), { legalEntityId })

  return yield* read(PrintLayouts, `${layoutPaths.get(documentType)}${querySuffix(query)}`)
})

export interface UseTemplateInput {
  readonly documentType: string
  readonly legalEntityId: string
  readonly formVersionId: string
  readonly layouts: PrintLayouts
  /** The layout that takes the template, or undefined for the default that does not exist yet. */
  readonly layoutId?: string | undefined
}

/** Saves a new version of a layout that prints with the template and keeps its other settings. */
export const printWithTemplate = (input: UseTemplateInput) => {
  const layout = input.layouts.layouts.find((one) => one.id === input.layoutId)

  const settings: typeof LayoutSettings.Type = layout?.active.settings ?? {
    headerText: null,
    footerText: null,
    fields: [],
    columns: input.layouts.released.columns,
    paperSize: "A4",
  }

  return change(
    Schema.Struct({ version: Schema.Int }),
    `${layoutPaths.get(input.documentType)}`,
    "POST",
    {
      legalEntityId: input.legalEntityId,
      ...(layout === undefined ? undefined : { layoutId: layout.id }),
      expectedVersion: layout?.active.version ?? 0,
      settings: { ...settings, formVersionId: input.formVersionId },
    },
  )
}

/** The legal entities that issue documents. */
export const listLegalEntities = () =>
  read(Schema.Array(AccountingConfiguration), accountingRoutes.listConfigurations)
