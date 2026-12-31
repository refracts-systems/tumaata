import * as Effect from "effect/Effect"

import type { ListViewOwner } from "../../../../framework/modules/list-views/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import { StockLists } from "./stock-lists.ts"

const configure = InventoryCapabilities.listViewConfigure

/** The views of the stock lists (INV-LIST-1, INV-LIST-2). */
export const inventoryListViews = Effect.map(StockLists, (lists): ReadonlyArray<ListViewOwner> => [
  {
    list: "inventory.stock",
    read: InventoryCapabilities.stockRead,
    configure,
    columns: [
      "sku",
      "name",
      "unit",
      "on_hand",
      "reserved",
      "held",
      "free",
      "warehouses",
      "tracking",
    ],
    builtIn: [
      { id: "free", conditions: [{ field: "stock", operator: "one_of", values: ["free"] }] },
      { id: "held", conditions: [{ field: "stock", operator: "one_of", values: ["held"] }] },
      { id: "ran_out", conditions: [{ field: "stock", operator: "empty" }] },
    ],
    fields: lists.stock.fields,
  },
  {
    list: "inventory.movement",
    read: InventoryCapabilities.stockRead,
    configure,
    columns: ["moved", "item", "warehouse", "kind", "condition", "quantity", "reason"],
    builtIn: [
      {
        id: "in_and_out",
        conditions: [{ field: "kind", operator: "one_of", values: ["receipt", "issue"] }],
      },
    ],
    fields: lists.movements.fields,
  },
])
