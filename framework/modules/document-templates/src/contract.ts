import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { DatabaseFailure } from "../../../foundation/mod.ts"
import {
  type DocumentContract,
  type DocumentData,
  FormTemplate,
  LocalizedText,
  TextStyle,
} from "../../../foundation/document-template/mod.ts"
import { Principal } from "../../auth/mod.ts"
import type { AuthorizationDenied, CapabilityType } from "../../authorization/mod.ts"
import type { DocumentTemplatePoint } from "../../module/mod.ts"
import type {
  DocumentTemplateImageNotFound,
  DocumentTemplateImageRefused,
  DocumentTemplateInvalid,
  DocumentTemplateNameTaken,
  DocumentTemplateNotFound,
  DocumentTemplateRevisionConflict,
  DocumentTemplateTypeNotReleased,
} from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())

/** `<module>.<document>`, for example `billing.customer_invoice`; its owner released its fields. */
export const TemplateDocumentType = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
)

const Revision = Schema.Int.check(Schema.isGreaterThan(0))

export const DocumentTemplateName = Schema.String.check(
  Schema.isPattern(/\S/),
  Schema.isMaxLength(80),
)

/** The SHA-256 of the bytes and the kind of an image, as a template names it. */
export const TemplateImageName = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}\.(png|jpg)$/))

export const PublishedVersion = Schema.Struct({
  id: Uuid,
  version: Schema.Int,
  publishedBy: Schema.String,
  publishedAt: Schema.String,
})

export const DocumentTemplateSummary = Schema.Struct({
  id: Uuid,
  name: DocumentTemplateName,
  revision: Revision,
  updatedBy: Schema.String,
  updatedAt: Schema.String,
  /** The newest version, or null before the first is published. */
  published: Schema.NullOr(PublishedVersion),
})

export type DocumentTemplateSummary = typeof DocumentTemplateSummary.Type

export const DocumentTemplate = Schema.Struct({
  ...DocumentTemplateSummary.fields,
  draft: FormTemplate,
  /** Every version, the newest first. */
  versions: Schema.Array(PublishedVersion),
})

export type DocumentTemplate = typeof DocumentTemplate.Type

/** What a document prints with: it never changes after it is published. */
export const DocumentTemplateVersion = Schema.Struct({
  ...PublishedVersion.fields,
  templateId: Uuid,
  name: DocumentTemplateName,
  documentType: TemplateDocumentType,
  content: FormTemplate,
})

export type DocumentTemplateVersion = typeof DocumentTemplateVersion.Type

export const DocumentTemplateImage = Schema.Struct({
  name: TemplateImageName,
  label: Schema.String,
  width: Schema.Int,
  height: Schema.Int,
})

export type DocumentTemplateImage = typeof DocumentTemplateImage.Type

/** A document type that has templates, and what the caller may do with them. */
export const TemplateDocument = Schema.Struct({
  documentType: TemplateDocumentType,
  label: LocalizedText,
  mayDesign: Schema.Boolean,
  mayPublish: Schema.Boolean,
})

export type TemplateDocument = typeof TemplateDocument.Type

/** A template a new one can start from. */
export const TemplateStarter = Schema.Struct({ name: LocalizedText, template: FormTemplate })

export type TemplateStarter = typeof TemplateStarter.Type

/**
 * A document laid out by a published template: what the engine reads, with the fonts and images it
 * needs. The resolved document is private to the engine, so it has no shape here.
 */
export const PrintedForm = Schema.Struct({
  versionId: Uuid,
  version: Schema.Int,
  name: Schema.String,
  document: Schema.Json,
  identity: Schema.String,
  issuedAt: Schema.String,
  fonts: Schema.Array(TextStyle.fields.font),
  images: Schema.Array(TemplateImageName),
})

export type PrintedForm = typeof PrintedForm.Type

const Tenant = { principal: Principal, tenantId: Uuid }
const Scope = { ...Tenant, documentType: TemplateDocumentType }
const Template = { ...Scope, templateId: Uuid }

export const TemplateTypesInput = Schema.Struct(Tenant)
export const TemplateScopeInput = Schema.Struct(Scope)
export const TemplateInput = Schema.Struct(Template)
export const TemplateVersionInput = Schema.Struct({ ...Scope, versionId: Uuid })

export const CreateTemplateInput = Schema.Struct({
  ...Scope,
  name: DocumentTemplateName,
  draft: FormTemplate,
})

export const SaveTemplateDraftInput = Schema.Struct({
  ...Template,
  /** The revision the change was made from. */
  expectedRevision: Revision,
  name: DocumentTemplateName,
  draft: FormTemplate,
})

export const PublishTemplateInput = Schema.Struct({
  ...Template,
  /** The revision that was reviewed; it is what gets published. */
  expectedRevision: Revision,
})

export const AddTemplateImageInput = Schema.Struct({
  ...Scope,
  label: DocumentTemplateName,
  content: Schema.Uint8Array,
})

export const TemplateImageInput = Schema.Struct({ ...Scope, name: TemplateImageName })

/** A document its owner is about to print; the owner has authorized the reader. */
export interface PrintFormInput {
  readonly tenantId: string
  readonly documentType: string
  readonly versionId: string
  /** The facts of the document, by the names its owner released. */
  readonly data: DocumentData
  /** The status the owner prints over every page of a document that is not the issued one. */
  readonly mark?: LocalizedText
  /** Identifies the document inside the PDF. */
  readonly identity: string
  readonly issuedAt: string
}

type CommonFailure = DatabaseFailure | Schema.SchemaError

type OwnerFailure = DocumentTemplateTypeNotReleased | AuthorizationDenied | CommonFailure

type Input<S extends Schema.Top> = Schema.Codec.Encoded<S>

/**
 * Form templates, their published versions, and their images (ADR-0235). Every operation but `print`
 * asks for the capability the owner of the document type named in its manifest.
 */
export interface DocumentTemplateService {
  /** The document types whose templates the caller may read. */
  readonly documents: (
    input: Input<typeof TemplateTypesInput>,
  ) => Effect.Effect<ReadonlyArray<TemplateDocument>, CommonFailure>
  /** What a template of this document type may name, and the templates it can start from. */
  readonly fields: (input: Input<typeof TemplateScopeInput>) => Effect.Effect<
    {
      readonly contract: DocumentContract
      readonly starters: ReadonlyArray<TemplateStarter>
    },
    OwnerFailure
  >
  readonly list: (
    input: Input<typeof TemplateScopeInput>,
  ) => Effect.Effect<ReadonlyArray<DocumentTemplateSummary>, OwnerFailure>
  readonly get: (
    input: Input<typeof TemplateInput>,
  ) => Effect.Effect<DocumentTemplate, DocumentTemplateNotFound | OwnerFailure>
  /** A draft may still have problems; only publishing refuses them. */
  readonly create: (
    input: Input<typeof CreateTemplateInput>,
  ) => Effect.Effect<DocumentTemplate, DocumentTemplateNameTaken | OwnerFailure>
  readonly saveDraft: (
    input: Input<typeof SaveTemplateDraftInput>,
  ) => Effect.Effect<
    DocumentTemplate,
    | DocumentTemplateNotFound
    | DocumentTemplateNameTaken
    | DocumentTemplateRevisionConflict
    | OwnerFailure
  >
  readonly publish: (
    input: Input<typeof PublishTemplateInput>,
  ) => Effect.Effect<
    DocumentTemplateVersion,
    | DocumentTemplateNotFound
    | DocumentTemplateRevisionConflict
    | DocumentTemplateInvalid
    | OwnerFailure
  >
  /** Takes a template off the list. Layouts that name a version of it keep printing with it. */
  readonly archive: (
    input: Input<typeof TemplateInput>,
  ) => Effect.Effect<void, DocumentTemplateNotFound | OwnerFailure>
  readonly version: (
    input: Input<typeof TemplateVersionInput>,
  ) => Effect.Effect<DocumentTemplateVersion, DocumentTemplateNotFound | OwnerFailure>
  readonly listImages: (
    input: Input<typeof TemplateScopeInput>,
  ) => Effect.Effect<ReadonlyArray<DocumentTemplateImage>, OwnerFailure>
  /** Adding the same bytes again returns the image that is there. */
  readonly addImage: (
    input: Input<typeof AddTemplateImageInput>,
  ) => Effect.Effect<DocumentTemplateImage, DocumentTemplateImageRefused | OwnerFailure>
  readonly image: (
    input: Input<typeof TemplateImageInput>,
  ) => Effect.Effect<Uint8Array, DocumentTemplateImageNotFound | OwnerFailure>
  readonly print: (input: PrintFormInput) => Effect.Effect<PrintedForm, DatabaseFailure>
}

export const DocumentTemplateService = Context.Service<DocumentTemplateService>(
  "tumaata/DocumentTemplateService",
)

/** What a module released for a document type, with capabilities that authorization knows. */
export type ReleasedTemplates = Omit<DocumentTemplatePoint, "read" | "design" | "publish"> & {
  readonly read: CapabilityType
  readonly design: CapabilityType
  readonly publish: CapabilityType
}

/** The document types that have templates; the runtime builds it from manifests. */
export interface DocumentTemplatePoints {
  readonly all: ReadonlyArray<ReleasedTemplates>
}

export const DocumentTemplatePoints = Context.Service<DocumentTemplatePoints>(
  "tumaata/DocumentTemplatePoints",
)
