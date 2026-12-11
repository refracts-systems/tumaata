import { assert, describe, it } from "@effect/vitest"
import { printedColumns, printedFields } from "./print-layout.ts"
import type { PrintFacts } from "./service.ts"

const layout = (fields: string[], columns: string[]): PrintFacts["layout"] => ({
  version: 1,
  settings: { headerText: null, footerText: null, fields, columns, paperSize: "A4" },
})

const issuance: NonNullable<PrintFacts["issuance"]> = {
  dueDate: "2026-11-23",
  paymentTerms: null,
  billingAddress: {
    line1: "Jl. Sudirman 1",
    line2: null,
    city: "Jakarta",
    region: null,
    postalCode: "10220",
    countryCode: "ID",
  },
}

const headers = (facts: PrintFacts | undefined) =>
  printedColumns(facts).map((column) => column.header)

describe("print layout", () => {
  it("prints the built-in columns without a layout, and the layout's columns in its order", () => {
    assert.deepStrictEqual(headers(undefined), [
      "Description",
      "Quantity",
      "Unit price",
      "Net",
      "Tax",
    ])
    assert.deepStrictEqual(
      headers({ layout: layout([], ["net_amount", "description", "retired"]), issuance: null }),
      ["Net", "Description"],
    )
  })

  it("shows the chosen fields the invoice has a value for", () => {
    assert.deepStrictEqual(
      printedFields({
        layout: layout(["billing_address", "payment_terms", "due_date"], ["description"]),
        issuance,
      }),
      [
        { term: "Billing address", value: "Jl. Sudirman 1\n10220 Jakarta\nID" },
        { term: "Due date", value: "2026-11-23" },
      ],
    )
    assert.deepStrictEqual(printedFields({ layout: null, issuance }), [])
    assert.deepStrictEqual(
      printedFields({ layout: layout(["due_date"], ["description"]), issuance: null }),
      [],
    )
  })
})
