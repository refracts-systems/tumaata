import { assert, describe, it } from "@effect/vitest"

import type { DeliveredWork } from "../../sales/mod.ts"
import { type InvoicedUnits, selectDue } from "../src/combined-invoices.ts"

const work = (
  deliveryId: string,
  chargeableFrom: string | null,
  chargeable: string,
  delivered = chargeable,
): DeliveredWork => ({
  customerId: "customer",
  orderId: "order",
  orderNumber: "SO/1",
  orderLineId: "line",
  deliveryId,
  deliveryNumber: deliveryId,
  chargeableFrom,
  delivered,
  chargeable,
})

const select = (
  works: ReadonlyArray<DeliveredWork>,
  invoiced: ReadonlyArray<readonly [deliveryId: string | null, units: bigint]> = [],
  excluded: ReadonlyArray<string> = [],
) => {
  const rows = invoiced.map(([deliveryId, units]): InvoicedUnits => ({
    orderLineId: "line",
    deliveryId,
    units,
  }))

  const { taken, leftOut } = selectDue(works, rows, {
    through: "2026-12-31",
    excluded: new Set(excluded),
  })

  return {
    taken: taken.map((line) => [line.work.deliveryId, Number(line.units)]),
    leftOut: leftOut.map((line) => [line.work.deliveryId, Number(line.units), line.reason]),
  }
}

// [BIL-MONTH-1] ADR-0200
describe("what a combined invoice takes", () => {
  const a = work("A", "2026-12-05", "5")
  const b = work("B", "2026-12-20", "5")

  it("takes each delivery up to the cutoff and says why the others stay", () => {
    assert.deepStrictEqual(
      select([a, b, work("C", "2027-01-02", "4"), work("D", null, "0", "3")], [], ["B"]),
      {
        taken: [["A", 5]],
        leftOut: [
          ["D", 3, "not_proven"],
          ["B", 5, "excluded"],
          ["C", 4, "after_cutoff"],
        ],
      },
    )
  })

  it("keeps the deliveries an earlier invoice named or, without a name, the oldest off it", () => {
    assert.deepStrictEqual(select([a, b], [["B", 5n]]).taken, [["A", 5]])
    assert.deepStrictEqual(select([a, b], [[null, 6n]]).taken, [["B", 4]])
  })

  it("never charges again what a return credited on the invoice line of another delivery", () => {
    // Both were invoiced; 2 of A came back, and the credit was taken from the newest line, B.
    assert.deepStrictEqual(
      select(
        [work("A", "2026-12-05", "3"), b],
        [
          ["A", 5n],
          ["B", 3n],
        ],
      ).taken,
      [],
    )
  })
})
