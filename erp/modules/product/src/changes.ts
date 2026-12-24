import { and, desc, eq, inArray } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"

import { productChanges, products } from "../../../../db/schema/product.ts"
import type { DatabaseFailure, DatabaseService } from "../../../../framework/foundation/mod.ts"
import type { ChangeProductCommand, Product, ProductChange } from "./contract.ts"
import { ProductInactive } from "./errors.ts"

/** What a product says about itself that may change; its code, type, and unit never do (PRD-CHG-1). */
const changeable = {
  name: products.name,
  category: products.category,
  active: products.active,
}

type Changeable = Pick<Product, "name" | "category" | "active">

/** The product after a change that names only what differs. */
export const changed = <Before extends Changeable>(
  before: Before,
  { name, category, active }: Partial<Changeable>,
) => ({
  ...before,
  name: name ?? before.name,
  // Null takes the category away; left out, it stays.
  category: category === undefined ? before.category : category,
  active: active ?? before.active,
})

export const differs = (left: Changeable, right: Changeable) =>
  left.name !== right.name || left.category !== right.category || left.active !== right.active

/**
 * Told in the transaction of a change. Inventory keeps the name of a product on its item and follows it here,
 * because Product knows none of the modules that use it.
 */
export const ProductChangeFollower = Context.Reference<
  (product: Pick<Product, "id" | "tenantId" | "name">) => Effect.Effect<void, DatabaseFailure>
>("tumaata/ProductChangeFollower", { defaultValue: () => () => Effect.void })

export const makeProductChanges = (database: DatabaseService) => {
  const list = (tenantId: string, productId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(productChanges)
            .where(
              and(eq(productChanges.tenantId, tenantId), eq(productChanges.productId, productId)),
            )
            .orderBy(desc(productChanges.createdAt), desc(productChanges.id)),
        "product.change.list",
      )
      .pipe(
        Effect.map((rows) =>
          rows.map((row): ProductChange => ({
            id: row.id,
            before: {
              name: row.nameBefore,
              category: row.categoryBefore,
              active: row.activeBefore,
            },
            reason: row.reason,
            changedBy: row.changedBy,
            changedAt: row.createdAt.toISOString(),
          })),
        ),
      )

  /** Records what the product was and changes it; false when there is no such product. */
  const apply = ({ tenantId, productId, reason, changedBy, ...asked }: ChangeProductCommand) =>
    database.transaction(async (tx) => {
      const isProduct = and(eq(products.tenantId, tenantId), eq(products.id, productId))
      const [before] = await tx.select(changeable).from(products).where(isProduct).for("update")

      if (before === undefined) return false
      const after = changed(before, asked)

      if (differs(before, after)) {
        await tx.insert(productChanges).values({
          tenantId,
          productId,
          nameBefore: before.name,
          categoryBefore: before.category,
          activeBefore: before.active,
          reason,
          changedBy,
        })
        await tx
          .update(products)
          .set({ ...after, updatedAt: new Date() })
          .where(isProduct)
      }

      return true
    }, "product.product.change")

  return { list, apply }
}

/**
 * Refuses products that are no longer used, for a module that starts a new promise with them. What was
 * promised before goes on (PRD-ACT-1).
 */
export const requireActiveProducts = Effect.fn("Product.requireActive")(function* (
  database: DatabaseService,
  tenantId: string,
  productIds: ReadonlyArray<string>,
) {
  if (productIds.length === 0) return

  const [inactive] = yield* database.query(
    (db) =>
      db
        .select({ productId: products.id })
        .from(products)
        .where(
          and(
            eq(products.tenantId, tenantId),
            inArray(products.id, [...productIds]),
            eq(products.active, false),
          ),
        )
        .limit(1),
    "product.product.inactive",
  )

  if (inactive !== undefined) {
    return yield* Effect.fail(new ProductInactive({ tenantId, ...inactive }))
  }
})
