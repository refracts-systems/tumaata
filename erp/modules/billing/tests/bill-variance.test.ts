import { assert, it } from "@effect/vitest"

import { billContent } from "../src/bill-variance.ts"

const line = (suffix: string, quantity: string, unitPrice: string) => ({
  purchaseOrderLineId: `01890000-0000-7000-8000-00000000000${suffix}`,
  quantity,
  unitPrice,
})

const bill = {
  purchaseOrderId: "01890000-0000-7000-8000-00000000000A",
  billDate: "2026-10-12",
  supplierReference: "SUP-1",
  lines: [line("b", "2", "6.00"), line("c", "1", "1.50")],
}

// [BIL-BILL-2] The approval follows the bill, not how the request spells it.
it("gives the same content for the same bill in another order or spelling", () => {
  assert.strictEqual(
    billContent({
      ...bill,
      purchaseOrderId: bill.purchaseOrderId.toLowerCase(),
      lines: [line("C", "1", "1.50"), line("b", "2", "6.00")],
    }),
    billContent(bill),
  )
  assert.notStrictEqual(
    billContent({ ...bill, lines: [line("b", "1", "6.00"), line("c", "2", "1.50")] }),
    billContent(bill),
  )
})
