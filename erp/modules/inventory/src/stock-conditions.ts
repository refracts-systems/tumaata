import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  lotBalances,
  lotMovements,
  lots,
  movements,
  reservations,
  serialUnits,
  stockBalances,
  stockConditionChanges,
  stockTransfers,
  valuationEntries,
  warehouses,
} from "../../../../db/schema/inventory.ts"
import {
  Database,
  type DatabaseFailure,
  type DrizzleTransaction,
  InstantString,
  omitUndefined,
  PositiveQuantity,
  TrimmedText,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  reachingCommand,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import {
  InventoryReferenceNotFound,
  StockConditionChangeConflict,
  StockUnavailable,
  type TrackedIdentityInvalid,
  type TrackedIdentityRequired,
  TrackedIdentityUnavailable,
} from "./errors.ts"
import { StockIdentity, TrackingCode } from "./stock-identity.ts"
import { StockCondition, StockSource, UnusableCondition } from "./stock-keeping-contract.ts"
import { heldIn } from "./stock-rules.ts"
import {
  balanceOf,
  identityFailure,
  identityKey,
  identityMismatch,
  type IdentityProblem,
  quantitiesOf,
  trackingOf,
} from "./tracking.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }
const Reason = TrimmedText(500)

export const ChangeStockConditionInput = Schema.Struct({
  ...ScopedInput,
  /** The id of the change; repeating the same request returns the recorded change. */
  changeId: Uuid,
  warehouseId: Uuid,
  itemId: Uuid,
  quantity: PositiveQuantity,
  from: StockCondition,
  to: StockCondition,
  /** The lots or serials of a tracked item; an untracked item takes none. */
  identity: Schema.optionalKey(StockIdentity),
  reason: Reason,
  /** The document that asks for it, such as an inspection. */
  source: Schema.optionalKey(StockSource),
}).check(Schema.makeFilter(({ from, to }) => from !== to, { expected: "two different conditions" }))

export const HoldLotInput = Schema.Struct({
  ...ScopedInput,
  itemId: Uuid,
  lot: TrackingCode,
  to: UnusableCondition,
  reason: Reason,
})

export const ListStockConditionChangesInput = Schema.Struct({
  ...ScopedInput,
  warehouseId: Schema.optionalKey(Uuid),
  itemId: Schema.optionalKey(Uuid),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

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
  source: Schema.NullOr(StockSource),
  changedBy: Schema.String,
  changedAt: InstantString,
})

export type StockConditionChange = Schema.Schema.Type<typeof StockConditionChange>

/** Open reservations that the stock left available may not cover any more, at most 200. */
const ReservationIds = Schema.Array(Uuid)

export const ChangedStockCondition = Schema.Struct({
  change: StockConditionChange,
  reservationIds: ReservationIds,
})

export type ChangedStockCondition = Schema.Schema.Type<typeof ChangedStockCondition>

export const HeldLot = Schema.Struct({
  /** One change per warehouse and earlier condition; empty when the lot was held already. */
  changes: Schema.Array(StockConditionChange),
  reservationIds: ReservationIds,
  /**
   * What left the company before, the newest first and at most 200: the owner of the source
   * document says who has it. Counts, corrections, and transfers are not among them.
   */
  issued: Schema.Array(
    Schema.Struct({
      warehouseId: Uuid,
      quantity: PositiveQuantity,
      source: Schema.NullOr(StockSource),
      issuedAt: InstantString,
    }),
  ),
  moreIssued: Schema.Boolean,
})

export type HeldLot = Schema.Schema.Type<typeof HeldLot>

type Failure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/**
 * Whether stock on hand may be used (ADR-0197). To hold stock and to release it are two
 * capabilities, because releasing is the quality decision.
 */
export interface StockConditionService {
  /** Changes in the legal entities the caller reaches, the newest first. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListStockConditionChangesInput>,
  ) => Effect.Effect<ReadonlyArray<StockConditionChange>, Failure>
  /** Changes the condition of stock in one warehouse, also of stock that is reserved. */
  readonly change: (
    input: Schema.Codec.Encoded<typeof ChangeStockConditionInput>,
  ) => Effect.Effect<
    ChangedStockCondition,
    | InventoryReferenceNotFound
    | StockConditionChangeConflict
    | StockUnavailable
    | TrackedIdentityInvalid
    | TrackedIdentityRequired
    | TrackedIdentityUnavailable
    | Failure
  >
  /** Holds a lot in every warehouse at once, and says who was promised it and where it went. */
  readonly holdLot: (
    input: Schema.Codec.Encoded<typeof HoldLotInput>,
  ) => Effect.Effect<HeldLot, TrackedIdentityUnavailable | Failure>
}

export const StockConditionService = Context.Service<StockConditionService>(
  "tumaata/StockConditionService",
)

type Condition = Schema.Schema.Type<typeof StockCondition>

/** Units on hand of an item in a warehouse. */
type Units = {
  readonly tenantId: string
  readonly warehouseId: string
  readonly itemId: string
  readonly quantity: string
  readonly from: Condition
  readonly to: Condition
  readonly identity?: StockIdentity | undefined
}

const recorded = Schema.decodeUnknownSync(StockConditionChange)

const toChange = (row: typeof stockConditionChanges.$inferSelect) =>
  recorded({
    id: row.id,
    warehouseId: row.warehouseId,
    itemId: row.itemId,
    quantity: row.quantity,
    from: row.fromCondition,
    to: row.toCondition,
    identity: row.identity,
    reason: row.reason,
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

const balanceKey = ({ tenantId, warehouseId, itemId }: Omit<Units, "quantity" | "from" | "to">) =>
  and(
    eq(stockBalances.tenantId, tenantId),
    eq(stockBalances.warehouseId, warehouseId),
    eq(stockBalances.itemId, itemId),
  )

const lockBalance = async (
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

type HeldLotRow = {
  readonly lotId: string
  readonly code: string
  readonly balance: ReturnType<typeof balanceOf>
}

/** The named lots as the warehouse holds them, locked. */
const lockLots = async (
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

/** The first named lot or serial that is not here in the condition it is taken from. */
const identityNotHeld = async (
  tx: DrizzleTransaction,
  units: Units,
  held: ReadonlyArray<HeldLotRow>,
): Promise<IdentityProblem | undefined> => {
  const byCode = new Map(held.map((lot) => [lot.code, lot.balance]))

  const short = units.identity?.lots?.find(({ code, quantity }) => {
    const balance = byCode.get(code)

    return balance === undefined || heldIn(balance, units.from) < BigInt(quantity)
  })

  if (short !== undefined) {
    return { kind: "unavailable", itemId: units.itemId, identity: short.code }
  }

  const serials = units.identity?.serials ?? []

  if (serials.length === 0) return undefined

  const rows = await tx
    .select({ serial: serialUnits.serial })
    .from(serialUnits)
    .where(
      and(
        eq(serialUnits.tenantId, units.tenantId),
        eq(serialUnits.itemId, units.itemId),
        inArray(serialUnits.serial, [...serials]),
        eq(serialUnits.status, "in_stock"),
        eq(serialUnits.warehouseId, units.warehouseId),
        eq(serialUnits.condition, units.from),
      ),
    )
    .orderBy(asc(serialUnits.id))
    .for("update")

  const here = new Set(rows.map(({ serial }) => serial))
  const missing = serials.find((serial) => !here.has(serial))

  return missing === undefined
    ? undefined
    : { kind: "unavailable", itemId: units.itemId, identity: missing }
}

type ChangeRecord = {
  readonly id?: string | undefined
  readonly reason: string
  readonly source?: Schema.Schema.Type<typeof StockSource> | undefined
  readonly changedBy: string
}

/** Writes a change that was checked under the balance lock: the balances, the units, the fact. */
const write = async (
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

  const { id, reason, source, changedBy } = record

  const [row] = await tx
    .insert(stockConditionChanges)
    .values({
      ...omitUndefined({ id, identity: units.identity }),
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

/**
 * The open reservations a change leaves uncovered: those that name a lot or serial changed, and
 * those of a quantity when less is available than promised. The oldest first.
 */
const uncovered = async (tx: DrizzleTransaction, units: Units) => {
  if (units.to === "available") return []

  const [balance] = await tx
    .select(quantitiesOf(stockBalances))
    .from(stockBalances)
    .where(balanceKey(units))

  if (balance === undefined) return []

  const { reserved, ...rest } = balanceOf(balance)
  const short = heldIn({ ...rest, reserved }, "available") < reserved

  const overpromised = new Set(
    (await lockLots(tx, units))
      .filter((lot) => heldIn(lot.balance, "available") < lot.balance.reserved)
      .map(({ code }) => code),
  )

  const serials = new Set(units.identity?.serials)

  const open = await tx
    .select({ id: reservations.id, identity: reservations.identity })
    .from(reservations)
    .where(
      and(
        eq(reservations.tenantId, units.tenantId),
        eq(reservations.warehouseId, units.warehouseId),
        eq(reservations.itemId, units.itemId),
        eq(reservations.status, "active"),
      ),
    )
    .orderBy(asc(reservations.createdAt), asc(reservations.id))

  return open
    .filter(({ identity }) => {
      if (identity === null) return short
      // SAFETY: the column is written only from a validated StockIdentity.
      const named = identity as StockIdentity

      return (
        (named.lots ?? []).some(({ code }) => overpromised.has(code)) ||
        (named.serials ?? []).some((serial) => serials.has(serial))
      )
    })
    .map(({ id }) => id)
}

const COUNT_SOURCE_TYPE = "inventory.stock_count"
const listed = 200

/** Issues of a lot to someone outside: by a document, or by fulfilling a reservation. */
const issuesOf = async (tx: DrizzleTransaction, tenantId: string, lotId: string) => {
  const rows = await tx
    .select({
      warehouseId: movements.warehouseId,
      quantity: lotMovements.quantity,
      referenceId: movements.referenceId,
      sourceType: valuationEntries.sourceType,
      sourceId: valuationEntries.sourceId,
      createdAt: movements.createdAt,
    })
    .from(lotMovements)
    .innerJoin(
      movements,
      and(eq(movements.tenantId, lotMovements.tenantId), eq(movements.id, lotMovements.movementId)),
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
        eq(lotMovements.lotId, lotId),
        lt(lotMovements.quantity, "0"),
        isNull(stockTransfers.id),
        or(
          and(isNotNull(valuationEntries.id), ne(valuationEntries.sourceType, COUNT_SOURCE_TYPE)),
          // A correction has a reason and no valuation; a fulfilled reservation has neither.
          and(isNull(valuationEntries.id), isNull(movements.reason)),
        ),
      ),
    )
    .orderBy(desc(movements.createdAt), desc(movements.id))
    .limit(listed + 1)

  return rows.map((row) => ({
    warehouseId: row.warehouseId,
    quantity: String(-BigInt(row.quantity)),
    source:
      row.sourceType !== null && row.sourceId !== null
        ? { type: row.sourceType, id: row.sourceId }
        : row.referenceId === null
          ? null
          : { type: "inventory.reservation", id: row.referenceId },
    issuedAt: row.createdAt.toISOString(),
  }))
}

type Change = Schema.Schema.Type<typeof ChangeStockConditionInput>

/** What a change says, without who said it and when: a repeated request says the same. */
const contentOf = (
  change: Pick<Change, "warehouseId" | "itemId" | "quantity" | "from" | "to" | "reason"> & {
    readonly identity?: StockIdentity | null | undefined
    readonly source?: Schema.Schema.Type<typeof StockSource> | null | undefined
  },
) =>
  JSON.stringify([
    change.warehouseId,
    change.itemId,
    change.quantity,
    change.from,
    change.to,
    change.reason,
    change.source?.type,
    change.source?.id,
    identityKey(change.identity ?? undefined),
  ])

type Outcome =
  | { readonly conflict: true }
  | { readonly short: true }
  | { readonly problem: IdentityProblem }
  | { readonly done: ChangedStockCondition }

const applyChange = async (tx: DrizzleTransaction, input: Change): Promise<Outcome> => {
  const { tenantId, itemId, changeId } = input
  const balance = await lockBalance(tx, input)

  const [earlier] = await tx
    .select()
    .from(stockConditionChanges)
    .where(
      and(eq(stockConditionChanges.tenantId, tenantId), eq(stockConditionChanges.id, changeId)),
    )

  if (earlier !== undefined) {
    const change = toChange(earlier)

    return contentOf(change) === contentOf(input)
      ? { done: { change, reservationIds: (await uncovered(tx, input)).slice(0, listed) } }
      : { conflict: true }
  }

  if (balance === undefined || heldIn(balance, input.from) < BigInt(input.quantity)) {
    return { short: true }
  }

  const tracking = (await trackingOf(tx, tenantId, [itemId])).get(itemId) ?? "none"
  const mismatch = identityMismatch(itemId, tracking, BigInt(input.quantity), input.identity)

  if (mismatch !== undefined) return { problem: mismatch }

  const held = await lockLots(tx, input)
  const notHeld = await identityNotHeld(tx, input, held)

  if (notHeld !== undefined) return { problem: notHeld }

  const change = await write(tx, input, held, {
    id: changeId,
    reason: input.reason,
    source: input.source,
    changedBy: input.principal.userAccountId,
  })

  return { done: { change, reservationIds: (await uncovered(tx, input)).slice(0, listed) } }
}

/**
 * Locks the balance of every warehouse that holds the lot, and gives the warehouses. While it waited
 * a transfer can have moved units to one it did not see, so it looks again until nothing is new.
 */
const lockPlacesOf = async (
  tx: DrizzleTransaction,
  lot: { readonly tenantId: string; readonly itemId: string; readonly lotId: string },
  seen: ReadonlyArray<string> = [],
): Promise<ReadonlyArray<string>> => {
  const rows = await tx
    .select({ warehouseId: stockBalances.warehouseId })
    .from(stockBalances)
    .innerJoin(
      lotBalances,
      and(
        eq(lotBalances.tenantId, stockBalances.tenantId),
        eq(lotBalances.warehouseId, stockBalances.warehouseId),
      ),
    )
    .where(
      and(
        eq(stockBalances.tenantId, lot.tenantId),
        eq(stockBalances.itemId, lot.itemId),
        eq(lotBalances.lotId, lot.lotId),
        gt(lotBalances.onHand, "0"),
      ),
    )
    .orderBy(asc(stockBalances.warehouseId))
    .for("update", { of: stockBalances })

  const places = rows.map(({ warehouseId }) => warehouseId)

  return places.every((place) => seen.includes(place)) ? places : lockPlacesOf(tx, lot, places)
}

const holdEverywhere = async (
  tx: DrizzleTransaction,
  input: Schema.Schema.Type<typeof HoldLotInput>,
): Promise<HeldLot | undefined> => {
  const { tenantId, itemId, to } = input

  const [lot] = await tx
    .select({ id: lots.id })
    .from(lots)
    .where(and(eq(lots.tenantId, tenantId), eq(lots.itemId, itemId), eq(lots.code, input.lot)))

  if (lot === undefined) return undefined

  const places = await lockPlacesOf(tx, { tenantId, itemId, lotId: lot.id })
  const changes: StockConditionChange[] = []
  const reservationIds: string[] = []

  for (const warehouseId of places) {
    const place = { tenantId, warehouseId, itemId, to }

    const named = (quantity: string, from: Condition): Units => ({
      ...place,
      from,
      quantity,
      identity: { lots: [{ code: input.lot, quantity }] },
    })

    const held = await lockLots(tx, named("1", "available"))

    if (held[0] === undefined) continue

    for (const from of StockCondition.literals) {
      const quantity = heldIn(held[0].balance, from)

      if (from === to || quantity === 0n) continue

      changes.push(
        await write(tx, named(String(quantity), from), held, {
          reason: input.reason,
          changedBy: input.principal.userAccountId,
        }),
      )
    }

    reservationIds.push(...(await uncovered(tx, named("1", "available"))))
  }

  const issued = await issuesOf(tx, tenantId, lot.id)

  return {
    changes,
    reservationIds: reservationIds.slice(0, listed),
    issued: issued.slice(0, listed),
    moreIssued: issued.length > listed,
  }
}

export const makeStockConditionService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const reaching = reachingCommand(authorization)
  const authorized = scopedCommand(authorization)

  const legalEntityOf = (tenantId: string, warehouseId: string) =>
    database
      .query(
        (db) =>
          db
            .select({ legalEntityId: warehouses.legalEntityId })
            .from(warehouses)
            .where(and(eq(warehouses.tenantId, tenantId), eq(warehouses.id, warehouseId))),
        "inventory.stock_condition.warehouse",
      )
      .pipe(Effect.map(([warehouse]) => warehouse?.legalEntityId ?? null))

  const list = Effect.fn("StockConditionService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListStockConditionChangesInput>,
  ) {
    const { decoded, within, require } = yield* reaching(
      ListStockConditionChangesInput,
      InventoryCapabilities.stockRead,
    )(input)

    const { tenantId, warehouseId, itemId, limit = 100 } = decoded

    // One warehouse of another legal entity is refused, not shown as empty (ADR-0187 decision 9).
    if (warehouseId !== undefined) yield* require(yield* legalEntityOf(tenantId, warehouseId))

    const rows = yield* database.query(
      (db) =>
        db
          .select({ change: stockConditionChanges })
          .from(stockConditionChanges)
          .innerJoin(
            warehouses,
            and(
              eq(warehouses.tenantId, stockConditionChanges.tenantId),
              eq(warehouses.id, stockConditionChanges.warehouseId),
            ),
          )
          .where(
            and(
              eq(stockConditionChanges.tenantId, tenantId),
              within(warehouses.legalEntityId),
              warehouseId === undefined
                ? undefined
                : eq(stockConditionChanges.warehouseId, warehouseId),
              itemId === undefined ? undefined : eq(stockConditionChanges.itemId, itemId),
            ),
          )
          .orderBy(desc(stockConditionChanges.createdAt), desc(stockConditionChanges.id))
          .limit(limit),
      "inventory.stock_condition.list",
    )

    return rows.map(({ change }) => toChange(change))
  })

  const change = Effect.fn("StockConditionService.change")(function* (
    input: Schema.Codec.Encoded<typeof ChangeStockConditionInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ChangeStockConditionInput,
      input.to === "available"
        ? InventoryCapabilities.conditionRelease
        : InventoryCapabilities.conditionHold,
    )(input)

    const { tenantId, warehouseId, itemId, quantity, changeId } = decoded
    const legalEntityId = yield* legalEntityOf(tenantId, warehouseId)

    yield* require(legalEntityId)

    if (legalEntityId === null) {
      return yield* Effect.fail(new InventoryReferenceNotFound({ tenantId, warehouseId, itemId }))
    }

    const outcome = yield* database.transaction(
      (tx) => applyChange(tx, decoded),
      "inventory.stock_condition.change",
    )

    if ("conflict" in outcome) {
      return yield* Effect.fail(new StockConditionChangeConflict({ tenantId, changeId }))
    }

    if ("short" in outcome) {
      return yield* Effect.fail(
        new StockUnavailable({ tenantId, warehouseId, itemId, requested: quantity }),
      )
    }

    if ("problem" in outcome) {
      return yield* Effect.fail(identityFailure(tenantId, outcome.problem))
    }

    return outcome.done
  })

  const holdLot = Effect.fn("StockConditionService.holdLot")(function* (
    input: Schema.Codec.Encoded<typeof HoldLotInput>,
  ) {
    // A lot can be in warehouses of every legal entity, so the grant is for the tenant.
    const decoded = yield* authorized(HoldLotInput, InventoryCapabilities.conditionHold)(input)

    const held = yield* database.transaction(
      (tx) => holdEverywhere(tx, decoded),
      "inventory.stock_condition.hold_lot",
    )

    if (held === undefined) {
      const { tenantId, itemId, lot } = decoded

      return yield* Effect.fail(new TrackedIdentityUnavailable({ tenantId, itemId, identity: lot }))
    }

    return held
  })

  return { list, change, holdLot } satisfies StockConditionService
})

export const StockConditionsLive = Layer.effect(StockConditionService, makeStockConditionService)
