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
  objects: [
    {
      type: "procurement.purchase_order",
      words: { id: "Pesanan pembelian", en: "Purchase order" },
      read: ProcurementCapabilities.purchaseOrderRead,
    },
    {
      type: "procurement.receipt",
      words: { id: "Penerimaan barang", en: "Goods receipt" },
      read: ProcurementCapabilities.purchaseOrderRead,
    },
    {
      type: "procurement.return",
      words: { id: "Retur pembelian", en: "Purchase return" },
      read: ProcurementCapabilities.purchaseOrderRead,
    },
    {
      type: "procurement.supplier_account",
      words: { id: "Akun pembelian pemasok", en: "Purchasing account of a supplier" },
      read: ProcurementCapabilities.purchaseOrderRead,
    },
  ],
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
