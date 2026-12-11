import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { DatabaseFailure } from "../../../foundation/mod.ts"
import type {
  PrintLayoutDocumentTypeNotReleased,
  PrintLayoutOptionNotReleased,
  PrintLayoutVersionConflict,
} from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())

/** `owner.document`, for example `billing.customer_invoice`; its owner released a print layout. */
export const PrintLayoutDocumentType = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
)

/** The name of an optional field or line column that the owner released. */
export const PrintLayoutOption = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,39}$/))

export const PaperSize = Schema.Literals(["A4", "Letter"])

export type PaperSize = Schema.Schema.Type<typeof PaperSize>

/**
 * The closed settings of a layout (ADR-0173): plain text only, and only options the owner released.
 * There is no HTML, CSS, script, or formula; the printed sheet shows the text as text.
 */
export const PrintLayoutSettings = Schema.Struct({
  headerText: Schema.NullOr(Schema.String.check(Schema.isMaxLength(500))),
  footerText: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1000))),
  /** The optional fields that appear. */
  fields: Schema.Array(PrintLayoutOption).check(Schema.isMaxLength(40)),
  /** The line columns that appear, in order. */
  columns: Schema.Array(PrintLayoutOption).check(Schema.isMinLength(1), Schema.isMaxLength(40)),
  paperSize: PaperSize,
})

export type PrintLayoutSettings = Schema.Schema.Type<typeof PrintLayoutSettings>

/** One immutable version; the highest version of a legal entity and document type is active. */
export const PrintLayoutVersion = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  legalEntityId: Uuid,
  documentType: PrintLayoutDocumentType,
  version: Schema.Int.check(Schema.isGreaterThan(0)),
  settings: PrintLayoutSettings,
  createdBy: Schema.String,
  createdAt: Schema.String,
})

export type PrintLayoutVersion = Schema.Schema.Type<typeof PrintLayoutVersion>

/** What a released document type lets a layout show. */
export const ReleasedPrintOptions = Schema.Struct({
  fields: Schema.Array(PrintLayoutOption),
  columns: Schema.Array(PrintLayoutOption),
})

export type ReleasedPrintOptions = Schema.Schema.Type<typeof ReleasedPrintOptions>

export const ActiveLayoutInput = Schema.Struct({
  tenantId: Uuid,
  legalEntityId: Uuid,
  documentType: PrintLayoutDocumentType,
})

export const SaveLayoutInput = Schema.Struct({
  tenantId: Uuid,
  legalEntityId: Uuid,
  documentType: PrintLayoutDocumentType,
  /** The active version the change was made from; 0 when there is none yet. */
  expectedVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  settings: PrintLayoutSettings,
  createdBy: Schema.String.check(Schema.isMinLength(1)),
})

export const LayoutVersionInput = Schema.Struct({
  tenantId: Uuid,
  versionId: Uuid,
})

type CommonFailure = DatabaseFailure | Schema.SchemaError

/**
 * Print layouts and their versions (ADR-0173). It does not authorize: the owner of the document
 * type does, and checks the legal entity, before calling it (see `ownerPrintLayoutLayer`).
 */
export interface PrintLayoutService {
  readonly activeLayout: (
    input: Schema.Codec.Encoded<typeof ActiveLayoutInput>,
  ) => Effect.Effect<PrintLayoutVersion | null, CommonFailure>
  readonly saveLayout: (
    input: Schema.Codec.Encoded<typeof SaveLayoutInput>,
  ) => Effect.Effect<
    PrintLayoutVersion,
    | PrintLayoutDocumentTypeNotReleased
    | PrintLayoutOptionNotReleased
    | PrintLayoutVersionConflict
    | CommonFailure
  >
  readonly layoutVersion: (
    input: Schema.Codec.Encoded<typeof LayoutVersionInput>,
  ) => Effect.Effect<PrintLayoutVersion | null, CommonFailure>
}

export const PrintLayoutService = Context.Service<PrintLayoutService>("tumaata/PrintLayoutService")

/** The document types whose owners released a print layout; the runtime builds it from manifests. */
export interface PrintLayoutPoints {
  readonly released: (documentType: string) => ReleasedPrintOptions | undefined
}

export const PrintLayoutPoints = Context.Service<PrintLayoutPoints>("tumaata/PrintLayoutPoints")
