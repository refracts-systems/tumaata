import { and, asc, eq, gt, inArray, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { items, lotBalances, lots, warehouses } from "../../../../db/schema/inventory.ts"
import { addDays, type DatabaseService } from "../../../../framework/foundation/mod.ts"
import {
  type AuthorizationService,
  reachingWarehouses,
} from "../../../../framework/modules/authorization/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import { InventoryReferenceNotFound } from "./errors.ts"
import { type LotProposal, ProposeLotsInput } from "./stock-keeping-contract.ts"

interface FreeLot {
  readonly code: string
  readonly expiryDate: string | null
  readonly retestOn: string | null
  readonly free: string
}

type ProposedLot = LotProposal["lines"][number]["lots"][number]

/** An item without lots has nothing to propose, and nothing is short of it here. */
const nothing = { lots: [], short: null, passedOver: [] }

/**
 * Takes from the lots in the order given until the quantity is covered. A lot that expires before
 * the last day it has to be good for, or has to be tested again before the goods leave, is passed over
 * and named, so a person can decide otherwise.
 */
export const takeLots = (
  quantity: string,
  inOrder: ReadonlyArray<FreeLot>,
  { on, goodUntil }: { readonly on: string; readonly goodUntil: string },
) => {
  let open = BigInt(quantity)
  const taken: Array<ProposedLot> = []
  const passedOver: Array<FreeLot> = []

  const before = (date: string | null, day: string) => date !== null && date < day

  for (const lot of inOrder) {
    const { code, expiryDate, retestOn } = lot

    if (before(expiryDate, goodUntil) || before(retestOn, on)) {
      passedOver.push({ code, expiryDate, retestOn, free: lot.free })
      continue
    }

    if (open === 0n) break

    const free = BigInt(lot.free)
    const units = free < open ? free : open
    taken.push({ code, expiryDate, retestOn, quantity: units.toString() })
    open -= units
  }

  return { lots: taken, short: open.toString(), passedOver }
}

const free = sql<string>`(${lotBalances.onHand} - ${lotBalances.reserved}
  - ${lotBalances.inspection} - ${lotBalances.blocked})`

/** Proposes the lots that expire first (ADR-0213). It reserves nothing and moves nothing. */
export const makeLotProposal = (database: DatabaseService, authorization: AuthorizationService) =>
  Effect.fn("StockKeepingService.proposeLots")(function* (
    input: Schema.Codec.Encoded<typeof ProposeLotsInput>,
  ) {
    const { decoded, require } = yield* reachingWarehouses(authorization)(
      ProposeLotsInput,
      InventoryCapabilities.stockRead,
    )(input)

    const { tenantId, warehouseId, on, daysLeft = 0, lines } = decoded
    const itemIds = lines.map(({ itemId }) => itemId)

    const [warehouse] = yield* database.query(
      (db) =>
        db
          .select({ id: warehouses.id, legalEntityId: warehouses.legalEntityId })
          .from(warehouses)
          .where(and(eq(warehouses.tenantId, tenantId), eq(warehouses.id, warehouseId))),
      "inventory.lot_proposal.warehouse",
    )

    yield* require(warehouse)

    const known = yield* database.query(
      (db) =>
        db
          .select({ id: items.id, tracking: items.tracking })
          .from(items)
          .where(and(eq(items.tenantId, tenantId), inArray(items.id, itemIds))),
      "inventory.lot_proposal.items",
    )

    const tracking = new Map(known.map((item) => [item.id, item.tracking]))

    const missing =
      warehouse === undefined ? itemIds[0] : itemIds.find((itemId) => !tracking.has(itemId))

    if (missing !== undefined) {
      return yield* Effect.fail(
        new InventoryReferenceNotFound({ tenantId, warehouseId, itemId: missing }),
      )
    }

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            itemId: lots.itemId,
            code: lots.code,
            expiryDate: lots.expiryDate,
            retestOn: lots.retestOn,
            free,
          })
          .from(lotBalances)
          .innerJoin(
            lots,
            and(eq(lots.tenantId, lotBalances.tenantId), eq(lots.id, lotBalances.lotId)),
          )
          .where(
            and(
              eq(lotBalances.tenantId, tenantId),
              eq(lotBalances.warehouseId, warehouseId),
              inArray(lots.itemId, itemIds),
              gt(free, "0"),
            ),
          )
          // Ascending puts a lot without an expiry last; among those the first known goes first.
          .orderBy(asc(lots.expiryDate), asc(lots.createdAt), asc(lots.code)),
      "inventory.lot_proposal.lots",
    )

    const byItem = Map.groupBy(rows, ({ itemId }) => itemId)
    const goodUntil = addDays(on, daysLeft)

    return {
      warehouseId,
      goodUntil,
      lines: lines.map(({ itemId, quantity }) => ({
        itemId,
        quantity,
        tracking: tracking.get(itemId)!,
        ...(tracking.get(itemId) === "lot"
          ? takeLots(quantity, byItem.get(itemId) ?? [], { on, goodUntil })
          : nothing),
      })),
    } satisfies LotProposal
  })
