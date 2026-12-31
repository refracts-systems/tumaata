import { assert, describe, it } from "@effect/vitest"
import { sql } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"

import {
  compileConditions,
  describeField,
  type ListCondition,
  ListConditionRefused,
  type ListFields,
} from "../mod.ts"

const fields: ListFields = {
  supplier: { kind: "reference", target: "party.party", column: sql`party_id` },
  total: { kind: "money", column: sql`total` },
  due: { kind: "date", nullable: true, column: sql`due` },
  state: { kind: "choice", options: { open: sql`amount > 0`, settled: sql`amount = 0` } },
  "line.product": {
    kind: "reference",
    target: "product.product",
    column: sql`product_id`,
    line: true,
  },
  "line.quantity": { kind: "number", column: sql`quantity`, line: true },
}

const id = "019c0000-0000-7000-8000-000000000001"
const dialect = new PgDialect()

const compile = (...conditions: ReadonlyArray<ListCondition>) =>
  compileConditions({
    tenantId: id,
    fields,
    conditions,
    today: "2026-12-31",
    timeZone: "Asia/Jakarta",
    currency: "IDR",
    onLine: (line) => sql`has(${line})`,
  }).pipe(Effect.map(({ where }) => where.map((part) => dialect.sqlToQuery(part))))

const refusal = (condition: ListCondition) =>
  Effect.flip(compile(condition)).pipe(
    Effect.map((refused) => {
      assert.instanceOf(refused, ListConditionRefused)

      return [refused.wrong, refused.allowed] as const
    }),
  )

describe("list conditions", () => {
  it.effect("puts the conditions on lines on one and the same line", () =>
    Effect.gen(function* () {
      const found = yield* compile(
        { field: "line.product", operator: "one_of", values: [id] },
        { field: "total", operator: "above", value: "10.00", currency: "IDR" },
        { field: "line.quantity", operator: "above", value: "100" },
        { field: "line.product", operator: "none_of", values: [id] },
      )

      assert.deepStrictEqual(
        found.map(({ sql: text }) => text),
        [
          "total > $1::numeric",
          "not has(product_id in ($1::uuid))",
          "has(((product_id in ($1::uuid)) and (quantity > $2::numeric)))",
        ],
      )
    }),
  )

  it.effect("keeps a relative day relative to the list's own today", () =>
    Effect.gen(function* () {
      const [soon, late, none] = yield* compile(
        { field: "due", operator: "next_days", days: 7 },
        { field: "due", operator: "past" },
        { field: "due", operator: "empty" },
      )

      assert.deepStrictEqual(soon!.params, ["2026-12-31", "2027-01-07"])
      assert.deepStrictEqual(late!.params, ["2026-12-31"])
      assert.strictEqual(none!.sql, "due is null")
    }),
  )

  it.effect("refuses what the list does not have and says what it has", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* refusal({ field: "constructor", operator: "filled" }), [
        "field",
        Object.keys(fields),
      ])
      assert.deepStrictEqual(yield* refusal({ field: "total", operator: "empty" }), [
        "operator",
        ["above", "below", "between"],
      ])
      assert.deepStrictEqual(
        yield* refusal({ field: "state", operator: "one_of", values: ["open", "late"] }),
        ["value", ["open", "settled"]],
      )
      // An amount without its currency, or in another one, is never compared.
      assert.deepStrictEqual(yield* refusal({ field: "total", operator: "above", value: "1" }), [
        "value",
        ["IDR"],
      ])
      assert.deepStrictEqual(
        yield* refusal({ field: "total", operator: "above", value: "1", currency: "USD" }),
        ["value", ["IDR"]],
      )
      assert.deepStrictEqual(
        yield* refusal({ field: "due", operator: "between", from: "2027-01-02", to: "2027-01-01" }),
        ["value", ["two dates in their order"]],
      )
      assert.deepStrictEqual(
        yield* refusal({ field: "line.quantity", operator: "between", from: "10", to: "9" }),
        ["value", ["numbers in their order"]],
      )
    }),
  )

  it("describes a field for the screen, the address, and an agent", () => {
    assert.deepStrictEqual(describeField("due", fields["due"]!, "IDR"), {
      key: "due",
      group: "document",
      kind: "date",
      operators: ["past", "next_days", "before", "after", "between", "filled", "empty"],
      label: null,
      options: null,
      referenceTarget: null,
      currency: null,
    })
    assert.deepInclude(describeField("line.product", fields["line.product"]!, "IDR"), {
      group: "content",
      referenceTarget: "product.product",
    })
  })
})
