import * as Effect from "effect/Effect"

import type { ListViewOwner } from "../../../../framework/modules/list-views/mod.ts"
import { BillingCapabilities } from "./capabilities.ts"
import { BillListService, CreditNoteLists, InvoiceListService } from "./bill-list-contract.ts"

const configure = BillingCapabilities.listViewConfigure

/** The views of the lists of Billing (BIL-LIST-4). */
export const billingListViews = Effect.gen(function* () {
  const bills = yield* BillListService
  const invoices = yield* InvoiceListService
  const creditNotes = yield* CreditNoteLists

  const owners: ReadonlyArray<ListViewOwner> = [
    {
      list: "billing.supplier_bill",
      read: BillingCapabilities.documentRead,
      configure,
      columns: [
        "number",
        "supplier_reference",
        "supplier",
        "bill_date",
        "due_date",
        "total",
        "open_amount",
      ],
      builtIn: [
        { id: "unpaid", conditions: [{ field: "payment", operator: "one_of", values: ["open"] }] },
        {
          id: "overdue",
          conditions: [
            { field: "payment", operator: "one_of", values: ["open"] },
            { field: "due_date", operator: "past" },
          ],
        },
        {
          id: "due_in_7_days",
          conditions: [
            { field: "payment", operator: "one_of", values: ["open"] },
            { field: "due_date", operator: "next_days", days: 7 },
          ],
        },
        // Whether a hold has ended by an approval is known to Approvals only (BIL-LIST-1).
        {
          id: "held_when_posted",
          conditions: [
            { field: "payment", operator: "one_of", values: ["open"] },
            { field: "held_for", operator: "filled" },
          ],
        },
      ],
      fields: bills.fields,
    },
    {
      list: "billing.customer_invoice",
      read: BillingCapabilities.documentRead,
      configure,
      columns: ["number", "customer", "invoice_date", "due_date", "total", "open_amount"],
      builtIn: [
        { id: "unpaid", conditions: [{ field: "payment", operator: "one_of", values: ["open"] }] },
        {
          id: "overdue",
          conditions: [
            { field: "payment", operator: "one_of", values: ["open"] },
            { field: "due_date", operator: "past" },
          ],
        },
        {
          id: "due_in_7_days",
          conditions: [
            { field: "payment", operator: "one_of", values: ["open"] },
            { field: "due_date", operator: "next_days", days: 7 },
          ],
        },
      ],
      fields: invoices.fields,
    },
    {
      list: "billing.customer_credit_note",
      read: BillingCapabilities.documentRead,
      configure,
      columns: ["number", "customer", "credit_date", "total", "open_amount", "credited"],
      builtIn: [
        { id: "with_a_rest", conditions: [{ field: "use", operator: "one_of", values: ["rest"] }] },
      ],
      fields: creditNotes.customer.fields,
    },
    {
      list: "billing.supplier_credit_note",
      read: BillingCapabilities.documentRead,
      configure,
      columns: [
        "number",
        "supplier_reference",
        "supplier",
        "credit_date",
        "total",
        "open_amount",
        "credited",
      ],
      builtIn: [
        { id: "with_a_rest", conditions: [{ field: "use", operator: "one_of", values: ["rest"] }] },
      ],
      fields: creditNotes.supplier.fields,
    },
  ]

  return owners
})
