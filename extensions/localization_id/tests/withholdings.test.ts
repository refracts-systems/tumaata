import { assert, describe, it } from "@effect/vitest"

import { withheldAmount } from "../src/withholding-rules.ts"

describe("Income tax withheld", () => {
  it("is in whole rupiah, rounded down, and doubled at twice the rate", () => {
    const of = (base: bigint, rate: string, doubled = false) =>
      withheldAmount({ base, rate, doubled })

    assert.deepStrictEqual(of(100_000_00n, "2.0000"), { rate: "2.0000", amount: 2_000_00n })
    assert.deepStrictEqual(of(100_000_00n, "2.0000", true), { rate: "4.0000", amount: 4_000_00n })
    assert.deepStrictEqual(of(99_999_99n, "2.0000"), { rate: "2.0000", amount: 1_999_00n })
    assert.deepStrictEqual(of(1_000_000_00n, "1.7500").amount, 17_500_00n)
    assert.deepStrictEqual(of(49_00n, "2.0000").amount, 0n)
  })
})
