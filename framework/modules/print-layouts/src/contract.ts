import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { DatabaseFailure } from "../../../foundation/mod.ts"
import type {
  PrintLayoutDocumentTypeNotReleased,
  PrintLayoutNotFound,
  PrintLayoutOptionNotReleased,
  PrintLayoutRefused,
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
  /**
   * A published form template (ADR-0235). With one, the template decides the whole page and the
   * settings above are what a sheet without it shows.
   */
  formVersionId: Schema.optionalKey(Schema.NullOr(Uuid)),
})

export type PrintLayoutSettings = Schema.Schema.Type<typeof PrintLayoutSettings>

/** The most layouts one legal entity keeps for one document type (ADR-0175). */
export const maxPrintLayouts = 8

export const PrintLayoutName = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(60))

/** The rule kinds an owner can release (ADR-0175). A currency waits for an owner that needs it. */
export const PrintLayoutRuleKind = Schema.Literals([
  "customer",
  "customer_group",
  "party_language",
  "when_printing",
])

export type PrintLayoutRuleKind = Schema.Schema.Type<typeof PrintLayoutRuleKind>

const PrintLayoutLanguage = Schema.Literals(["id", "en"])

/** What selects a layout that is not the default: a fact of the customer, or the person who prints. */
export const PrintLayoutRule = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("customer"), partyId: Uuid }),
  Schema.Struct({ kind: Schema.Literal("customer_group"), customerGroupId: Uuid }),
  Schema.Struct({ kind: Schema.Literal("party_language"), language: PrintLayoutLanguage }),
  Schema.Struct({ kind: Schema.Literal("when_printing") }),
])

export type PrintLayoutRule = Schema.Schema.Type<typeof PrintLayoutRule>

/** One immutable version of a layout; its highest version is active. */
export const PrintLayoutVersion = Schema.Struct({
  id: Uuid,
  layoutId: Uuid,
  tenantId: Uuid,
  legalEntityId: Uuid,
  documentType: PrintLayoutDocumentType,
  version: Schema.Int.check(Schema.isGreaterThan(0)),
  settings: PrintLayoutSettings,
  createdBy: Schema.String,
  createdAt: Schema.String,
})

export type PrintLayoutVersion = Schema.Schema.Type<typeof PrintLayoutVersion>

/** A layout with its rule and its active version. The default is used when no rule matches. */
export const PrintLayout = Schema.Struct({
  id: Uuid,
  name: PrintLayoutName,
  rule: Schema.Union([Schema.Struct({ kind: Schema.Literal("default") }), PrintLayoutRule]),
  active: PrintLayoutVersion,
})

export type PrintLayout = Schema.Schema.Type<typeof PrintLayout>

/** What a released document type lets a layout show, and how its layouts may be selected. */
export const ReleasedPrintOptions = Schema.Struct({
  fields: Schema.Array(PrintLayoutOption),
  columns: Schema.Array(PrintLayoutOption),
  rules: Schema.Array(PrintLayoutRuleKind),
})

export type ReleasedPrintOptions = Schema.Schema.Type<typeof ReleasedPrintOptions>

const LayoutScope = {
  tenantId: Uuid,
  legalEntityId: Uuid,
  documentType: PrintLayoutDocumentType,
}

export const ListLayoutsInput = Schema.Struct(LayoutScope)

/** The facts of a document that rules read. */
export const ResolveLayoutInput = Schema.Struct({
  ...LayoutScope,
  partyId: Uuid,
  customerGroupId: Schema.NullOr(Uuid),
  language: Schema.NullOr(PrintLayoutLanguage),
})

export const CreateLayoutInput = Schema.Struct({
  ...LayoutScope,
  name: PrintLayoutName,
  rule: PrintLayoutRule,
  settings: PrintLayoutSettings,
  createdBy: Schema.String.check(Schema.isMinLength(1)),
})

/** Without a rule the layout keeps the one it has; the default always keeps its own. */
export const UpdateLayoutInput = Schema.Struct({
  ...LayoutScope,
  layoutId: Uuid,
  name: PrintLayoutName,
  rule: Schema.optionalKey(PrintLayoutRule),
})

export const RemoveLayoutInput = Schema.Struct({ ...LayoutScope, layoutId: Uuid })

export const ChosenLayoutInput = Schema.Struct({
  ...LayoutScope,
  layoutId: Uuid,
  /** When the document was issued: it prints with the version that was active then. */
  issuedAt: Schema.String,
})

export const SaveLayoutInput = Schema.Struct({
  ...LayoutScope,
  /** The layout to save; without it the default, which the first save creates. */
  layoutId: Schema.optionalKey(Uuid),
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

type NotReleased = PrintLayoutDocumentTypeNotReleased

/**
 * Print layouts, their rules, and their versions (ADR-0173, ADR-0175). It does not authorize: the owner of the document
 * type does, and checks the legal entity, before calling it (see `ownerPrintLayoutLayer`).
 */
export interface PrintLayoutService {
  /** The default first, then the others in the order they were made. */
  readonly listLayouts: (
    input: Schema.Codec.Encoded<typeof ListLayoutsInput>,
  ) => Effect.Effect<ReadonlyArray<PrintLayout>, CommonFailure>
  /** The active version of the layout a document gets: its customer's, else the default. */
  readonly resolveLayout: (
    input: Schema.Codec.Encoded<typeof ResolveLayoutInput>,
  ) => Effect.Effect<PrintLayoutVersion | null, CommonFailure>
  readonly createLayout: (
    input: Schema.Codec.Encoded<typeof CreateLayoutInput>,
  ) => Effect.Effect<
    PrintLayout,
    NotReleased | PrintLayoutOptionNotReleased | PrintLayoutRefused | CommonFailure
  >
  readonly updateLayout: (
    input: Schema.Codec.Encoded<typeof UpdateLayoutInput>,
  ) => Effect.Effect<
    PrintLayout,
    NotReleased | PrintLayoutNotFound | PrintLayoutRefused | CommonFailure
  >
  readonly removeLayout: (
    input: Schema.Codec.Encoded<typeof RemoveLayoutInput>,
  ) => Effect.Effect<void, PrintLayoutNotFound | PrintLayoutRefused | CommonFailure>
  /** A layout chosen when printing an issued document, in the version active at its issue. */
  readonly chosenVersion: (
    input: Schema.Codec.Encoded<typeof ChosenLayoutInput>,
  ) => Effect.Effect<PrintLayoutVersion, PrintLayoutNotFound | PrintLayoutRefused | CommonFailure>
  readonly saveLayout: (
    input: Schema.Codec.Encoded<typeof SaveLayoutInput>,
  ) => Effect.Effect<
    PrintLayoutVersion,
    | NotReleased
    | PrintLayoutNotFound
    | PrintLayoutOptionNotReleased
    | PrintLayoutRefused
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
