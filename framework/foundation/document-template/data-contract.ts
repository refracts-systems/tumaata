import * as Schema from "effect/Schema"

import { LocalizedText } from "./template.ts"

const FieldName = Schema.String.check(Schema.isPattern(/^[a-z][A-Za-z0-9]*$/))

/** `money` and `number` are exact decimal strings; `date` is `YYYY-MM-DD`, with or without a time. */
export const ScalarType = Schema.Literals(["text", "code", "number", "money", "date"])

export type ScalarType = typeof ScalarType.Type

const FieldBase = {
  name: FieldName,
  label: LocalizedText,
  /** The document may have no value for it. */
  optional: Schema.optionalKey(Schema.Literal(true)),
}

const ValueField = Schema.Struct({
  ...FieldBase,
  type: ScalarType,
  /** What a code can be, for a condition. */
  values: Schema.optionalKey(Schema.Array(Schema.String)),
  /** A text that must be read exactly, such as a document or tax number; it prints in black. */
  exact: Schema.optionalKey(Schema.Literal(true)),
})

const ParentField = Schema.Struct({ ...FieldBase, type: Schema.Literals(["group", "list"]) })

/**
 * The fields a document type releases to its templates, by name and meaning. The owner of the
 * document declares them; a template that names another field is refused.
 */
export type DocumentField =
  | typeof ValueField.Type
  | (typeof ParentField.Type & { readonly fields: ReadonlyArray<DocumentField> })

export const DocumentField: Schema.Codec<DocumentField> = Schema.Union([
  ValueField,
  Schema.Struct({
    ...ParentField.fields,
    fields: Schema.Array(Schema.suspend((): Schema.Codec<DocumentField> => DocumentField)),
  }),
])

export type DocumentValue = string | number | null | DocumentData | ReadonlyArray<DocumentData>

export interface DocumentData {
  readonly [name: string]: DocumentValue
}

const DocumentValue: Schema.Codec<DocumentValue> = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Null,
  Schema.Array(Schema.suspend((): Schema.Codec<DocumentData> => DocumentData)),
  Schema.suspend((): Schema.Codec<DocumentData> => DocumentData),
])

export const DocumentData: Schema.Codec<DocumentData> = Schema.Record(Schema.String, DocumentValue)

export const DocumentSample = Schema.Struct({
  name: FieldName,
  label: LocalizedText,
  data: DocumentData,
})

export type DocumentSample = typeof DocumentSample.Type

export const DocumentContract = Schema.Struct({
  /** `<module>.<document>`, for example `billing.customer_invoice`. */
  type: Schema.String,
  version: Schema.Int,
  label: LocalizedText,
  fields: Schema.Array(DocumentField),
  /** The fields the PDF names as its title and author. */
  title: Schema.String,
  author: Schema.String,
  /** The field with the currency of every amount. */
  currency: Schema.String,
  /** The field with the language of the other party, when the document records one. */
  language: Schema.optionalKey(Schema.String),
  /** Invented documents that cover short, long, and extreme content. Never a tenant's data. */
  samples: Schema.Array(DocumentSample),
})

export type DocumentContract = typeof DocumentContract.Type

/** The fields visible at a place: the innermost list item first, the document last. */
export type FieldScope = ReadonlyArray<ReadonlyArray<DocumentField>>

/** The released field a path names, seen from the innermost scope that has its first name. */
export const fieldAt = (scope: FieldScope, path: string): DocumentField | undefined => {
  const [first, ...rest] = path.split(".")

  let found = scope.flatMap((fields) => fields.find((field) => field.name === first) ?? []).at(0)

  for (const name of rest) {
    // A list has no single value, so its items are reached only by repeating over it.
    if (found === undefined || found.type !== "group") return undefined
    found = found.fields.find((field) => field.name === name)
  }

  return found
}
