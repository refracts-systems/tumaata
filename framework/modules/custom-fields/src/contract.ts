import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { CalendarDate, type DatabaseFailure } from "../../../foundation/mod.ts"
import type { CapabilityType } from "../../authorization/mod.ts"
import {
  ListCondition,
  type ListConditionRefused,
  type ListFieldDescription,
} from "../../list-filters/mod.ts"
import type {
  CustomFieldAlreadyDefined,
  CustomFieldDocumentTypeNotReleased,
  CustomFieldFilterTooBroad,
  CustomFieldNotDefined,
  CustomFieldReferenceNotReleased,
  CustomFieldRequired,
  CustomFieldValueInvalid,
} from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())

/** `owner.document`, for example `sales.customer`; the owner released it for custom fields. */
export const CustomFieldDocumentType = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
)

export const CustomFieldKey = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,39}$/))

/** The closed set of kinds (ADR-0109): no formulas, no scripts, no cross-field logic. */
export const CustomFieldKind = Schema.Literals([
  "text",
  "number",
  "date",
  "boolean",
  "choice",
  "reference",
])

export type CustomFieldKind = Schema.Schema.Type<typeof CustomFieldKind>

const Label = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(80))

/** The most options of a choice field, and the most documents one reference value holds. */
export const maxCustomFieldOptions = 50
export const maxCustomFieldReferences = 20

/** Values store the code, so a renamed label changes no value (ADR-0176). */
export const CustomFieldOption = Schema.Struct({
  code: Label,
  label: Label,
  /** Kept for the values that have it; a new value cannot choose it. */
  retired: Schema.Boolean,
})

export type CustomFieldOption = Schema.Schema.Type<typeof CustomFieldOption>

const OptionInput = Schema.Struct({
  code: Label,
  label: Label,
  retired: Schema.optionalKey(Schema.Boolean),
})

const OptionInputs = Schema.Array(OptionInput).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(maxCustomFieldOptions),
)

export const CustomFieldDefinition = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  documentType: CustomFieldDocumentType,
  key: CustomFieldKey,
  label: Label,
  kind: CustomFieldKind,
  required: Schema.Boolean,
  /** The codes a new value can choose; null for every kind but `choice`. */
  choices: Schema.NullOr(Schema.Array(Schema.String)),
  /** Every option with its label, the retired ones too. */
  options: Schema.NullOr(Schema.Array(CustomFieldOption)),
  /** The document type a `reference` field points at. */
  referenceTarget: Schema.NullOr(CustomFieldDocumentType),
  many: Schema.Boolean,
  position: Schema.Int,
})

export type CustomFieldDefinition = Schema.Schema.Type<typeof CustomFieldDefinition>

/** How many documents have a value in a field; for a choice, also per option. */
export const CustomFieldUsage = Schema.Struct({
  key: CustomFieldKey,
  documents: Schema.Int,
  options: Schema.NullOr(Schema.Array(Schema.Struct({ code: Label, documents: Schema.Int }))),
})

export type CustomFieldUsage = Schema.Schema.Type<typeof CustomFieldUsage>

/**
 * A value is text, a boolean, or null to clear it; numbers and dates travel as exact strings. A
 * reference is the id of its document, or a list of ids when the field holds several.
 */
export const CustomFieldValue = Schema.NullOr(
  Schema.Union([Schema.String, Schema.Boolean, Schema.Array(Schema.String)]),
)

export type CustomFieldValue = Schema.Schema.Type<typeof CustomFieldValue>

export const CustomFieldValues = Schema.Record(CustomFieldKey, CustomFieldValue)

export type CustomFieldValues = Schema.Schema.Type<typeof CustomFieldValues>

const newField = {
  key: CustomFieldKey,
  label: Label,
  kind: CustomFieldKind,
  required: Schema.optionalKey(Schema.Boolean),
  /** Options whose code is also their label. */
  choices: Schema.optionalKey(
    Schema.Array(Label).check(Schema.isMinLength(1), Schema.isMaxLength(maxCustomFieldOptions)),
  ),
  options: Schema.optionalKey(OptionInputs),
  referenceTarget: Schema.optionalKey(CustomFieldDocumentType),
  many: Schema.optionalKey(Schema.Boolean),
}

/** What a person sends to define a field; the owner adds the tenant and the document type. */
export const DefineFieldPayload = Schema.Struct(newField)

/** Adds options, renames them, and retires or restores them by code. An option left out stays. */
export const ChangeOptionsPayload = Schema.Struct({ options: OptionInputs })

export const DefineFieldInput = Schema.Struct({
  tenantId: Uuid,
  documentType: CustomFieldDocumentType,
  ...newField,
})

export const ChangeOptionsInput = Schema.Struct({
  tenantId: Uuid,
  documentType: CustomFieldDocumentType,
  key: CustomFieldKey,
  options: OptionInputs,
})

export const ListFieldsInput = Schema.Struct({
  tenantId: Uuid,
  documentType: CustomFieldDocumentType,
})

export const DocumentValuesInput = Schema.Struct({
  tenantId: Uuid,
  documentType: CustomFieldDocumentType,
  documentId: Uuid,
})

/** The scope of the document that holds the values; its references are looked up in it. */
export const CustomFieldScope = Schema.Struct({ legalEntityId: Schema.NullOr(Uuid) })

export type CustomFieldScope = Schema.Schema.Type<typeof CustomFieldScope>

/** The most documents a filter answers with (ADR-0176). */
export const maxFilteredDocuments = 1_000

/**
 * Exact values a list is filtered by, all of them at once: a choice by code, a reference by one id,
 * a yes or no field by true or false.
 */
export const CustomFieldFilters = Schema.Record(
  CustomFieldKey,
  Schema.Union([Schema.String, Schema.Boolean]),
).check(Schema.isMinProperties(1), Schema.isMaxProperties(5))

/** The filters as one JSON query parameter. */
export const CustomFieldFiltersParameter = Schema.fromJsonString(CustomFieldFilters)

export const FilterDocumentsInput = Schema.Struct({
  tenantId: Uuid,
  documentType: CustomFieldDocumentType,
  filters: CustomFieldFilters,
})

/** Conditions of a list on custom fields, each named by its own key (ADR-0288). */
export const MatchDocumentsInput = Schema.Struct({
  tenantId: Uuid,
  documentType: CustomFieldDocumentType,
  conditions: Schema.Array(ListCondition),
  /** The day that "past" and "the next days" count from. */
  today: CalendarDate,
})

/** The documents a list keeps, when a condition names some, and those that it leaves out. */
export interface MatchedDocuments {
  readonly keep: ReadonlyArray<string> | undefined
  readonly leaveOut: ReadonlyArray<string>
}

export const SetValuesInput = Schema.Struct({
  scope: CustomFieldScope,
  tenantId: Uuid,
  documentType: CustomFieldDocumentType,
  documentId: Uuid,
  /** Merged into the document's values; a null value clears that field. */
  values: CustomFieldValues,
})

type CommonFailure = DatabaseFailure | Schema.SchemaError

/**
 * Custom field definitions and values (ADR-0109). It does not authorize: the owner of the document
 * type does, and checks that the document exists, before calling it (see `ownerCustomFields`).
 */
export interface CustomFieldService {
  readonly defineField: (
    input: Schema.Codec.Encoded<typeof DefineFieldInput>,
  ) => Effect.Effect<
    CustomFieldDefinition,
    | CustomFieldAlreadyDefined
    | CustomFieldDocumentTypeNotReleased
    | CustomFieldReferenceNotReleased
    | CustomFieldValueInvalid
    | CommonFailure
  >
  readonly changeOptions: (
    input: Schema.Codec.Encoded<typeof ChangeOptionsInput>,
  ) => Effect.Effect<
    CustomFieldDefinition,
    CustomFieldNotDefined | CustomFieldValueInvalid | CommonFailure
  >
  readonly listFields: (
    input: Schema.Codec.Encoded<typeof ListFieldsInput>,
  ) => Effect.Effect<ReadonlyArray<CustomFieldDefinition>, CommonFailure>
  /** The usage of every field, also of one without values, in the order of the fields. */
  readonly countUsage: (
    input: Schema.Codec.Encoded<typeof ListFieldsInput>,
  ) => Effect.Effect<ReadonlyArray<CustomFieldUsage>, CommonFailure>
  /** The documents with all the values, never a part of them. */
  readonly filterDocuments: (
    input: Schema.Codec.Encoded<typeof FilterDocumentsInput>,
  ) => Effect.Effect<
    ReadonlyArray<string>,
    CustomFieldFilterTooBroad | CustomFieldNotDefined | CustomFieldValueInvalid | CommonFailure
  >
  /** The same for every operator of a list; "is not" and "is empty" name the documents to leave out. */
  readonly matchDocuments: (
    input: Schema.Codec.Encoded<typeof MatchDocumentsInput>,
  ) => Effect.Effect<
    MatchedDocuments,
    CustomFieldFilterTooBroad | ListConditionRefused | CommonFailure
  >
  /** The fields of the document type that a list can filter by; text is searched, not filtered. */
  readonly listFilters: (
    input: Schema.Codec.Encoded<typeof ListFieldsInput>,
  ) => Effect.Effect<ReadonlyArray<ListFieldDescription>, CommonFailure>
  readonly getValues: (
    input: Schema.Codec.Encoded<typeof DocumentValuesInput>,
  ) => Effect.Effect<CustomFieldValues, CommonFailure>
  readonly setValues: (
    input: Schema.Codec.Encoded<typeof SetValuesInput>,
  ) => Effect.Effect<
    CustomFieldValues,
    CustomFieldNotDefined | CustomFieldRequired | CustomFieldValueInvalid | CommonFailure
  >
}

export const CustomFieldService = Context.Service<CustomFieldService>("tumaata/CustomFieldService")

/** The document types whose owners released custom fields; the runtime builds it from manifests. */
export interface CustomFieldPoints {
  readonly allows: (documentType: string) => boolean
}

export const CustomFieldPoints = Context.Service<CustomFieldPoints>("tumaata/CustomFieldPoints")

/** A document a reference can name; an inactive one keeps its label but takes no new reference. */
export const ReferencedDocument = Schema.Struct({
  id: Uuid,
  label: Schema.String,
  active: Schema.Boolean,
})

export type ReferencedDocument = Schema.Schema.Type<typeof ReferencedDocument>

/** What a caller sees of a stored reference: no label without the target's read capability. */
export const ReferenceLabel = Schema.Struct({
  id: Uuid,
  label: Schema.NullOr(Schema.String),
  active: Schema.NullOr(Schema.Boolean),
})

export type ReferenceLabel = Schema.Schema.Type<typeof ReferenceLabel>

/** The labels of a document's reference fields, by field key. */
export const ReferenceLabels = Schema.Record(CustomFieldKey, Schema.Array(ReferenceLabel))

export type ReferenceLabels = Schema.Schema.Type<typeof ReferenceLabels>

/**
 * What the owner of a referenceable document type provides (ADR-0176). It does not authorize: the
 * framework checks `read` before it shows a label or a candidate.
 */
export interface ReferenceTarget {
  readonly documentType: string
  readonly read: CapabilityType
  /** The documents of the tenant among the ids; `active` answers for the given scope. */
  readonly resolve: (
    tenantId: string,
    ids: ReadonlyArray<string>,
    scope: CustomFieldScope,
  ) => Effect.Effect<ReadonlyArray<ReferencedDocument>, DatabaseFailure>
  /** Active documents of the scope whose label matches, at most `limit`. */
  readonly search: (
    tenantId: string,
    text: string,
    scope: CustomFieldScope,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<ReferencedDocument>, DatabaseFailure>
}

/** The targets of the released reference points; the runtime builds it from the owners' targets. */
export interface CustomFieldReferences {
  readonly target: (documentType: string) => ReferenceTarget | undefined
}

export const CustomFieldReferences = Context.Service<CustomFieldReferences>(
  "tumaata/CustomFieldReferences",
)
