import { and, asc, eq, gt, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { items, lotBalances, lots, warehouses } from "../../../../db/schema/inventory.ts"
import { type DatabaseService, daysBetween } from "../../../../framework/foundation/mod.ts"
import {
  type AuthorizationService,
  reachingWarehouses,
} from "../../../../framework/modules/authorization/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import { type LotNearDate, LotsNearDateInput } from "./stock-keeping-contract.ts"

/** A lot is near its date in its last month, but never before the last third of its life. */
const mostDays = 30
const partOfLife = 3

/** The first date that stops a lot; a retest date is never after the expiry. */
const stopsOn = sql<string>`least(${lots.retestOn}, ${lots.expiryDate})`

/** From production, or else from the day the lot was first known here. */
const began = sql`coalesce(${lots.producedOn}, (${lots.createdAt} at time zone 'utc')::date)`

const daysBefore = sql`least(${mostDays}, greatest(0, ${stopsOn} - ${began}) / ${partOfLife})`

/** On hand and in no condition that already keeps the units from leaving. */
const usable = sql<string>`(${lotBalances.onHand} - ${lotBalances.inspection} - ${lotBalances.blocked})`

/** Usable units of lots whose date is near or past (INV-TRK-12, ADR-0227). */
export const makeLotsNearDate = (database: DatabaseService, authorization: AuthorizationService) =>
  Effect.fn("StockKeepingService.lotsNearDate")(function* (
    input: Schema.Codec.Encoded<typeof LotsNearDateInput>,
  ) {
    const { decoded, within } = yield* reachingWarehouses(authorization)(
      LotsNearDateInput,
      InventoryCapabilities.stockRead,
    )(input)

    const { tenantId, legalEntityId, on } = decoded

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            warehouseId: warehouses.id,
            warehouseName: warehouses.name,
            lotId: lots.id,
            code: lots.code,
            itemId: items.id,
            itemName: items.name,
            unitOfMeasure: items.unitOfMeasure,
            quantity: usable,
            expiryDate: lots.expiryDate,
            retestOn: lots.retestOn,
          })
          .from(lotBalances)
          .innerJoin(
            lots,
            and(eq(lots.tenantId, lotBalances.tenantId), eq(lots.id, lotBalances.lotId)),
          )
          .innerJoin(items, and(eq(items.tenantId, lots.tenantId), eq(items.id, lots.itemId)))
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
              eq(warehouses.legalEntityId, legalEntityId),
              within(warehouses),
              gt(usable, "0"),
              sql`${stopsOn} <= ${on}::date + ${daysBefore}`,
            ),
          )
          .orderBy(asc(stopsOn), asc(lots.code), asc(lots.id), asc(warehouses.id)),
      "inventory.lot.near_date",
    )

    return rows.map(({ expiryDate, retestOn, ...lot }): LotNearDate => {
      // A test does not help a lot that expired.
      const expires = retestOn === null || (expiryDate !== null && expiryDate < on)
      const stops = expires ? expiryDate! : retestOn

      return {
        ...lot,
        reason: expires ? "expiry" : "retest",
        stopsOn: stops,
        daysLeft: daysBetween(on, stops),
      }
    })
  })
