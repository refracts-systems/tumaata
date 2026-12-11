import { formatDecimal } from "../../ui/foundations/format.ts"
import type { BillingDocument, PrintFacts } from "./service.ts"

type Line = BillingDocument["lines"][number]

type Issuance = NonNullable<PrintFacts["issuance"]>

export interface LineColumn {
  readonly header: string
  readonly numeric: boolean
  readonly cell: (line: Line) => string
}

/** The line columns Billing releases for a layout, in the order the built-in sheet shows them. */
const lineColumns = new Map<string, LineColumn>([
  ["description", { header: "Description", numeric: false, cell: (line) => line.description }],
  ["quantity", { header: "Quantity", numeric: true, cell: (line) => line.quantity }],
  [
    "unit_price",
    { header: "Unit price", numeric: true, cell: (line) => formatDecimal(line.unitPrice) },
  ],
  ["net_amount", { header: "Net", numeric: true, cell: (line) => formatDecimal(line.netAmount) }],
  ["tax_amount", { header: "Tax", numeric: true, cell: (line) => formatDecimal(line.taxAmount) }],
])

const builtInColumns = [...lineColumns.keys()]

const addressText = (address: NonNullable<Issuance["billingAddress"]>) =>
  [
    address.line1,
    address.line2,
    [address.postalCode, address.city].filter(Boolean).join(" "),
    address.region,
    address.countryCode,
  ]
    .filter(Boolean)
    .join("\n")

/** The optional fields Billing releases, and their value on an issued invoice. */
const optionalFields = new Map<string, (issuance: Issuance) => readonly [string, string | null]>([
  ["due_date", (issuance) => ["Due date", issuance.dueDate]],
  ["payment_terms", (issuance) => ["Payment terms", issuance.paymentTerms]],
  [
    "billing_address",
    (issuance) => [
      "Billing address",
      issuance.billingAddress === null ? null : addressText(issuance.billingAddress),
    ],
  ],
])

/** The settings of the layout a document was issued with, or undefined for the built-in sheet. */
export const printSettings = (facts: PrintFacts | undefined) => facts?.layout?.settings

/** The columns a document prints, in order: its layout's, or the built-in sheet's. */
export const printedColumns = (facts: PrintFacts | undefined): readonly LineColumn[] =>
  (facts?.layout?.settings.columns ?? builtInColumns).flatMap((name) => {
    const column = lineColumns.get(name)

    return column === undefined ? [] : [column]
  })

/** The optional fields a layout chose that the issued invoice has a value for. */
export const printedFields = (
  facts: PrintFacts | undefined,
): ReadonlyArray<{ readonly term: string; readonly value: string }> => {
  const issuance = facts?.issuance

  if (issuance == null) return []

  return (facts?.layout?.settings.fields ?? []).flatMap((name) => {
    const [term, value] = optionalFields.get(name)?.(issuance) ?? ["", null]

    return value === null ? [] : [{ term, value }]
  })
}
