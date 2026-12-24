import { and, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { items } from "../../../../db/schema/inventory.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import { ProductChangeFollower } from "../../product/mod.ts"

/** Keeps the name of an item that of its product, whose id it has. */
export const ItemNamesFollowProductsLive = Layer.effect(
  ProductChangeFollower,
  Effect.map(
    Database,
    (database) =>
      ({ id, tenantId, name }) =>
        database
          .query(
            (db) =>
              db
                .update(items)
                .set({ name, updatedAt: new Date() })
                .where(and(eq(items.tenantId, tenantId), eq(items.id, id))),
            "inventory.item.follow_name",
          )
          .pipe(Effect.asVoid),
  ),
)
