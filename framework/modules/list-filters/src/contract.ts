import type { SQL, SQLWrapper } from "drizzle-orm"
import * as Schema from "effect/Schema"

import { CalendarDate } from "../../../foundation/mod.ts"

/** The most conditions of one list, and the most values of one condition. */
export const maxConditions = 10
export const maxConditionValues = 50

/** `total`, `line.product` for a field inside the document, or `custom.project` for a company's own. */
export const ListFieldKey = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]{0,39}(\.[a-z][a-z0-9_]{0,39})?$/),
)

/** The kind of a field fixes its operators (ADR-0288). Text is not a kind: the search box reads it. */
export const ListFieldKind = Schema.Literals([
  "choice",
  "reference",
  "boolean",
  "money",
  "number",
  "date",
])

export type ListFieldKind = Schema.Schema.Type<typeof ListFieldKind>

const field = { field: ListFieldKey }
const Decimal = Schema.String.check(Schema.isPattern(/^-?\d{1,18}(\.\d{1,6})?$/))
const Currency = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/))

/** One condition; every condition of a list must hold, and the values of one are alternatives. */
export const ListCondition = Schema.Union([
  Schema.Struct({
    ...field,
    operator: Schema.Literals(["one_of", "none_of"]),
    /** Codes, ids, or `true` and `false`. */
    values: Schema.Array(Schema.String.check(Schema.isMaxLength(80))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(maxConditionValues),
    ),
  }),
  Schema.Struct({
    ...field,
    operator: Schema.Literals(["above", "below"]),
    value: Decimal,
    /** Amounts always name their currency. */
    currency: Schema.optionalKey(Currency),
  }),
  /** Both ends belong to it. */
  Schema.Struct({
    ...field,
    operator: Schema.Literal("between"),
    from: Schema.Union([CalendarDate, Decimal]),
    to: Schema.Union([CalendarDate, Decimal]),
    currency: Schema.optionalKey(Currency),
  }),
  Schema.Struct({
    ...field,
    operator: Schema.Literals(["before", "after"]),
    value: CalendarDate,
  }),
  /** Before the list's own today. */
  Schema.Struct({ ...field, operator: Schema.Literal("past") }),
  /** From today through that many days later. */
  Schema.Struct({
    ...field,
    operator: Schema.Literal("next_days"),
    days: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 366 })),
  }),
  Schema.Struct({ ...field, operator: Schema.Literals(["filled", "empty"]) }),
])

export type ListCondition = Schema.Schema.Type<typeof ListCondition>

/** The conditions as one JSON query parameter, so the address of a page holds them. */
export const ListConditionsParameter = Schema.fromJsonString(
  Schema.Array(ListCondition).check(Schema.isMaxLength(maxConditions)),
)

export const ListOperator = Schema.Literals([
  "one_of",
  "none_of",
  "above",
  "below",
  "between",
  "before",
  "after",
  "past",
  "next_days",
  "filled",
  "empty",
])

export type ListOperator = Schema.Schema.Type<typeof ListOperator>

/** One field as the screen, the address of the page, and an agent read it. */
export const ListFieldDescription = Schema.Struct({
  key: ListFieldKey,
  /** The document itself, what is inside it, or a field that the company added. */
  group: Schema.Literals(["document", "content", "custom"]),
  kind: ListFieldKind,
  operators: Schema.Array(ListOperator),
  /** Set for a company's own field; the screen names the others in the reader's language. */
  label: Schema.NullOr(Schema.String),
  options: Schema.NullOr(
    Schema.Array(Schema.Struct({ code: Schema.String, label: Schema.NullOr(Schema.String) })),
  ),
  /** The document type whose ids a reference takes. */
  referenceTarget: Schema.NullOr(Schema.String),
  /** The currency that a condition on an amount names. */
  currency: Schema.NullOr(Schema.String),
})

export type ListFieldDescription = Schema.Schema.Type<typeof ListFieldDescription>

interface Declared {
  /** Rows can be without a value. */
  readonly nullable?: true
  /** The field is on the lines of the document; conditions on lines hold for one and the same line. */
  readonly line?: true
}

/** A field that the owner of a list declares, with the column it reads. An index has to serve it. */
export type ListField = Declared &
  (
    | { readonly kind: "money"; readonly column: SQLWrapper }
    /** The day of an instant is the one in the time zone of the list. */
    | { readonly kind: "date"; readonly column: SQLWrapper; readonly instant?: true }
    /** A `bigint` column is compared with whole numbers, because its index knows no others. */
    | { readonly kind: "number"; readonly column: SQLWrapper; readonly whole?: true }
    | {
        readonly kind: "reference"
        readonly column: SQLWrapper
        readonly target: string
        /** For a column of a table beside the document: turns a condition on it into "it has such a row". */
        readonly beside?: (reference: SQL) => SQL
      }
    | {
        readonly kind: "choice"
        /** The rows of every code. A row can have several, or none when the field is nullable. */
        readonly options: Readonly<Record<string, SQL>>
        /** For options that read a table beside the document: turns them into "it has such a row". */
        readonly beside?: (options: SQL) => SQL
      }
    /** The values are what a company wrote, such as the category of a product; a ranked count names them. */
    | { readonly kind: "choice"; readonly column: SQLWrapper }
  )

export type ListFields = Readonly<Record<string, ListField>>
