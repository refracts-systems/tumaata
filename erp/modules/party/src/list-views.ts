import * as Effect from "effect/Effect"

import type { ListViewOwner } from "../../../../framework/modules/list-views/mod.ts"
import { PartyCapabilities } from "./capabilities.ts"
import { SupplierList } from "./supplier-list.ts"

const configure = PartyCapabilities.listViewConfigure

/** The views of the supplier list. */
export const partyListViews = Effect.map(
  SupplierList,
  ({ fields }): ReadonlyArray<ListViewOwner> => [
    {
      list: "party.supplier",
      read: PartyCapabilities.partyRelationshipRead,
      configure,
      columns: ["name", "status", "open_amount", "overdue_amount"],
      builtIn: [
        {
          id: "overdue",
          conditions: [{ field: "balance", operator: "one_of", values: ["overdue"] }],
        },
        { id: "owing", conditions: [{ field: "balance", operator: "one_of", values: ["open"] }] },
      ],
      fields: fields,
    },
  ],
)
