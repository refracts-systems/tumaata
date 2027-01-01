import { sql } from "drizzle-orm"
import { type AnyPgColumn, customType, jsonb, numeric, timestamp } from "drizzle-orm/pg-core"

export const uuidv7 = customType<{ data: string; notNull: true; default: true }>({
  dataType() {
    return "uuid"
  },
})

export const id = () =>
  uuidv7("id")
    .default(sql`uuidv7()`)
    .primaryKey()

export const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).defaultNow().notNull()

export const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()

// NUMERIC(24, 2) leaves four integer-digit positions above the 18-digit
// public amount boundary while preserving exact decimal storage.
export const money = (name: string) => numeric(name, { precision: 24, scale: 2 }).notNull()

/** A JSON value, as a `jsonb` column stores it. */
export type JsonValue = null | number | boolean | string | JsonArray | JsonObject

export interface JsonArray extends ReadonlyArray<JsonValue> {}

export interface JsonObject {
  readonly [key: string]: JsonValue
}

/** A `jsonb` column typed as JSON rather than `unknown`. */
export const json = (name: string) => jsonb(name).$type<JsonValue>()

/** What the search box of a list of numbered documents reads. A draft has no number yet. */
export const numberText = (table: { readonly number: AnyPgColumn }) =>
  sql`coalesce(${table.number}, '')`
