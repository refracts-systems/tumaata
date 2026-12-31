import { and, or, type SQL, type SQLWrapper, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  addDays,
  CalendarDate,
  FinancialMajorAmount,
  requireSignedMajorToMinor,
} from "../../../foundation/mod.ts"
import type {
  ListCondition,
  ListField,
  ListFieldDescription,
  ListFieldKind,
  ListFields,
  ListOperator,
} from "./contract.ts"
import { ListConditionRefused } from "./errors.ts"

const operators: Readonly<Record<ListFieldKind, ReadonlyArray<ListOperator>>> = {
  choice: ["one_of", "none_of"],
  reference: ["one_of", "none_of"],
  boolean: ["one_of", "none_of"],
  money: ["above", "below", "between"],
  number: ["above", "below", "between"],
  date: ["past", "next_days", "before", "after", "between"],
}

/** What a condition on a field has to fit. */
export interface FieldRules {
  readonly kind: ListFieldKind
  readonly nullable: boolean
  /** The codes of a choice; a choice without them takes any text. */
  readonly codes?: ReadonlyArray<string>
  /** The currency of an amount. */
  readonly currency?: string
}

export const operatorsOf = ({ kind, nullable }: FieldRules): ReadonlyArray<ListOperator> =>
  nullable ? [...operators[kind], "filled", "empty"] : operators[kind]

const isUuid = Schema.is(Schema.String.check(Schema.isUUID()))
const isDate = Schema.is(CalendarDate)
const isAmount = Schema.is(FinancialMajorAmount)

const inOrder = (from: string, to: string) =>
  requireSignedMajorToMinor(from, 6) <= requireSignedMajorToMinor(to, 6)

type Values = Extract<ListCondition, { readonly values: ReadonlyArray<string> }>

type Range = { readonly from: string; readonly to: string; readonly currency?: string | undefined }

const wrongValues = (
  { kind, codes = kind === "boolean" ? ["true", "false"] : undefined }: FieldRules,
  { values }: Values,
): ReadonlyArray<string> | undefined => {
  if (kind === "reference") return values.every(isUuid) ? undefined : ["an id"]

  return codes === undefined || values.every((value) => codes.includes(value)) ? undefined : codes
}

const wrongDates = ({ from, to }: Range) =>
  isDate(from) && isDate(to) && from <= to ? undefined : ["two dates in their order"]

const wrongNumbers = ({ kind, currency }: FieldRules, range: Range) => {
  const { from, to } = range

  if (isDate(from) || isDate(to) || !inOrder(from, to)) return ["numbers in their order"]

  if (range.currency !== currency) return [currency ?? "a number without a currency"]

  return kind === "number" || (isAmount(from) && isAmount(to))
    ? undefined
    : ["an amount with at most two decimals"]
}

/** What the values have to be, or undefined when they fit. */
const wrongValue = (rules: FieldRules, condition: ListCondition) => {
  if ("values" in condition) return wrongValues(rules, condition)

  if (condition.operator === "above" || condition.operator === "below") {
    return wrongNumbers(rules, { ...condition, from: condition.value, to: condition.value })
  }

  if (condition.operator !== "between") return undefined

  return rules.kind === "date" ? wrongDates(condition) : wrongNumbers(rules, condition)
}

const refusalOf = (tenantId: string, rules: FieldRules, condition: ListCondition) => {
  const { field, operator } = condition
  const allowed = operatorsOf(rules)

  if (!allowed.includes(operator)) {
    return new ListConditionRefused({ tenantId, field, wrong: "operator", allowed })
  }

  const expected = wrongValue(rules, condition)

  return expected === undefined
    ? undefined
    : new ListConditionRefused({ tenantId, field, wrong: "value", allowed: expected })
}

/** Refuses an operator or a value that the field does not take, and says what it does take. */
export const requireAllowed = (tenantId: string, rules: FieldRules, condition: ListCondition) => {
  const refused = refusalOf(tenantId, rules, condition)

  return refused === undefined ? Effect.void : Effect.fail(refused)
}

const unknownField = (tenantId: string, field: string, allowed: ReadonlyArray<string>) =>
  new ListConditionRefused({ tenantId, field, wrong: "field", allowed })

/** Every condition that a reader with these fields cannot use, and what it could be instead. */
export const refusalsOf = (
  tenantId: string,
  fields: ReadonlyArray<ListFieldDescription>,
  conditions: ReadonlyArray<ListCondition>,
): ReadonlyArray<ListConditionRefused> =>
  conditions.flatMap((condition) => {
    const field = fields.find(({ key }) => key === condition.field)

    if (field === undefined) {
      return [
        unknownField(
          tenantId,
          condition.field,
          fields.map(({ key }) => key),
        ),
      ]
    }

    const rules = {
      kind: field.kind,
      nullable: field.operators.includes("empty"),
      ...(field.options !== null && { codes: field.options.map(({ code }) => code) }),
      ...(field.currency !== null && { currency: field.currency }),
    }

    return refusalOf(tenantId, rules, condition) ?? []
  })

/** Leaves rows out: "is not", and "is empty" for values that are kept as rows. */
export const isNegative = ({ operator }: ListCondition) => operator === "none_of"

/** The condition on a column, as if it were not negated. `today` is that of the list's owner. */
export const predicateOf = (
  column: SQLWrapper,
  type: "uuid" | "numeric" | "bigint" | "date" | "text",
  condition: ListCondition,
  today: string,
): SQL => {
  // More than 9.5 is more than 9, and less than 9.5 is less than 10.
  const value = (text: string, whole: "floor" | "ceil" = "floor") =>
    type === "bigint"
      ? sql`${sql.raw(whole)}(${text}::numeric)::bigint`
      : sql`${text}::${sql.raw(type)}`

  switch (condition.operator) {
    case "one_of":
    case "none_of":
      return sql`${column} in (${sql.join(
        condition.values.map((id) => value(id)),
        sql`, `,
      )})`
    case "above":
    case "after":
      return sql`${column} > ${value(condition.value)}`
    case "below":
    case "before":
      return sql`${column} < ${value(condition.value, "ceil")}`
    case "between":
      return sql`${column} between ${value(condition.from, "ceil")} and ${value(condition.to)}`
    case "past":
      return sql`${column} < ${value(today)}`
    case "next_days":
      return sql`${column} between ${value(today)} and ${value(addDays(today, condition.days))}`
    case "filled":
      return sql`${column} is not null`
    case "empty":
      return sql`${column} is null`
  }
}

/** The same for a moment in time: a day is the time from its midnight to the next one, in the zone of the list. */
const instantPredicate = (
  column: SQLWrapper,
  condition: ListCondition,
  { today, timeZone }: ListDay,
): SQL => {
  const startOf = (day: string) => sql`(${day}::date::timestamp at time zone ${timeZone}::text)`

  const days = (from: string, to: string) =>
    sql`(${column} >= ${startOf(from)} and ${column} < ${startOf(addDays(to, 1))})`

  switch (condition.operator) {
    case "after":
      return sql`${column} >= ${startOf(addDays(condition.value, 1))}`
    case "before":
      return sql`${column} < ${startOf(condition.value)}`
    case "between":
      return days(condition.from, condition.to)
    case "past":
      return sql`${column} < ${startOf(today)}`
    case "next_days":
      return days(today, addDays(today, condition.days))
    default:
      return predicateOf(column, "date", condition, today)
  }
}

/** Neither false nor unknown; `exists` is never unknown, and only a plain `not` lets its index be used. */
const isNot = (holds: SQL, exists: boolean) =>
  exists ? sql`not ${holds}` : sql`(${holds}) is not true`

type Choice = Extract<ListField, { readonly options: unknown }>

const choicePredicate = ({ options, beside }: Choice, condition: ListCondition): SQL => {
  const codes =
    condition.operator === "one_of" || condition.operator === "none_of"
      ? condition.values
      : Object.keys(options)

  const some = or(...codes.map((code) => options[code]))!
  const holds = beside === undefined ? some : beside(some)

  return condition.operator === "empty" ? isNot(holds, beside !== undefined) : holds
}

const columnType = (field: Exclude<ListField, Choice>) => {
  if (field.kind === "reference") return "uuid"

  if (field.kind === "choice") return "text"

  if (field.kind === "date") return "date"

  return field.kind === "number" && field.whole ? "bigint" : "numeric"
}

/** The day of the list, and the time zone that decides it. */
interface ListDay {
  readonly today: string
  readonly timeZone: string
}

const columnPredicate = (
  field: Exclude<ListField, Choice>,
  condition: ListCondition,
  day: ListDay,
) => {
  if (field.kind === "date" && field.instant) return instantPredicate(field.column, condition, day)

  const holds = predicateOf(field.column, columnType(field), condition, day.today)

  return field.kind === "reference" && field.beside !== undefined ? field.beside(holds) : holds
}

const predicate = (field: ListField, condition: ListCondition, day: ListDay) =>
  "options" in field ? choicePredicate(field, condition) : columnPredicate(field, condition, day)

const isBeside = (field: ListField) => "beside" in field && field.beside !== undefined

/** The codes of a choice, when its owner fixes them. */
export const codesOf = (field: ListField | undefined) =>
  field !== undefined && "options" in field ? Object.keys(field.options) : undefined

const rulesOf = (field: ListField, currency: string | undefined): FieldRules => {
  const codes = codesOf(field)

  return {
    kind: field.kind,
    nullable: field.nullable === true,
    ...(codes !== undefined && { codes }),
    ...(field.kind === "money" && currency !== undefined && { currency }),
  }
}

export const describeField = (
  key: string,
  field: ListField,
  currency: string | undefined,
): ListFieldDescription => ({
  key,
  group: field.line ? "content" : "document",
  kind: field.kind,
  operators: operatorsOf(rulesOf(field, currency)),
  label: null,
  options: codesOf(field)?.map((code) => ({ code, label: null })) ?? null,
  referenceTarget: field.kind === "reference" ? field.target : null,
  currency: field.kind === "money" ? (currency ?? null) : null,
})

/**
 * The conditions of a list on the fields its owner declares, as SQL. `onLine` turns conditions on one line into
 * "the document has such a line". `line` is what one and the same line has to fit, to show the line that matched.
 */
export const compileConditions = Effect.fnUntraced(function* (options: {
  readonly tenantId: string
  readonly fields: ListFields
  readonly conditions: ReadonlyArray<ListCondition>
  readonly today: string
  readonly timeZone: string
  readonly currency: string | undefined
  readonly onLine: (line: SQL) => SQL
}) {
  const { tenantId, fields, onLine } = options
  const where: Array<SQL> = []
  const lines: Array<SQL> = []

  for (const condition of options.conditions) {
    const field = Object.hasOwn(fields, condition.field) ? fields[condition.field] : undefined

    if (field === undefined) {
      return yield* Effect.fail(unknownField(tenantId, condition.field, Object.keys(fields)))
    }

    yield* requireAllowed(tenantId, rulesOf(field, options.currency), condition)
    const holds = predicate(field, condition, options)

    if (isNegative(condition)) {
      // A row without a value is not that value either.
      where.push(field.line ? isNot(onLine(holds), true) : isNot(holds, isBeside(field)))
    } else if (field.line) lines.push(holds)
    else where.push(holds)
  }

  const line = and(...lines)

  if (line !== undefined) where.push(onLine(line))

  return { where, line }
})
