import * as Context from "effect/Context"
import * as Effect from "effect/Effect"

import type { ListCondition } from "../../../../framework/modules/list-filters/mod.ts"
import {
  type BuiltInListView,
  type OwnerListViews,
  ownerListViewsLayer,
} from "../../../../framework/modules/list-views/mod.ts"
import { SUPPLIER_BILL } from "./bill-fields.ts"
import { type BillListFailure, BillListService } from "./bill-list-contract.ts"
import { BillingCapabilities } from "./capabilities.ts"

/** The saved views of the bill list (BIL-LIST-4). */
export type BillViews = OwnerListViews<BillListFailure>

export const BillViews = Context.Service<BillViews>("tumaata/BillViews")

const unpaid: ListCondition = { field: "payment", operator: "one_of", values: ["open"] }

const builtIn: ReadonlyArray<BuiltInListView> = [
  { id: "unpaid", conditions: [unpaid] },
  { id: "overdue", conditions: [unpaid, { field: "due_date", operator: "past" }] },
  {
    id: "due_in_7_days",
    conditions: [unpaid, { field: "due_date", operator: "next_days", days: 7 }],
  },
  // Whether a hold has ended by an approval is known to Approvals only (BIL-LIST-1).
  { id: "held_when_posted", conditions: [unpaid, { field: "held_for", operator: "filled" }] },
]

export const BillViewsLive = ownerListViewsLayer<BillListFailure, BillListService>(
  BillViews,
  Effect.map(BillListService, ({ fields }) => ({
    list: SUPPLIER_BILL,
    read: BillingCapabilities.documentRead,
    configure: BillingCapabilities.listViewConfigure,
    columns: [
      "number",
      "supplier_reference",
      "supplier",
      "bill_date",
      "due_date",
      "total",
      "open_amount",
    ],
    builtIn,
    fields: ({ principal, tenantId, legalEntityId }) =>
      fields({ principal, tenantId, legalEntityId }),
  })),
)
