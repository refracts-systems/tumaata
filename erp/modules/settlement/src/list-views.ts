import * as Effect from "effect/Effect"

import type { ListViewOwner } from "../../../../framework/modules/list-views/mod.ts"
import { SettlementCapabilities } from "./capabilities.ts"
import { PaymentList } from "./payment-list.ts"

const configure = SettlementCapabilities.listViewConfigure

/** The views of the payment list (SET-LIST-1). */
export const settlementListViews = Effect.map(
  PaymentList,
  ({ fields }): ReadonlyArray<ListViewOwner> => [
    {
      list: "settlement.payment",
      read: SettlementCapabilities.reportRead,
      configure,
      columns: [
        "number",
        "party",
        "direction",
        "purpose",
        "payment_date",
        "amount",
        "unallocated_amount",
      ],
      builtIn: [
        {
          id: "incoming",
          conditions: [{ field: "direction", operator: "one_of", values: ["incoming"] }],
        },
        {
          id: "outgoing",
          conditions: [{ field: "direction", operator: "one_of", values: ["outgoing"] }],
        },
        {
          id: "with_a_rest",
          conditions: [{ field: "allocation", operator: "one_of", values: ["rest"] }],
        },
      ],
      fields: fields,
    },
  ],
)
