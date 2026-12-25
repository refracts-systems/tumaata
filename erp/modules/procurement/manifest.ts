import { defineModule } from "../../../framework/modules/module/mod.ts"
import { ProcurementCapabilities } from "./src/capabilities.ts"
import { purchaseOrderTemplates } from "./src/order-form.ts"
import { ProcurementTypedActionCatalog, ProcurementTypedEventCatalog } from "./src/catalog.ts"

export const ProcurementModule = defineModule({
  name: "procurement",
  layer: "erp",
  dependsOn: ["accounting", "inventory", "party", "product", "tax"],
  schemas: ["procurement"],
  capabilities: ProcurementCapabilities,
  actions: ProcurementTypedActionCatalog,
  events: ProcurementTypedEventCatalog,
  consumes: [],
  http: ["Procurement"],
  pages: ["/procurement", "/procurement/:id"],
  extensionPoints: [
    {
      kind: "print-layout",
      documentType: "procurement.purchase_order",
      fields: ["supplier_address", "identifiers", "tax_estimate"],
      columns: [
        "position",
        "product_code",
        "product_name",
        "description",
        "quantity",
        "unit",
        "unit_price",
        "net_amount",
        "tax_amount",
      ],
      rules: ["party_language", "when_printing"],
    },
    purchaseOrderTemplates,
  ],
})
