import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { runMigrations } from "../../../platform/mod.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { matchesWords, searchWords } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

const names = [
  "PT Café Maju-Jaya",
  "O'Brien & Söhne GmbH",
  'WIDGET-100 Baut 1/2"',
  "株式会社トヨタ",
  "ПАО Газпром",
  "finance@pembeli.test",
]

const searches: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ["maj", [names[0]!]],
  ["CAFE jay", [names[0]!]],
  ["pt café", [names[0]!]],
  // The middle of a word, a word that is not there, and less than three letters find nothing.
  ["aju", []],
  ["maju mundur", []],
  ["pt", []],
  ["sohne", [names[1]!]],
  ["brien", [names[1]!]],
  ["widget 100", [names[2]!]],
  ["トヨ", [names[3]!]],
  ["газ", [names[4]!]],
  ["pembeli", [names[5]!]],
  // Nothing in a search is an operator.
  ["maju' | 'x", []],
  ["%", []],
]

it("takes every name when nothing is searched for", () => {
  assert.isTrue(matchesWords(" ", names[0]!))
})

it("finds a name by the start of its words", () => {
  for (const [search, found] of searches) {
    assert.deepStrictEqual(
      names.filter((name) => matchesWords(search, name)),
      found,
      search,
    )
  }
})

it.effect.skipIf(databaseUrl === undefined)("finds the same names in the database", () =>
  withTemporaryDatabase(databaseUrl!, (client) =>
    Effect.gen(function* () {
      yield* runMigrations(client)

      for (const name of names) {
        const [row] = yield* Effect.promise(
          () => client<{ words: string[] }[]>`select system.search_words(${name}) as words`,
        )

        assert.deepStrictEqual(row?.words, searchWords(name), name)
      }

      for (const [search, found] of searches) {
        const rows = yield* Effect.promise(
          () => client<{ name: string }[]>`
            select name from unnest(${names}::text[]) with ordinality as given(name, position)
            where system.search_vector(name) @@ system.search_query(${search}) order by position
          `,
        )

        assert.deepStrictEqual(
          rows.map(({ name }) => name),
          found,
          search,
        )
      }
    }),
  ),
)
