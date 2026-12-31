import * as Effect from "effect/Effect"

import type { ListViewOwner } from "../../../../framework/modules/list-views/mod.ts"
import { ProcurementCapabilities } from "./capabilities.ts"
import { PurchaseLists } from "./lists-contract.ts"

const configure = ProcurementCapabilities.listViewConfigure

/** The views of the lists of Procurement (PRC-LIST-3). */
export const procurementListViews = Effect.map(
  PurchaseLists,
  (lists): ReadonlyArray<ListViewOwner> => [
    {
      list: "procurement.purchase_order",
      read: ProcurementCapabilities.purchaseOrderRead,
      configure,
      columns: ["number", "supplier", "status", "total", "created", "confirmed"],
      builtIn: [
        {
          id: "to_confirm",
          conditions: [{ field: "status", operator: "one_of", values: ["draft"] }],
        },
        {
          id: "confirmed",
          conditions: [{ field: "status", operator: "one_of", values: ["confirmed"] }],
        },
      ],
      fields: lists.orders.fields,
    },
    {
      list: "procurement.receipt",
      read: ProcurementCapabilities.purchaseOrderRead,
      configure,
      columns: ["number", "supplier", "order", "warehouse", "received_on"],
      builtIn: [],
      fields: lists.receipts.fields,
    },
    {
      list: "procurement.return",
      read: ProcurementCapabilities.purchaseOrderRead,
      configure,
      columns: ["number", "supplier", "order", "warehouse", "return_date"],
      builtIn: [],
      fields: lists.returns.fields,
    },
  ],
)
