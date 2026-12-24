import { assert, describe, it } from "@effect/vitest"

import { unbilledOrders, valuesByCurrency } from "../src/pipeline.ts"

describe("flow board values", () => {
  it("never adds up two currencies", () => {
    assert.deepStrictEqual(
      valuesByCurrency(
        [
          { currency: null, amount: "10.50" },
          { currency: "USD", amount: "3.00" },
          { currency: "IDR", amount: "0.25" },
        ],
        "IDR",
      ),
      [
        { currency: "IDR", amount: "10.75" },
        { currency: "USD", amount: "3.00" },
      ],
    )
  })

  it("values only what is left to bill, the oldest order first", () => {
    const order = (id: string, firstDate: string, quantity: string) => ({
      id,
      firstDate,
      currency: null,
      lines: [
        { lineId: `${id}-1`, quantity, unitPrice: "2.50" },
        // Billed for more than was moved: it takes nothing off the other line.
        { lineId: `${id}-2`, quantity: "1", unitPrice: "100.00" },
      ],
    })

    const billed = new Map([
      ["b-1", 1n],
      ["a-2", 5n],
      ["b-2", 5n],
      ["c-1", 4n],
      ["c-2", 1n],
    ])

    assert.deepStrictEqual(
      unbilledOrders(
        [
          order("a", "2026-10-03", "2"),
          order("b", "2026-10-01", "4"),
          order("c", "2026-10-02", "4"),
        ],
        billed,
      ),
      [
        { id: "b", date: "2026-10-01", value: "7.50", currency: null },
        { id: "a", date: "2026-10-03", value: "5.00", currency: null },
      ],
    )
  })
})
