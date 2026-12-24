import { and, eq, inArray, isNotNull } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { products } from "../../../../db/schema/product.ts"
import { Database, type DatabaseFailure } from "../../../../framework/foundation/mod.ts"

/**
 * The categories of products as a port for modules that keep rules per category. They call it after they
 * have authorized their own caller, and it tells nothing else about a product.
 */
export interface ProductCategories {
  /** The category of each product that has one, by its id. */
  readonly categoriesOf: (
    tenantId: string,
    productIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, string>, DatabaseFailure>
  /** Whether at least one product has the category. */
  readonly inUse: (tenantId: string, category: string) => Effect.Effect<boolean, DatabaseFailure>
}

export const ProductCategories = Context.Service<ProductCategories>("tumaata/ProductCategories")

export const ProductCategoriesLive = Layer.effect(
  ProductCategories,
  Effect.map(Database, (database) => ({
    categoriesOf: (tenantId, productIds) =>
      productIds.length === 0
        ? Effect.succeed(new Map<string, string>())
        : database
            .query(
              (db) =>
                db
                  .select({ id: products.id, category: products.category })
                  .from(products)
                  .where(
                    and(
                      eq(products.tenantId, tenantId),
                      inArray(products.id, [...productIds]),
                      isNotNull(products.category),
                    ),
                  ),
              "product.category.of_products",
            )
            .pipe(Effect.map((rows) => new Map(rows.map((row) => [row.id, row.category!])))),
    inUse: (tenantId, category) =>
      database
        .query(
          (db) =>
            db
              .select({ id: products.id })
              .from(products)
              .where(and(eq(products.tenantId, tenantId), eq(products.category, category)))
              .limit(1),
          "product.category.in_use",
        )
        .pipe(Effect.map((rows) => rows.length > 0)),
  })),
)
