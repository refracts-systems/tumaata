import * as Effect from "effect/Effect"

import type { ListViewOwner } from "../../../../framework/modules/list-views/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import { SalesLists } from "./lists-contract.ts"

const configure = SalesCapabilities.listViewConfigure

/** The views of the lists of Sales (SAL-LIST-4). */
export const salesListViews = Effect.map(SalesLists, (lists): ReadonlyArray<ListViewOwner> => [
  {
    list: "sales.order",
    read: SalesCapabilities.orderRead,
    configure,
    columns: ["number", "customer", "status", "total", "created", "confirmed"],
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
    list: "sales.quotation",
    read: SalesCapabilities.quotationRead,
    configure,
    columns: ["number", "customer", "status", "total", "valid_until", "created"],
    builtIn: [
      { id: "waiting", conditions: [{ field: "status", operator: "one_of", values: ["sent"] }] },
      {
        id: "ending_in_7_days",
        conditions: [
          { field: "status", operator: "one_of", values: ["sent"] },
          { field: "valid_until", operator: "next_days", days: 7 },
        ],
      },
      {
        id: "accepted",
        conditions: [{ field: "status", operator: "one_of", values: ["accepted"] }],
      },
    ],
    fields: lists.quotations.fields,
  },
  {
    list: "sales.delivery",
    read: SalesCapabilities.orderRead,
    configure,
    columns: ["number", "customer", "warehouse", "delivery_date", "order"],
    builtIn: [],
    fields: lists.deliveries.fields,
  },
  {
    list: "sales.customer_return",
    read: SalesCapabilities.orderRead,
    configure,
    columns: ["number", "customer", "order", "status", "origin", "requested_on", "accepted_on"],
    builtIn: [
      {
        id: "to_accept",
        conditions: [{ field: "status", operator: "one_of", values: ["requested"] }],
      },
      {
        id: "waiting_for_goods",
        conditions: [{ field: "status", operator: "one_of", values: ["accepted"] }],
      },
    ],
    fields: lists.returns.fields,
  },
  {
    list: "sales.customer",
    read: SalesCapabilities.customerRead,
    configure,
    columns: [
      "name",
      "email",
      "group",
      "price_list",
      "credit_limit",
      "open_amount",
      "overdue_amount",
    ],
    builtIn: [
      {
        id: "overdue",
        conditions: [{ field: "balance", operator: "one_of", values: ["overdue"] }],
      },
      { id: "owing", conditions: [{ field: "balance", operator: "one_of", values: ["open"] }] },
    ],
    fields: lists.customers.fields,
  },
])
