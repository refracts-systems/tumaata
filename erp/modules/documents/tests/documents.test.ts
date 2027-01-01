import { assert, describe, it } from "@effect/vitest"

import type { LotTrace } from "../src/contract.ts"
import { partiesOf } from "../src/lot-trace.ts"
import { arrangeChain, billingState, type FlowNode } from "../src/chain.ts"
import { DocumentsModule } from "../mod.ts"

const node = (overrides: Partial<FlowNode> & Pick<FlowNode, "type" | "id">): FlowNode => ({
  number: null,
  state: "open",
  amount: null,
  date: null,
  ...overrides,
})

describe("documents module", () => {
  // The registry as a whole, including dependencies, is validated in tests/architecture/modules.test.ts.
  it("declares the owners it reads from and its HTTP group", () => {
    assert.strictEqual(DocumentsModule.name, "documents")
    assert.deepStrictEqual(DocumentsModule.dependsOn, [
      "accounting",
      "billing",
      "inventory",
      "party",
      "procurement",
      "product",
      "sales",
      "settlement",
    ])
    assert.deepStrictEqual(DocumentsModule.http, ["Documents"])
  })

  // [INV-TRK-8] ADR-0210: who gave a lot back is not called in a recall.
  it("counts what each party still has of a lot", () => {
    const move = (type: string, quantity: string, partyName: string | null) =>
      ({
        source: { type, id: `${type}-${quantity}-${partyName}` },
        warehouseName: "Main",
        quantity,
        reason: null,
        movedAt: "2026-10-01T00:00:00.000Z",
        document: partyName === null ? "denied" : "shown",
        number: null,
        date: null,
        partyId: partyName === null ? null : `id-${partyName}`,
        partyName,
      }) satisfies LotTrace["moves"][number]

    const moves = [
      move("procurement.receipt", "40", "Pemasok"),
      move("sales.delivery", "-10", "Andi"),
      move("sales.delivery", "-5", "Budi"),
      move("sales.delivery", "-15", "Budi"),
      move("sales.customer_return_receipt", "10", "Andi"),
      move("sales.delivery", "-7", null),
    ]

    const types = new Set(["sales.delivery", "sales.customer_return_receipt"])

    assert.deepStrictEqual(partiesOf(moves, types, -1n), [
      { partyId: "id-Budi", partyName: "Budi", quantity: "20" },
    ])
  })

  it("orders a chain by stage, then date, and marks the requested document", () => {
    const arranged = arrangeChain(
      [
        node({ type: "settlement.payment", id: "p1", date: "2026-10-05" }),
        node({ type: "billing.customer_invoice", id: "i2", number: "INV-2", date: "2026-10-03" }),
        node({ type: "billing.customer_invoice", id: "i1", number: "INV-1", date: "2026-10-02" }),
        node({ type: "sales.order", id: "o1" }),
        node({ type: "sales.quotation", id: "q1" }),
        node({ type: "sales.delivery", id: "d1", date: "2026-10-01" }),
      ],
      "i1",
    )

    assert.deepStrictEqual(
      arranged.map((entry) => entry.id),
      ["q1", "o1", "d1", "i1", "i2", "p1"],
    )
    assert.deepStrictEqual(
      arranged.filter((entry) => entry.current).map((entry) => entry.id),
      ["i1"],
    )
  })

  it("places a purchase return after the receipts and before the bills", () => {
    const arranged = arrangeChain(
      [
        node({ type: "billing.supplier_bill", id: "b1", number: "BILL-1", date: "2026-10-01" }),
        node({ type: "procurement.return", id: "r1", number: "RET-1", date: "2026-10-09" }),
        node({ type: "procurement.receipt", id: "g1", date: "2026-10-08" }),
        node({ type: "procurement.purchase_order", id: "p1" }),
      ],
      "p1",
    )

    assert.deepStrictEqual(
      arranged.map((entry) => entry.id),
      ["p1", "g1", "r1", "b1"],
    )
  })

  it("lists a document once even when two walks reach it", () => {
    const repeated = node({ type: "billing.supplier_bill", id: "b1", number: "BILL-1" })

    assert.strictEqual(arrangeChain([repeated, repeated], "b1").length, 1)
  })

  it("names the state of a billing document from what is still open", () => {
    assert.strictEqual(billingState("billing.customer_invoice", "10.00"), "open")
    assert.strictEqual(billingState("billing.customer_invoice", "0.00"), "settled")
    assert.strictEqual(billingState("billing.customer_credit_note", "-0.00"), "applied")
    assert.strictEqual(billingState("billing.customer_credit_note", "-5.00"), "open")
  })
})
