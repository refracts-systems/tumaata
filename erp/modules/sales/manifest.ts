import { defineModule } from "../../../framework/modules/module/mod.ts"
import { SalesCapabilities } from "./src/capabilities.ts"
import { SalesTypedActionCatalog, SalesTypedEventCatalog } from "./src/catalog.ts"

export const SalesModule = defineModule({
  name: "sales",
  layer: "erp",
  dependsOn: ["party", "product", "tax"],
  schemas: ["sales"],
  capabilities: SalesCapabilities,
  objects: [
    {
      type: "sales.customer",
      words: { id: "Pelanggan", en: "Customer" },
      read: SalesCapabilities.customerRead,
    },
    {
      type: "sales.customer_group",
      words: { id: "Kelompok pelanggan", en: "Customer group" },
      read: SalesCapabilities.customerRead,
    },
    {
      type: "sales.price_list",
      words: { id: "Daftar harga", en: "Price list" },
      read: SalesCapabilities.priceListRead,
    },
    {
      type: "sales.quotation",
      words: { id: "Penawaran", en: "Quotation" },
      read: SalesCapabilities.quotationRead,
    },
    {
      type: "sales.order",
      words: { id: "Pesanan penjualan", en: "Sales order" },
      read: SalesCapabilities.orderRead,
    },
    {
      type: "sales.delivery",
      words: { id: "Pengiriman", en: "Delivery" },
      read: SalesCapabilities.orderRead,
    },
    {
      type: "sales.customer_return",
      words: { id: "Retur penjualan", en: "Customer return" },
      read: SalesCapabilities.orderRead,
    },
    {
      type: "sales.customer_return_receipt",
      words: { id: "Penerimaan retur", en: "Receipt of a customer return" },
      read: SalesCapabilities.orderRead,
    },
  ],
  actions: SalesTypedActionCatalog,
  events: SalesTypedEventCatalog,
  consumes: [],
  http: ["Sales"],
  extensionPoints: [{ kind: "custom-fields", documentType: "sales.customer" }],
  pages: ["/sales", "/sales/customers/:id", "/sales/quotations/:id", "/sales/orders/:id"],
})
