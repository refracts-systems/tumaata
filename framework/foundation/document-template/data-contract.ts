import type { LocalizedText } from "./template.ts"

/**
 * The fields a document type releases to its templates, by name and meaning. The owner of the
 * document declares them; a template that names another field is refused.
 */
export type DocumentField =
  | {
      readonly name: string
      readonly label: LocalizedText
      readonly type: ScalarType
      /** The document may have no value for it. */
      readonly optional?: true
      /** What a code can be, for a condition. */
      readonly values?: ReadonlyArray<string>
    }
  | {
      readonly name: string
      readonly label: LocalizedText
      readonly type: "group" | "list"
      readonly optional?: true
      readonly fields: ReadonlyArray<DocumentField>
    }

/** `money` and `number` are exact decimal strings; `date` is `YYYY-MM-DD`, with or without a time. */
export type ScalarType = "text" | "code" | "number" | "money" | "date"

export type ScalarField = Extract<DocumentField, { readonly type: ScalarType }>

export interface DocumentSample {
  readonly name: string
  readonly label: LocalizedText
  readonly data: DocumentData
}

export type DocumentValue =
  | string
  | number
  | null
  | undefined
  | DocumentData
  | ReadonlyArray<DocumentData>

export interface DocumentData {
  readonly [name: string]: DocumentValue
}

export interface DocumentContract {
  /** `<module>.<document>`, for example `billing.customer_invoice`. */
  readonly type: string
  readonly version: number
  readonly label: LocalizedText
  readonly fields: ReadonlyArray<DocumentField>
  /** Text fields the engine reads: the title, currency, issue time, and party language. */
  readonly title: string
  readonly author: string
  readonly currency: string
  readonly language: string
  /** Invented documents that cover short, long, and extreme content. Never a tenant's data. */
  readonly samples: ReadonlyArray<DocumentSample>
}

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
