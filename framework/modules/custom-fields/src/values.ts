import * as Predicate from "effect/Predicate"

import {
  type CustomFieldDefinition,
  type CustomFieldValue,
  maxCustomFieldReferences,
} from "./contract.ts"

const isCalendarDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false

  const parsed = new Date(`${value}T00:00:00.000Z`)

  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
}

type Value = Exclude<CustomFieldValue, null>

const isUuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

/** The document ids of a stored or submitted reference value. */
export const referencedIds = (value: CustomFieldValue | undefined): ReadonlyArray<string> => {
  if (value === undefined || value === null || Predicate.isBoolean(value)) return []

  return Predicate.isString(value) ? [value] : value
}

const isReference = (value: Value, many: boolean) => {
  if (Predicate.isBoolean(value) || Predicate.isString(value) === many) return false
  const ids = referencedIds(value)

  return (
    ids.length > 0 &&
    ids.length <= maxCustomFieldReferences &&
    ids.every(isUuid) &&
    new Set(ids.map((id) => id.toLowerCase())).size === ids.length
  )
}

type Kinds = Readonly<
  Record<
    CustomFieldDefinition["kind"],
    (value: Value, definition: CustomFieldDefinition, current: CustomFieldValue) => boolean
  >
>

const kinds: Kinds = {
  text: (value) => Predicate.isString(value) && /\S/.test(value) && value.length <= 500,
  number: (value) => Predicate.isString(value) && /^-?\d{1,18}(\.\d{1,6})?$/.test(value),
  date: (value) => Predicate.isString(value) && isCalendarDate(value),
  boolean: (value) => Predicate.isBoolean(value),
  // A retired option stays on the documents that have it.
  choice: (value, definition, current) =>
    Predicate.isString(value) && (value === current || (definition.choices ?? []).includes(value)),
  reference: (value, definition) => isReference(value, definition.many),
}

/** What a reference has to be, in words. */
export const expectedReference = ({ referenceTarget, many }: CustomFieldDefinition) =>
  many
    ? `a list of 1 to ${maxCustomFieldReferences} different ids of active ${referenceTarget} documents`
    : `the id of an active ${referenceTarget} document`

/** What a value of this field has to be, in words, or undefined when the value fits. */
export const mismatch = (
  definition: CustomFieldDefinition,
  value: Value,
  current: CustomFieldValue,
): string | undefined =>
  kinds[definition.kind](value, definition, current)
    ? undefined
    : {
        text: "non-empty text of at most 500 characters",
        number: "a number with at most six decimals",
        date: "a calendar date as YYYY-MM-DD",
        boolean: "true or false",
        choice: `one of ${(definition.choices ?? []).join(", ")}`,
        reference: expectedReference(definition),
      }[definition.kind]
