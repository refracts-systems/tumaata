import { sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { products, productSearchText } from "../../../../db/schema/product.ts"
import {
  type CustomFieldFilterTooBroad,
  CustomFieldService,
} from "../../../../framework/modules/custom-fields/mod.ts"
import {
  documentList,
  type DocumentList,
  listPage,
} from "../../../../framework/modules/list-filters/mod.ts"
import { ProductCapabilities } from "./capabilities.ts"
import { Product } from "./contract.ts"

const { tenantId: _tenant, ...listed } = Product.fields

export const ListedProduct = Schema.Struct(listed)

export const ProductPage = listPage(ListedProduct.fields)

/** The products of the whole company by name. The legal entity gives the day and the currency only. */
export type ProductList = DocumentList<
  Schema.Schema.Type<typeof ListedProduct>,
  CustomFieldFilterTooBroad
>

export const ProductList = Context.Service<ProductList>("tumaata/ProductList")

const documentType = "product.product"

export const ProductListLive = Layer.effect(
  ProductList,
  Effect.gen(function* () {
    const customFields = yield* CustomFieldService

    return yield* documentList({
      name: "product.product_list",
      read: ProductCapabilities.productRead,
      limitedTo: "nothing",
      documents: { table: products, id: products.id, tenantId: products.tenantId },
      order: { named: products.name },
      search: productSearchText(products),
      fields: {
        category: { kind: "choice", nullable: true, column: products.category },
        type: {
          kind: "choice",
          options: {
            stockable: sql`${products.type} = 'stockable'`,
            consumable: sql`${products.type} = 'consumable'`,
            service: sql`${products.type} = 'service'`,
          },
        },
        unit: { kind: "choice", column: products.unitOfMeasure },
        status: {
          kind: "choice",
          options: { active: sql`${products.active}`, inactive: sql`not ${products.active}` },
        },
        created: { kind: "date", column: products.createdAt, instant: true },
      },
      ranked: { category: products.category, unit: products.unitOfMeasure },
      custom: {
        fields: (tenantId) => customFields.listFilters({ tenantId, documentType }),
        match: (question) => customFields.matchDocuments({ ...question, documentType }),
      },
      page: (db, { where, orderBy, limit, position }) =>
        db
          .select({
            document: {
              id: products.id,
              code: products.code,
              name: products.name,
              type: products.type,
              category: products.category,
              unitOfMeasure: products.unitOfMeasure,
              active: products.active,
            },
            position,
          })
          .from(products)
          .where(where)
          .orderBy(...orderBy)
          .limit(limit),
    })
  }),
)
