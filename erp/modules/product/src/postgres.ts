import { and, asc, eq, gt, inArray, isNotNull, or } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { products, productSearchText } from "../../../../db/schema/product.ts"
import { Database, isDatabaseConstraint, wordsMatch } from "../../../../framework/foundation/mod.ts"
import { makeProductChanges, ProductChangeFollower } from "./changes.ts"
import { ProductAlreadyExists } from "./errors.ts"
import type { ProductStore } from "./store.ts"

const selection = {
  id: products.id,
  tenantId: products.tenantId,
  code: products.code,
  name: products.name,
  type: products.type,
  category: products.category,
  unitOfMeasure: products.unitOfMeasure,
  active: products.active,
}

/** The code itself, or the start of the words of the code and the name (ADR-0201 decision 7). */
export const productMatches = (search: string) =>
  search.trim() === ""
    ? undefined
    : or(
        eq(products.code, search.trim().toUpperCase()),
        wordsMatch(productSearchText(products), search),
      )

export const makeProductPostgresStore = Effect.fn("Product.makePostgresStore")(function* () {
  const database = yield* Database
  const follow = yield* ProductChangeFollower
  const changes = makeProductChanges(database)

  const getProduct: ProductStore["getProduct"] = (tenantId, productId) =>
    database
      .query(
        (db) =>
          db
            .select(selection)
            .from(products)
            .where(and(eq(products.tenantId, tenantId), eq(products.id, productId))),
        "product.product.get",
      )
      .pipe(Effect.map((rows) => rows[0]))

  return {
    listProducts: (command) =>
      database.query((db) => {
        return db
          .select(selection)
          .from(products)
          .where(
            and(
              eq(products.tenantId, command.tenantId),
              command.category === undefined ? undefined : eq(products.category, command.category),
              command.afterCode === undefined ? undefined : gt(products.code, command.afterCode),
              command.type === undefined ? undefined : eq(products.type, command.type),
              command.ids === undefined ? undefined : inArray(products.id, [...command.ids]),
              command.search === undefined ? undefined : productMatches(command.search),
            ),
          )
          .orderBy(asc(products.code))
          .limit(command.limit ?? 200)
      }, "product.product.list"),
    listCategories: (tenantId) =>
      database
        .query(
          (db) =>
            db
              .selectDistinct({ category: products.category })
              .from(products)
              .where(and(eq(products.tenantId, tenantId), isNotNull(products.category)))
              .orderBy(asc(products.category)),
          "product.product.list_categories",
        )
        .pipe(
          Effect.map((rows) =>
            rows.flatMap(({ category }) => (category === null ? [] : [category])),
          ),
        ),
    findByCodes: (tenantId, codes) =>
      database.query(
        (db) =>
          db
            .select({ id: products.id, code: products.code })
            .from(products)
            .where(and(eq(products.tenantId, tenantId), inArray(products.code, [...codes]))),
        "product.product.find_by_codes",
      ),
    getProduct,
    listChanges: changes.list,
    changeProduct: (command) =>
      database.withTransaction(
        Effect.gen(function* () {
          if (!(yield* changes.apply(command))) return false
          const product = yield* getProduct(command.tenantId, command.productId)

          yield* follow(product!)

          return true
        }),
        "product.product.change.atomic",
      ),
    createProduct: (command) =>
      database
        .query(
          (db) =>
            db
              .insert(products)
              .values({
                tenantId: command.tenantId,
                code: command.code,
                name: command.name,
                type: command.type,
                category: command.category ?? null,
                unitOfMeasure: command.unitOfMeasure ?? "EA",
              })
              .returning(selection),
          "product.product.create",
        )
        .pipe(
          Effect.map((rows) => rows[0]!),
          Effect.mapError((error) =>
            isDatabaseConstraint(error, "products_tenant_code_key")
              ? new ProductAlreadyExists({ tenantId: command.tenantId, code: command.code })
              : error,
          ),
        ),
  } satisfies ProductStore
})
