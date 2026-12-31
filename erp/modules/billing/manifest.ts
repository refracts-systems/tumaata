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
