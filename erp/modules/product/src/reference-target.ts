import { and, asc, eq, ilike, inArray, or } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { products } from "../../../../db/schema/product.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import type { ReferenceTarget } from "../../../../framework/modules/custom-fields/mod.ts"
import { ProductCapabilities } from "./capabilities.ts"
import { escapeLike } from "./postgres.ts"

/** Products as the target of custom fields (ADR-0176); a product belongs to the whole tenant. */
export const productReferenceTarget = Effect.map(Database, (database): ReferenceTarget => {
  const selection = {
    id: products.id,
    code: products.code,
    name: products.name,
    active: products.active,
  }

  const toDocuments = Effect.map(
    (rows: ReadonlyArray<{ id: string; code: string; name: string; active: boolean }>) =>
      rows.map(({ id, code, name, active }) => ({ id, label: `${code} ${name}`, active })),
  )

  return {
    documentType: "product.product",
    read: ProductCapabilities.productRead,
    resolve: (tenantId, ids) =>
      database
        .query(
          (db) =>
            db
              .select(selection)
              .from(products)
              .where(and(eq(products.tenantId, tenantId), inArray(products.id, [...ids]))),
          "product.reference.resolve",
        )
        .pipe(toDocuments),
    search: (tenantId, text, _scope, limit) => {
      const pattern = `%${escapeLike(text)}%`

      return database
        .query(
          (db) =>
            db
              .select(selection)
              .from(products)
              .where(
                and(
                  eq(products.tenantId, tenantId),
                  eq(products.active, true),
                  or(ilike(products.code, pattern), ilike(products.name, pattern)),
                ),
              )
              .orderBy(asc(products.code))
              .limit(limit),
          "product.reference.search",
        )
        .pipe(toDocuments)
    },
  }
})
