import * as Effect from "effect/Effect"

import { listViewsLayer } from "../../../framework/modules/list-views/mod.ts"
import { accountingListViews } from "../../modules/accounting/mod.ts"
import { billingListViews } from "../../modules/billing/mod.ts"
import { inventoryListViews } from "../../modules/inventory/mod.ts"
import { partyListViews } from "../../modules/party/mod.ts"
import { procurementListViews } from "../../modules/procurement/mod.ts"
import { productListViews } from "../../modules/product/mod.ts"
import { salesListViews } from "../../modules/sales/mod.ts"
import { settlementListViews } from "../../modules/settlement/mod.ts"

/** The views of every list, as the modules declare them (ADR-0299). */
export const ListViewsLive = listViewsLayer(
  Effect.all([
    accountingListViews,
    billingListViews,
    inventoryListViews,
    partyListViews,
    procurementListViews,
    productListViews,
    salesListViews,
    settlementListViews,
  ]),
)
