import { assert, describe, it } from "@effect/vitest"

import { eliminate, less, type RecordedSide } from "../src/elimination.ts"

const side = (
  legalEntityId: string,
  amounts: Readonly<Record<string, string>> | null,
  rate: string | null = "1",
): RecordedSide => ({
  legalEntityId,
  rate,
  amounts: amounts === null ? null : new Map(Object.entries(amounts)),
})

describe("intercompany elimination (ADR-0139)", () => {
  it("eliminates an agreed amount with a zero difference", () => {
    assert.deepStrictEqual(
      eliminate(
        [side("a", { b: "40.00" }), side("b", {})],
        [side("a", {}), side("b", { a: "40.00" })],
      ),
      {
        lines: [
          {
            sellerId: "a",
            buyerId: "b",
            sellerAmount: "40.00",
            buyerAmount: "40.00",
            eliminated: "40.00",
            difference: "0.00",
          },
        ],
        eliminated: "40.00",
        complete: true,
      },
    )
  })

  it("compares each pair after translation and eliminates its smaller side", () => {
    const result = eliminate(
      [side("a", { b: "160000.00" }), side("b", { a: "2.00" }, "15000")],
      [side("a", { b: "45000.00" }), side("b", { a: "10.00" }, "15000")],
    )

    // Offsetting differences of two pairs do not hide each other.
    assert.deepStrictEqual(
      result.lines.map((line) => [
        line.sellerAmount,
        line.buyerAmount,
        line.eliminated,
        line.difference,
      ]),
      [
        ["160000.00", "150000.00", "150000.00", "10000.00"],
        ["30000.00", "45000.00", "30000.00", "-15000.00"],
      ],
    )
    assert.strictEqual(result.eliminated, "180000.00")
  })

  it("eliminates nothing when one side recorded nothing or the signs differ", () => {
    const pair = (seller: string, buyer: string) =>
      eliminate([side("a", { b: seller }), side("b", {})], [side("a", {}), side("b", { a: buyer })])

    assert.strictEqual(pair("40.00", "0.00").eliminated, "0.00")
    assert.strictEqual(pair("40.00", "0.00").lines[0]!.difference, "40.00")
    assert.strictEqual(pair("40.00", "-5.00").eliminated, "0.00")
    // More credited than invoiced on both sides: the one nearer zero.
    assert.strictEqual(pair("-8.00", "-5.00").eliminated, "-5.00")
    assert.strictEqual(less("-8.00", "-5.00"), "-3.00")
  })

  it("eliminates nothing against a side that is unknown and says it is incomplete", () => {
    for (const unknown of [side("b", null), side("b", { a: "40.00" }, null)]) {
      const result = eliminate([side("a", { b: "40.00" }), side("b", {})], [side("a", {}), unknown])

      assert.isFalse(result.complete)
      assert.strictEqual(result.eliminated, "0.00")
      assert.deepStrictEqual(
        [result.lines[0]!.sellerAmount, result.lines[0]!.buyerAmount, result.lines[0]!.difference],
        ["40.00", null, null],
      )
    }
  })
})
