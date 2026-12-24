import { assert, describe, it } from "@effect/vitest"

import type { KpiTarget } from "../mod.ts"
import { compareWithTarget, statusOfTarget, targetFor } from "../src/targets.ts"

const version = (
  number: number,
  fromPeriod: string,
  toPeriod: string | null,
  amount: string | null = "100.00",
): KpiTarget => ({
  id: "018f5000-0000-7000-8000-000000000001",
  kpi: "netSales",
  version: number,
  fromPeriod,
  toPeriod,
  amount,
  currency: "IDR",
  direction: "at_least",
  tolerancePercent: 10,
  reason: "Rencana 2026",
  setBy: "director",
  setAt: "2026-01-02T00:00:00.000Z",
  corrects: false,
})

// [INS-TARGET-1] ADR-0201
describe("KPI targets", () => {
  it("keeps the target of a month when a later version starts after it", () => {
    const versions = [version(1, "2026-01", null), version(2, "2026-10", null, "150.00")]

    const amounts = ["2025-12", "2026-09", "2026-10", "2027-03"].map(
      (period) => targetFor(versions, period)?.amount,
    )

    assert.deepStrictEqual(amounts, [undefined, "100.00", "150.00", "150.00"])
  })

  it("returns to the version below once the months of the later one are over", () => {
    const versions = [version(1, "2026-01", null), version(2, "2026-03", "2026-04", null)]

    assert.deepStrictEqual(
      ["2026-02", "2026-03", "2026-05"].map((period) => targetFor(versions, period)?.version),
      [1, 2, 1],
    )
    assert.isNull(
      statusOfTarget(targetFor(versions, "2026-03"), { value: "5.00", currency: "IDR" }, true),
    )
  })

  it("compares in the direction of the target, with the tolerance counted as near", () => {
    const against = (direction: KpiTarget["direction"]) => (value: string) =>
      compareWithTarget(value, { amount: "100.00", direction, tolerancePercent: 10 })

    assert.deepStrictEqual(["100.00", "90.00", "89.99", "-5.00"].map(against("at_least")), [
      "met",
      "near",
      "missed",
      "missed",
    ])
    assert.deepStrictEqual(["100.00", "110.00", "110.01"].map(against("at_most")), [
      "met",
      "near",
      "missed",
    ])
  })

  it("says unknown for a figure that is missing or in another currency", () => {
    const target = version(1, "2026-01", null)

    for (const figure of [
      { value: null, currency: "IDR" },
      { value: "100.00", currency: "USD" },
    ]) {
      const status = statusOfTarget(target, figure, false)
      assert.deepStrictEqual([status?.result, status?.difference], ["unknown", null])
    }

    const status = statusOfTarget(target, { value: "80.00", currency: "IDR" }, false)
    assert.deepStrictEqual(
      [status?.result, status?.difference, status?.final],
      ["missed", "-20.00", false],
    )
  })
})
