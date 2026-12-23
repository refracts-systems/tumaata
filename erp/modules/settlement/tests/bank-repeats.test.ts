import { assert, describe, it } from "@effect/vitest"

import { findRepeatedLines } from "../src/bank-repeats.ts"

const line = (
  name: string,
  bookingDate: string,
  amount: string,
  description = "Fee",
  reference: string | null = null,
) => ({ name, bookingDate, amount, description, reference })

const pairs = (
  stored: ReadonlyArray<ReturnType<typeof line>>,
  added: ReadonlyArray<ReturnType<typeof line>>,
) => findRepeatedLines(stored, added).map((pair) => [pair.line.name, pair.earlier.name])

describe("repeated bank lines", () => {
  // [SET-BANK-4]
  it("finds nothing in one file, however often a line occurs in it", () => {
    assert.deepStrictEqual(
      pairs([], [line("a", "2026-10-01", "-6.50"), line("b", "2026-10-01", "-6.50")]),
      [],
    )
  })

  // [SET-BANK-4]
  it("counts equal lines, so a later file adds only what is new", () => {
    const noon = [line("n1", "2026-10-01", "-6.50"), line("n2", "2026-10-01", "-6.50")]

    const fullDay = [
      line("f1", "2026-10-01", "-6.50"),
      line("f2", "2026-10-01", "-6.50"),
      line("f3", "2026-10-01", "-6.50"),
    ]

    assert.deepStrictEqual(pairs(noon, fullDay), [
      ["f1", "n1"],
      ["f2", "n2"],
    ])
  })

  // [SET-BANK-4]
  it("pairs the same text first, and other wording of the same day and amount after it", () => {
    const stored = [
      line("rent", "2026-10-01", "100.00", "Rent"),
      line("deposit", "2026-10-01", "100.00", "Deposit", "D-1"),
    ]

    const added = [
      line("reworded", "2026-10-01", "100", "TRSF RENT"),
      line("same", "2026-10-01", "100", "Deposit", "D-1"),
      line("extra", "2026-10-01", "100", "Other"),
    ]

    assert.deepStrictEqual(pairs(stored, added), [
      ["same", "deposit"],
      ["reworded", "rent"],
    ])
  })

  // [SET-BANK-4]
  it("never pairs another day, another amount, or the other direction", () => {
    assert.deepStrictEqual(
      pairs(
        [line("a", "2026-10-01", "5.00")],
        [
          line("day", "2026-10-02", "5.00"),
          line("amount", "2026-10-01", "5.01"),
          line("direction", "2026-10-01", "-5.00"),
        ],
      ),
      [],
    )
  })
})
