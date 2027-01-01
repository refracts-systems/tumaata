import * as Effect from "effect/Effect"

import type { ListViewOwner } from "../../../../framework/modules/list-views/mod.ts"
import { AccountingCapabilities } from "./capabilities.ts"
import { JournalList } from "./journal-list.ts"

const configure = AccountingCapabilities.listViewConfigure

/** The views of the journal list (ACC-LIST-1). */
export const accountingListViews = Effect.map(
  JournalList,
  ({ fields }): ReadonlyArray<ListViewOwner> => [
    {
      list: "accounting.journal",
      read: AccountingCapabilities.ledgerRead,
      configure,
      columns: ["number", "posting_date", "description", "source", "kind", "total"],
      builtIn: [
        { id: "written_by_hand", conditions: [{ field: "source", operator: "empty" }] },
        {
          id: "reversals",
          conditions: [{ field: "kind", operator: "one_of", values: ["reversal"] }],
        },
      ],
      fields: fields,
    },
  ],
)
