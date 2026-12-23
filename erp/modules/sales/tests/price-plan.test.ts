import { assert, describe, it } from "@effect/vitest"

import { planPrice } from "../src/price-plan.ts"

const stored = [
  { effectiveFrom: "1970-01-01", unitPrice: "10.00" },
  { effectiveFrom: "2027-01-05", unitPrice: "11.00" },
  { effectiveFrom: "2027-02-01", unitPrice: "12.00" },
]

const change = {
  effectiveFrom: "2027-01-01",
  effectiveTo: undefined,
  unitPrice: "8.00",
  expectedPrice: "10.00",
}

// [SAL-PRICE-2]
describe("planning a price change", () => {
  it("starts a price without an end as one row", () => {
    assert.deepStrictEqual(planPrice(stored, change), [
      { effectiveFrom: "2027-01-01", unitPrice: "8.00" },
    ])
  })

  it("returns from a temporary price to the one that would have applied", () => {
    const after = (effectiveTo: string, rows = stored) =>
      planPrice(rows, { ...change, effectiveTo })?.slice(1)

    assert.deepStrictEqual(after("2027-01-03"), [
      { effectiveFrom: "2027-01-04", unitPrice: "10.00" },
    ])
    // The price of 5 January starts inside the period, so it is the one to return to.
    assert.deepStrictEqual(after("2027-01-31", stored.slice(0, 2)), [
      { effectiveFrom: "2027-02-01", unitPrice: "11.00" },
    ])
    // A price that already starts on the day after is kept.
    assert.deepStrictEqual(after("2027-01-31"), [])
  })

  it("ends a temporary price without an earlier one with no price", () => {
    assert.deepStrictEqual(
      planPrice([], { ...change, effectiveTo: "2027-01-31", expectedPrice: null }),
      [
        { effectiveFrom: "2027-01-01", unitPrice: "8.00" },
        { effectiveFrom: "2027-02-01", unitPrice: null },
      ],
    )
  })

  it("refuses a price that is no longer the one the caller saw, but not a repeated save", () => {
    assert.isUndefined(planPrice(stored, { ...change, expectedPrice: "9.00" }))
    assert.isUndefined(planPrice(stored, { ...change, expectedPrice: null }))
    assert.isDefined(planPrice(stored, { ...change, unitPrice: "10.00", expectedPrice: "9.00" }))
  })
})
