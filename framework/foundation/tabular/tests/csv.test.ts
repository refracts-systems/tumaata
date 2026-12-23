import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { parseCsv } from "../mod.ts"

const parse = (text: string) =>
  parseCsv(text, (names) => names.includes("source_id")).pipe(Effect.map(({ records }) => records))

describe("parseCsv", () => {
  it.effect(
    "reads quoted fields, escaped quotes, embedded newlines, mixed line ends, and a byte order mark",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          yield* parse('\uFEFFa,b\r\n"x, ""y""","line\nbreak"\r\n\r\nlast,\n""\none\rtwo'),
          [["a", "b"], ['x, "y"', "line\nbreak"], ["last", ""], ["one"], ["two"]],
        )
      }),
  )

  it.effect("rejects an unterminated quote and a stray quote", () =>
    Effect.gen(function* () {
      for (const damaged of ['a,"b', 'a,b"c', '"a"b,c']) {
        assert.strictEqual((yield* Effect.flip(parse(damaged)))._tag, "CsvMalformed")
      }
    }),
  )

  it.effect("takes the separator from the header, so the other one is text in the rows", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* parse('"source_id";"name"\r\nC-1;PT Maju, Tbk\r\n'), [
        ["source_id", "name"],
        ["C-1", "PT Maju, Tbk"],
      ])
      assert.deepStrictEqual(yield* parse("source_id,name\nC-1,A;B"), [
        ["source_id", "name"],
        ["C-1", "A;B"],
      ])
    }),
  )
})
