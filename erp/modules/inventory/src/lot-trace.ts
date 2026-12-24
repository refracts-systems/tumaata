import { and, asc, eq, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  items,
  lotBalances,
  lotHolds,
  lotMovements,
  lots,
  movements,
  stockTransfers,
  valuationEntries,
  warehouses,
} from "../../../../db/schema/inventory.ts"
import type { DatabaseService } from "../../../../framework/foundation/mod.ts"
import {
  type AuthorizationService,
  reachingWarehouses,
} from "../../../../framework/modules/authorization/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import { correctionsOf, factsOfLot } from "./lot-facts.ts"
import { type LotTrace, TraceLotInput } from "./stock-keeping-contract.ts"

/** More documents than this moved one lot only in theory; `more` says when it happens. */
const listed = 2_000

const sum = (values: ReadonlyArray<string>) =>
  values.reduce((total, value) => total + BigInt(value), 0n)

/**
 * What stands behind a movement: the document that valued it, the transfer, or the reservation that it
 * fulfilled. A correction has none, only a reason.
 */
const sourceType = sql<string | null>`case
  when ${valuationEntries.id} is not null then ${valuationEntries.sourceType}
  when ${stockTransfers.id} is not null then 'inventory.transfer'
  when ${movements.reason} is null and ${movements.referenceId} is not null then 'inventory.reservation'
end`

const sourceId = sql<string | null>`case
  when ${valuationEntries.id} is not null then ${valuationEntries.sourceId}
  when ${movements.reason} is null then ${movements.referenceId}
end`

/** Follows one lot through every warehouse the caller may read (ADR-0210). */
export const makeLotTrace = (database: DatabaseService, authorization: AuthorizationService) =>
  Effect.fn("StockKeepingService.traceLot")(function* (
    input: Schema.Codec.Encoded<typeof TraceLotInput>,
  ) {
    const { decoded, within, wholeTenant } = yield* reachingWarehouses(authorization)(
      TraceLotInput,
      InventoryCapabilities.stockRead,
    )(input)

    const { tenantId, itemId, code } = decoded

    const read = yield* database.transaction(async (tx) => {
      const [lot] = await tx
        .select({
          lotId: lots.id,
          code: lots.code,
          itemId: items.id,
          sku: items.sku,
          itemName: items.name,
          unitOfMeasure: items.unitOfMeasure,
          ...factsOfLot,
          // SAFETY: the check on `lot_holds` leaves only the two unusable conditions.
          heldIn: sql<"inspection" | "blocked" | null>`(select hold.condition from ${lotHolds} hold
            where hold.tenant_id = ${lots.tenantId} and hold.lot_id = ${lots.id}
              and hold.ended_at is null)`,
        })
        .from(lots)
        .innerJoin(items, and(eq(items.tenantId, lots.tenantId), eq(items.id, lots.itemId)))
        .where(and(eq(lots.tenantId, tenantId), eq(lots.itemId, itemId), eq(lots.code, code)))

      if (lot === undefined) return undefined

      const stock = await tx
        .select({
          warehouseId: warehouses.id,
          warehouseName: warehouses.name,
          onHand: lotBalances.onHand,
          reserved: lotBalances.reserved,
          inspection: lotBalances.inspection,
          blocked: lotBalances.blocked,
        })
        .from(lotBalances)
        .innerJoin(
          warehouses,
          and(
            eq(warehouses.tenantId, lotBalances.tenantId),
            eq(warehouses.id, lotBalances.warehouseId),
          ),
        )
        .where(
          and(
            eq(lotBalances.tenantId, tenantId),
            eq(lotBalances.lotId, lot.lotId),
            within(warehouses),
          ),
        )
        .orderBy(asc(warehouses.name), asc(warehouses.id))
        // Who moves the lot now waits, so the stock and the movements are of one moment.
        .for("share", { of: lotBalances })

      const moved = await tx
        .select({
          sourceType,
          sourceId,
          warehouseId: warehouses.id,
          warehouseName: warehouses.name,
          quantity: sql<string>`sum(${lotMovements.quantity})::text`,
          reason: sql<string | null>`min(${movements.reason})`,
          movedAt: sql<string>`to_json(min(${movements.createdAt}))#>>'{}'`,
        })
        .from(lotMovements)
        .innerJoin(
          movements,
          and(
            eq(movements.tenantId, lotMovements.tenantId),
            eq(movements.id, lotMovements.movementId),
          ),
        )
        .innerJoin(
          warehouses,
          and(
            eq(warehouses.tenantId, movements.tenantId),
            eq(warehouses.id, movements.warehouseId),
          ),
        )
        .leftJoin(
          valuationEntries,
          and(
            eq(valuationEntries.tenantId, movements.tenantId),
            eq(valuationEntries.movementId, movements.id),
          ),
        )
        .leftJoin(
          stockTransfers,
          and(
            eq(stockTransfers.tenantId, movements.tenantId),
            eq(stockTransfers.id, movements.referenceId),
          ),
        )
        .where(
          and(
            eq(lotMovements.tenantId, tenantId),
            eq(lotMovements.lotId, lot.lotId),
            within(warehouses),
          ),
        )
        // One row per document and warehouse; a correction has no document and stands alone.
        .groupBy(
          sql`1`,
          sql`2`,
          warehouses.id,
          warehouses.name,
          sql`case when ${valuationEntries.id} is null and ${stockTransfers.id} is null
            and ${movements.reason} is not null then ${movements.id} end`,
        )
        .orderBy(sql`min(${movements.createdAt})`, sql`min(${movements.id}::text)`)
        .limit(listed + 1)

      return { lot, stock, moved, corrections: await correctionsOf(tx, tenantId, lot.lotId) }
    }, "inventory.lot.trace")

    if (read === undefined) return null
    const { lot, stock, moved, corrections } = read
    const more = moved.length > listed

    return {
      ...lot,
      corrections,
      stock: stock.filter(({ onHand }) => onHand !== "0"),
      moves: moved.slice(0, listed).map(({ sourceType: type, sourceId: id, ...move }) => ({
        ...move,
        movedAt: new Date(move.movedAt).toISOString(),
        source: type === null || id === null ? null : { type, id },
      })),
      namedOnHand: more
        ? null
        : String(
            sum(stock.map(({ onHand }) => onHand)) - sum(moved.map(({ quantity }) => quantity)),
          ),
      everywhere: wholeTenant,
      more,
    } satisfies LotTrace
  })
