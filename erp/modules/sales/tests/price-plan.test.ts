import { assert, describe, it } from "@effect/vitest"

import { priceOn, pricesInEffect, upcomingPrices } from "../src/price-plan.ts"

const regular = (effectiveFrom: string, unitPrice: string | null) => ({
  effectiveFrom,
  effectiveTo: null,
  unitPrice,
})

const promo = { effectiveFrom: "2027-01-10", effectiveTo: "2027-01-31", unitPrice: "8.00" }

// [SAL-PRICE-1]
describe("the price in effect", () => {
  it("applies a regular price from its start date until the next one starts", () => {
    // Unsorted on purpose: the start date decides, not the order of the rows.
    const rows = [regular("2027-01-15", "11.00"), regular("1970-01-01", "10.00")]

    assert.isUndefined(priceOn(rows, "1969-12-31"))
    assert.strictEqual(priceOn(rows, "2027-01-14")?.unitPrice, "10.00")
    assert.strictEqual(priceOn(rows, "2027-01-15")?.unitPrice, "11.00")
  })

  it("prefers a temporary price through its last day, then returns to the regular one", () => {
    // The regular price of 15 January starts during the temporary one and applies after it.
    const rows = [promo, regular("1970-01-01", "10.00"), regular("2027-01-15", "11.00")]

    for (const [date, expected] of [
      ["2027-01-09", "10.00"],
      ["2027-01-10", "8.00"],
      ["2027-01-15", "8.00"],
      ["2027-01-31", "8.00"],
      ["2027-02-01", "11.00"],
    ] as const) {
      assert.strictEqual(priceOn(rows, date)?.unitPrice, expected, date)
    }
  })

  it("lists each later day on which the price starts or a temporary price has ended", () => {
    assert.deepStrictEqual(upcomingPrices([regular("1970-01-01", "10.00"), promo], "2027-01-10"), [
      { effectiveFrom: "2027-02-01", unitPrice: "10.00" },
    ])
    assert.deepStrictEqual(upcomingPrices([promo], "2027-01-01"), [
      { effectiveFrom: "2027-01-10", unitPrice: "8.00" },
      { effectiveFrom: "2027-02-01", unitPrice: null },
    ])
  })

  it("leaves out products without a price, and does not bring back a removed one", () => {
    const rows = [
      { productId: "a", ...regular("1970-01-01", "10.00") },
      { productId: "a", ...regular("2027-01-05", null) },
      { productId: "b", ...regular("1970-01-01", "5") },
      // A list without a price of the product joins as an empty row.
      { productId: null, effectiveFrom: null, effectiveTo: null, unitPrice: null },
    ]

    assert.deepStrictEqual(Object.fromEntries(pricesInEffect(rows, "2027-01-04")), {
      a: "10.00",
      b: "5.00",
    })
    assert.deepStrictEqual(Object.fromEntries(pricesInEffect(rows, "2027-01-05")), { b: "5.00" })
  })
})
