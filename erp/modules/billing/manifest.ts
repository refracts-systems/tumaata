import { defineModule } from "../../../framework/modules/module/mod.ts"
import { BillingCapabilities } from "./src/capabilities.ts"
import { customerInvoiceTemplates } from "./src/invoice-form.ts"
import { BillingInvoiceIssuedEvent } from "./src/events.ts"

export const BillingModule = defineModule({
  name: "billing",
  layer: "erp",
  dependsOn: ["accounting", "party", "process", "procurement", "product", "sales", "tax"],
  schemas: ["billing"],
  capabilities: BillingCapabilities,
  objects: [
    {
      type: "billing.customer_invoice",
      words: { id: "Faktur penjualan", en: "Customer invoice" },
      read: BillingCapabilities.documentRead,
    },
    {
      type: "billing.customer_credit_note",
      words: { id: "Nota kredit penjualan", en: "Customer credit note" },
      read: BillingCapabilities.documentRead,
    },
    {
      type: "billing.supplier_bill",
      words: { id: "Tagihan pemasok", en: "Supplier bill" },
      read: BillingCapabilities.documentRead,
    },
    {
      type: "billing.supplier_credit_note",
      words: { id: "Nota kredit pemasok", en: "Supplier credit note" },
      read: BillingCapabilities.documentRead,
    },
    {
      type: "billing.supplier_bill_variance",
      words: { id: "Selisih tagihan pemasok", en: "Difference on a supplier bill" },
      read: BillingCapabilities.documentRead,
    },
    {
      type: "billing.missing_goods",
      words: { id: "Barang yang belum datang", en: "Missing goods" },
      read: BillingCapabilities.documentRead,
    },
    {
      type: "billing.opening_item",
      words: { id: "Saldo awal piutang dan utang", en: "Opening item" },
      read: BillingCapabilities.documentRead,
    },
  ],
  actions: [],
  events: [BillingInvoiceIssuedEvent],
  consumes: [],
  http: ["Billing"],
  pages: ["/billing", "/billing/:id"],
  extensionPoints: [
    { kind: "custom-fields", documentType: "billing.supplier_bill" },
    {
      kind: "print-layout",
      documentType: "billing.customer_invoice",
      fields: ["due_date", "payment_terms", "billing_address"],
      columns: ["description", "quantity", "unit_price", "net_amount", "tax_amount"],
      rules: ["customer", "customer_group", "party_language", "when_printing"],
    },
    customerInvoiceTemplates,
  ],
})
