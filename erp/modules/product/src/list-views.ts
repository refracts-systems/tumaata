import * as Effect from "effect/Effect"

import type { ListViewOwner } from "../../../../framework/modules/list-views/mod.ts"
import { ProductCapabilities } from "./capabilities.ts"
import { ProductList } from "./list.ts"

const configure = ProductCapabilities.listViewConfigure

/** The views of the product list. */
export const productListViews = Effect.map(
  ProductList,
  ({ fields }): ReadonlyArray<ListViewOwner> => [
    {
      list: "product.product",
      read: ProductCapabilities.productRead,
      configure,
      columns: ["code", "name", "type", "category", "unit", "status"],
      builtIn: [
        { id: "active", conditions: [{ field: "status", operator: "one_of", values: ["active"] }] },
        { id: "without_category", conditions: [{ field: "category", operator: "empty" }] },
      ],
      fields: fields,
    },
  ],
)
