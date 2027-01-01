import { and, asc, eq, type SQL, sql } from "drizzle-orm"
import { union } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { items, serialUnits, warehouses } from "../../../../db/schema/inventory.ts"
import { type DatabaseService, numberMatches } from "../../../../framework/foundation/mod.ts"
import {
  type AuthorizationService,
  reachingWarehouses,
} from "../../../../framework/modules/authorization/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import { FindSerialsInput, type FoundSerials } from "./stock-keeping-contract.ts"

/** A part that very many serials share is not worth sorting them all for: these are ranked. */
const ranked = 200

/** The document that took a unit out of stock. */
export const issuerOf = ({
  issuedSourceType: type,
  issuedSourceId: id,
}: Pick<typeof serialUnits.$inferSelect, "issuedSourceType" | "issuedSourceId">) =>
  type === null || id === null ? null : { type, id }

/** Finds units by their serial or a part of it (INV-TRK-13). */
export const makeFindSerials = (database: DatabaseService, authorization: AuthorizationService) =>
  Effect.fn("StockKeepingService.findSerials")(function* (
    input: Schema.Codec.Encoded<typeof FindSerialsInput>,
  ) {
    const { decoded, within } = yield* reachingWarehouses(authorization)(
      FindSerialsInput,
      InventoryCapabilities.stockRead,
    )(input)

    const { tenantId, text, limit } = decoded
    const { whole, part } = numberMatches(serialUnits.serial, text)

    const rows = yield* database.query((db) => {
      const units = (fits: SQL, most: number) =>
        db
          .select({ id: serialUnits.id })
          .from(serialUnits)
          // A unit that left has no warehouse, so only a reader of the whole tenant finds it.
          .leftJoin(
            warehouses,
            and(
              eq(warehouses.tenantId, serialUnits.tenantId),
              eq(warehouses.id, serialUnits.warehouseId),
            ),
          )
          .where(and(eq(serialUnits.tenantId, tenantId), fits, within(warehouses)))
          .limit(most)

      // The same number is asked for by itself, so that a common part cannot crowd it out.
      const found = union(units(whole, limit + 1), units(part, ranked)).as("found")

      return (
        db
          .select({ unit: serialUnits, itemName: items.name })
          .from(found)
          .innerJoin(
            serialUnits,
            and(eq(serialUnits.tenantId, tenantId), eq(serialUnits.id, found.id)),
          )
          .innerJoin(
            items,
            and(eq(items.tenantId, serialUnits.tenantId), eq(items.id, serialUnits.itemId)),
          )
          // The same number, then those that start with the text, then the others.
          .orderBy(
            sql`system.search_number(${serialUnits.serial}) <> system.search_number(${text})`,
            sql`strpos(system.search_number(${serialUnits.serial}), system.search_number(${text})) > 1`,
            asc(serialUnits.serial),
            asc(serialUnits.itemId),
          )
          .limit(limit + 1)
      )
    }, "inventory.serial.find")

    return {
      units: rows.slice(0, limit).map(({ unit, itemName }) => ({
        id: unit.id,
        itemId: unit.itemId,
        itemName,
        serial: unit.serial,
        status: unit.status,
        issuedBy: issuerOf(unit),
      })),
      more: rows.length > limit,
    } satisfies FoundSerials
  })
