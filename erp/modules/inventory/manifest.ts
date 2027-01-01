import { defineModule } from "../../../framework/modules/module/mod.ts"
import { InventoryCapabilities } from "./src/capabilities.ts"
import { InventoryTypedActionCatalog, InventoryTypedEventCatalog } from "./src/catalog.ts"

export const InventoryModule = defineModule({
  name: "inventory",
  layer: "erp",
  dependsOn: ["accounting", "party", "product"],
  schemas: ["inventory"],
  capabilities: InventoryCapabilities,
  objects: [
    {
      type: "inventory.warehouse",
      words: { id: "Gudang", en: "Warehouse" },
      read: InventoryCapabilities.warehouseRead,
    },
    {
      type: "inventory.stock",
      words: { id: "Stok", en: "Stock" },
      read: InventoryCapabilities.stockRead,
    },
    {
      type: "inventory.movement",
      words: { id: "Pergerakan stok", en: "Stock movement" },
      read: InventoryCapabilities.stockRead,
    },
    {
      type: "inventory.reservation",
      words: { id: "Reservasi stok", en: "Stock reservation" },
      read: InventoryCapabilities.stockRead,
    },
    {
      type: "inventory.transfer",
      words: { id: "Pindah gudang", en: "Stock transfer" },
      read: InventoryCapabilities.stockRead,
    },
    {
      type: "inventory.stock_correction",
      words: { id: "Koreksi stok", en: "Stock correction" },
      read: InventoryCapabilities.stockRead,
    },
    {
      type: "inventory.stock_count",
      words: { id: "Hitung stok", en: "Stock count" },
      read: InventoryCapabilities.stockRead,
    },
    {
      type: "inventory.opening_stock_load",
      words: { id: "Stok awal", en: "Opening stock" },
      read: InventoryCapabilities.stockRead,
    },
    {
      type: "inventory.identity_assignment",
      words: { id: "Penandaan lot dan nomor seri", en: "Assignment of lots and serial numbers" },
      read: InventoryCapabilities.stockRead,
    },
    {
      type: "inventory.serial",
      words: { id: "Nomor seri", en: "Serial number" },
      read: InventoryCapabilities.stockRead,
    },
  ],
  actions: InventoryTypedActionCatalog,
  events: InventoryTypedEventCatalog,
  consumes: [],
  http: ["Inventory"],
  pages: ["/inventory", "/inventory/:id"],
})
