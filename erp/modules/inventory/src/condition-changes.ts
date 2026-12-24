import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm"
import * as Schema from "effect/Schema"

import {
  lotBalances,
  lotHolds,
  lots,
  serialUnits,
  stockBalances,
  stockConditionChanges,
} from "../../../../db/schema/inventory.ts"
import {
  type DrizzleTransaction,
  InstantString,
  omitUndefined,
  PositiveQuantity,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { StockIdentity } from "./stock-identity.ts"
import { StockCondition, StockSource } from "./stock-keeping-contract.ts"
import { heldIn } from "./stock-rules.ts"
import { balanceOf, quantitiesOf } from "./tracking.ts"

/** Stock on hand that went from one condition to another; nothing moved or changed value. */
export const StockConditionChange = Schema.Struct({
  id: Uuid,
  warehouseId: Uuid,
  itemId: Uuid,
  quantity: PositiveQuantity,
  from: StockCondition,
  to: StockCondition,
  identity: Schema.NullOr(StockIdentity),
  reason: Schema.String,
  /** One of the tenant's own reasons, or null when only the text says it. */
  reasonCode: Schema.NullOr(Schema.String),
  source: Schema.NullOr(StockSource),
  changedBy: Schema.String,
  changedAt: InstantString,
})

export type StockConditionChange = Schema.Schema.Type<typeof StockConditionChange>

export type Condition = Schema.Schema.Type<typeof StockCondition>

/** Units on hand of an item in a warehouse. */
export type Units = {
  readonly tenantId: string
  readonly warehouseId: string
  readonly itemId: string
  readonly quantity: string
  readonly from: Condition
  readonly to: Condition
  readonly identity?: StockIdentity | undefined
}

const recorded = Schema.decodeUnknownSync(StockConditionChange)

export const toChange = (row: typeof stockConditionChanges.$inferSelect) =>
  recorded({
    id: row.id,
    warehouseId: row.warehouseId,
    itemId: row.itemId,
    quantity: row.quantity,
    from: row.fromCondition,
    to: row.toCondition,
    identity: row.identity,
    reason: row.reason,
    reasonCode: row.reasonCode,
    source: row.sourceType === null ? null : { type: row.sourceType, id: row.sourceId },
    changedBy: row.changedBy,
    changedAt: row.createdAt.toISOString(),
  })

/** On hand stays; only what the two unusable conditions hold of it changes. */
const shift = (
  table: typeof stockBalances | typeof lotBalances,
  { from, to }: Pick<Units, "from" | "to">,
  quantity: string,
) => ({
  ...(from === "available" ? undefined : { [from]: sql`${table[from]} - ${quantity}` }),
  ...(to === "available" ? undefined : { [to]: sql`${table[to]} + ${quantity}` }),
  updatedAt: new Date(),
})

export const balanceKey = ({
  tenantId,
  warehouseId,
  itemId,
}: Omit<Units, "quantity" | "from" | "to">) =>
  and(
    eq(stockBalances.tenantId, tenantId),
    eq(stockBalances.warehouseId, warehouseId),
    eq(stockBalances.itemId, itemId),
  )

export const lockBalance = async (
  tx: DrizzleTransaction,
  units: Omit<Units, "quantity" | "from" | "to">,
) => {
  const [row] = await tx
    .select(quantitiesOf(stockBalances))
    .from(stockBalances)
    .where(balanceKey(units))
    .for("update")

  return row === undefined ? undefined : balanceOf(row)
}

export type HeldLotRow = {
  readonly lotId: string
  readonly code: string
  readonly balance: ReturnType<typeof balanceOf>
}

/** The named lots as the warehouse holds them, locked. */
export const lockLots = async (
  tx: DrizzleTransaction,
  units: Units,
): Promise<ReadonlyArray<HeldLotRow>> => {
  const codes = (units.identity?.lots ?? []).map(({ code }) => code)

  if (codes.length === 0) return []

  const rows = await tx
    .select({ lotId: lots.id, code: lots.code, ...quantitiesOf(lotBalances) })
    .from(lotBalances)
    .innerJoin(lots, and(eq(lots.tenantId, lotBalances.tenantId), eq(lots.id, lotBalances.lotId)))
    .where(
      and(
        eq(lotBalances.tenantId, units.tenantId),
        eq(lotBalances.warehouseId, units.warehouseId),
        eq(lots.itemId, units.itemId),
        inArray(lots.code, codes),
      ),
    )
    .orderBy(asc(lots.id))
    .for("update", { of: lotBalances })

  return rows.map((row) => ({ lotId: row.lotId, code: row.code, balance: balanceOf(row) }))
}

type ChangeRecord = {
  readonly id?: string | undefined
  readonly reason: string
  readonly reasonCode?: string | undefined
  readonly source?: Schema.Schema.Type<typeof StockSource> | undefined
  readonly changedBy: string
}

/** Writes a change that was checked under the balance lock: the balances, the units, the fact. */
export const writeChange = async (
  tx: DrizzleTransaction,
  units: Units,
  held: ReadonlyArray<HeldLotRow>,
  record: ChangeRecord,
) => {
  await tx
    .update(stockBalances)
    .set(shift(stockBalances, units, units.quantity))
    .where(balanceKey(units))

  const lotIds = new Map(held.map(({ code, lotId }) => [code, lotId]))

  for (const { code, quantity } of units.identity?.lots ?? []) {
    await tx
      .update(lotBalances)
      .set(shift(lotBalances, units, quantity))
      .where(
        and(
          eq(lotBalances.tenantId, units.tenantId),
          eq(lotBalances.warehouseId, units.warehouseId),
          eq(lotBalances.lotId, lotIds.get(code)!),
        ),
      )
  }

  if (units.identity?.serials !== undefined) {
    await tx
      .update(serialUnits)
      .set({ condition: units.to, updatedAt: new Date() })
      .where(
        and(
          eq(serialUnits.tenantId, units.tenantId),
          eq(serialUnits.itemId, units.itemId),
          inArray(serialUnits.serial, [...units.identity.serials]),
        ),
      )
  }

  const { id, reason, reasonCode, source, changedBy } = record

  const [row] = await tx
    .insert(stockConditionChanges)
    .values({
      ...omitUndefined({ id, reasonCode, identity: units.identity }),
      tenantId: units.tenantId,
      warehouseId: units.warehouseId,
      itemId: units.itemId,
      quantity: units.quantity,
      fromCondition: units.from,
      toCondition: units.to,
      ...(source === undefined ? undefined : { sourceType: source.type, sourceId: source.id }),
      reason,
      changedBy,
      // The lock is held now; the transaction may have waited for it since it began.
      createdAt: sql`clock_timestamp()`,
    })
    .returning()

  return toChange(row!)
}

type LotOf = { readonly tenantId: string; readonly itemId: string }

/**
 * The hold on each of these lots, by code. The lots are locked against a hold that starts or ends, so
 * the answer holds until the end of the transaction; the caller has the balances already.
 */
export const holdsOf = async (
  tx: DrizzleTransaction,
  { tenantId, itemId }: LotOf,
  codes: ReadonlyArray<string>,
) => {
  if (codes.length === 0) return new Map<string, Condition>()

  const locked = await tx
    .select({ id: lots.id, code: lots.code })
    .from(lots)
    .where(
      and(eq(lots.tenantId, tenantId), eq(lots.itemId, itemId), inArray(lots.code, [...codes])),
    )
    .orderBy(asc(lots.id))
    .for("share")

  if (locked.length === 0) return new Map<string, Condition>()

  const rows = await tx
    .select({ lotId: lotHolds.lotId, condition: lotHolds.condition })
    .from(lotHolds)
    .where(
      and(
        eq(lotHolds.tenantId, tenantId),
        inArray(
          lotHolds.lotId,
          locked.map(({ id }) => id),
        ),
        isNull(lotHolds.endedAt),
      ),
    )

  const codeOf = new Map(locked.map(({ id, code }) => [id, code]))

  return new Map(rows.map(({ lotId, condition }) => [codeOf.get(lotId)!, condition]))
}

/**
 * A held lot stays held (INV-COND-3): whatever of it just arrived as available stock goes to the
 * condition the lot is held in, as a recorded change. Called after every write that adds units.
 */
export const keepLotsHeld = async (
  tx: DrizzleTransaction,
  arrived: LotOf & {
    readonly warehouseId: string
    readonly identity: StockIdentity | undefined
    readonly changedBy: string
  },
) => {
  const { tenantId, warehouseId, itemId, identity, changedBy } = arrived

  const holds = await holdsOf(
    tx,
    arrived,
    (identity?.lots ?? []).map(({ code }) => code),
  )

  for (const [code, to] of holds) {
    const named = (quantity: string): Units => ({
      tenantId,
      warehouseId,
      itemId,
      from: "available",
      to,
      quantity,
      identity: { lots: [{ code, quantity }] },
    })

    const held = await lockLots(tx, named("1"))
    const available = held[0] === undefined ? 0n : heldIn(held[0].balance, "available")

    if (available > 0n) {
      await writeChange(tx, named(String(available)), held, {
        reason: "The lot is on hold",
        changedBy,
      })
    }
  }
}
