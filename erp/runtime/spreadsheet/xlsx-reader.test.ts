import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { strToU8, zipSync } from "fflate"

import { textCell, textRows, workbook } from "../../../tests/support/xlsx.ts"
import { SpreadsheetReader, SpreadsheetRejected } from "../../../framework/foundation/mod.ts"
import { XlsxReaderLive } from "./xlsx-reader.ts"

const read = (file: Uint8Array, maxRows = 100) =>
  Effect.gen(function* () {
    return yield* (yield* SpreadsheetReader).readFirstSheet(file, maxRows)
  })

const rejection = (file: Uint8Array) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(read(file))

    assert.instanceOf(error, SpreadsheetRejected)

    return error.reason
  })

// The child process needs the real clock.
describe("XLSX reader", () => {
  it.live("reads the first sheet as text and leaves out blank rows", () =>
    Effect.gen(function* () {
      const first = `<row r="1">${textCell("A1", "code")}${textCell("C1", "name")}</row>
        <row r="4">${textCell("A4", "00123")}<c r="B4"><v>22.725000000000001</v></c><c r="C4"><v>8991234567890</v></c></row>`

      const rows = yield* read(workbook(first, textRows(["second sheet"])))

      assert.deepStrictEqual(rows, [
        ["code", "", "name"],
        ["00123", "22.725", "8991234567890"],
      ])
    }).pipe(Effect.provide(XlsxReaderLive)),
  )

  it.live(
    "gives the day of a date cell, and marks a cell that does not hold what the operator sees",
    () =>
      Effect.gen(function* () {
        const cells = `<c r="A1" s="1"><v>46000</v></c><c r="B1" t="b"><v>1</v></c>
        <c r="C1"><v>1.23456789012345E+17</v></c><c r="D1" s="2"><v>123</v></c>${textCell("E1", "x")}<c r="F1" s="1"><v>46000.5</v></c><c r="G1" s="2"><v>12345</v></c>`

        assert.deepStrictEqual(yield* read(workbook(`<row r="1">${cells}</row>`)), [
          [{ date: "2025-12-09" }, null, null, null, "x", null, "12345"],
        ])
      }).pipe(Effect.provide(XlsxReaderLive)),
  )

  it.live("stops at the row limit", () =>
    Effect.gen(function* () {
      assert.lengthOf(yield* read(workbook(textRows(["a"], ["b"], ["c"])), 2), 2)
    }).pipe(Effect.provide(XlsxReaderLive)),
  )

  it.live("refuses files that are not XLSX, are damaged, or are the old XLS format", () =>
    Effect.gen(function* () {
      const whole = workbook(textRows(["a"]))

      const files = [
        new Uint8Array(),
        strToU8("source_id,name"),
        whole.slice(0, whole.length / 2),
        zipSync({ "readme.xml": strToU8("<a/>") }),
        new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      ]

      for (const file of files) assert.strictEqual(yield* rejection(file), "unreadable")
    }).pipe(Effect.provide(XlsxReaderLive)),
  )

  it.live(
    "refuses a small file that unpacks or expands beyond its limits, and keeps working",
    () =>
      Effect.gen(function* () {
        const farRow = workbook(`<row r="999999999">${textCell("A999999999", "x")}</row>`)

        const wide = workbook(
          `<row r="1">${textCell("A1", "x")}</row><row r="2">${textCell("ZZZZZZZ2", "x")}</row>`,
        )

        const unpacks = zipSync({ "xl/workbook.xml": new Uint8Array(33 * 1024 * 1024) })
        const long = workbook(textRows(["y".repeat(1_000_001)]))

        const reasons = yield* Effect.forEach([farRow, wide, unpacks, long], rejection, {
          concurrency: 2,
        })

        assert.deepStrictEqual(reasons, ["too_large", "too_large", "too_large", "too_large"])
        assert.deepStrictEqual(yield* read(workbook(textRows(["still here"]))), [["still here"]])
      }).pipe(Effect.provide(XlsxReaderLive)),
    40_000,
  )
})
