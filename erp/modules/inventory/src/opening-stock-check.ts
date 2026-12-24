import { and, eq, inArray } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { items, openingStockPositions, warehouses } from "../../../../db/schema/inventory.ts"
import { type DatabaseService, Uuid } from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import { StockIdentity } from "./stock-identity.ts"
import { identityMismatch } from "./tracking.ts"

/** Positions of a source, by the names and codes that its file uses. */
export const CheckOpeningStockInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  lines: Schema.Array(
    Schema.Struct({
      warehouse: Schema.String,
      sku: Schema.String,
      quantity: Schema.String.check(Schema.isPattern(/^\d{1,18}$/)),
      identity: Schema.optionalKey(StockIdentity),
    }),
  ).check(Schema.isMaxLength(2_000)),
})

export type OpeningStockProblem =
  | "warehouse_unknown"
  | "item_unknown"
  | "identity_invalid"
  | "already_loaded"

/** What a line names, or the first reason why loading it would be refused. */
export type CheckedOpeningLine =
  | { readonly warehouseId: string; readonly itemId: string }
  | { readonly problem: OpeningStockProblem }

const unique = (values: ReadonlyArray<string>) => [...new Set(values)]

/** Finds each position's warehouse and item, in the order of the lines. Loads nothing. */
export const makeOpeningStockCheck = (
  database: DatabaseService,
  authorization: AuthorizationService,
) =>
  Effect.fn("StockKeepingService.checkOpeningStock")(function* (
    input: Schema.Codec.Encoded<typeof CheckOpeningStockInput>,
  ) {
    const { decoded, within } = yield* reachingCommand(authorization)(
      CheckOpeningStockInput,
      InventoryCapabilities.openingStockLoad,
    )(input)

    const { tenantId, lines } = decoded

    if (lines.length === 0) return []

    // A warehouse the caller may not load into looks like one that does not exist.
    const places = yield* database.query(
      (db) =>
        db
          .select({ id: warehouses.id, name: warehouses.name })
          .from(warehouses)
          .where(
            and(
              eq(warehouses.tenantId, tenantId),
              inArray(warehouses.name, unique(lines.map((line) => line.warehouse))),
              within(warehouses.legalEntityId),
            ),
          ),
      "inventory.opening_check.warehouses",
    )

    const goods = yield* database.query(
      (db) =>
        db
          .select({ id: items.id, sku: items.sku, tracking: items.tracking })
          .from(items)
          .where(
            and(
              eq(items.tenantId, tenantId),
              inArray(items.sku, unique(lines.map((line) => line.sku))),
            ),
          ),
      "inventory.opening_check.items",
    )

    const opened = yield* database.query(
      (db) =>
        db
          .select({
            warehouseId: openingStockPositions.warehouseId,
            itemId: openingStockPositions.itemId,
          })
          .from(openingStockPositions)
          .where(
            and(
              eq(openingStockPositions.tenantId, tenantId),
              inArray(
                openingStockPositions.warehouseId,
                places.map((place) => place.id),
              ),
              inArray(
                openingStockPositions.itemId,
                goods.map((item) => item.id),
              ),
            ),
          ),
      "inventory.opening_check.positions",
    )

    const placeByName = new Map(places.map((place) => [place.name, place.id]))
    const itemBySku = new Map(goods.map((item) => [item.sku, item]))
    const taken = new Set(opened.map((row) => `${row.warehouseId}/${row.itemId}`))

    return lines.map((line): CheckedOpeningLine => {
      const warehouseId = placeByName.get(line.warehouse)
      const item = itemBySku.get(line.sku)

      if (warehouseId === undefined) return { problem: "warehouse_unknown" }

      if (item === undefined) return { problem: "item_unknown" }

      if (taken.has(`${warehouseId}/${item.id}`)) return { problem: "already_loaded" }

      return identityMismatch(item.id, item.tracking, BigInt(line.quantity), line.identity) ===
        undefined
        ? { warehouseId, itemId: item.id }
        : { problem: "identity_invalid" }
    })
  })
