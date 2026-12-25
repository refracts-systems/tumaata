import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  lotBalances,
  lotHolds,
  lotMovements,
  lots,
  movements,
  reservations,
  serialUnits,
  stockBalances,
  stockConditionChanges,
  stockConditionReasons,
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
  reachingWarehouses,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import {
  InventoryReferenceNotFound,
  LotNotOnHold,
  LotOnHold,
  StockConditionChangeConflict,
  StockConditionReasonUnknown,
  StockUnavailable,
  type TrackedIdentityInvalid,
  type TrackedIdentityRequired,
  TrackedIdentityUnavailable,
} from "./errors.ts"
import {
  holdsOf,
  lockBalance,
  lockLots,
  type HeldLotRow,
  balanceKey,
  StockConditionChange,
  toChange,
  type Units,
  writeChange,
} from "./condition-changes.ts"
import {
  claimedOfLot,
  claimsAt,
  InspectionClaims,
  type ReadClaims,
  takesClaimed,
} from "./inspection-claims.ts"
import { StockIdentity, TrackingCode } from "./stock-identity.ts"
import { makeRenewLot } from "./lot-facts.ts"
import {
  type CorrectedLot,
  type RenewLotInput,
  StockCondition,
  StockSource,
  UnusableCondition,
} from "./stock-keeping-contract.ts"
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

const ReasonCode = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]{0,39}$/, { expected: "a code such as supplier_recall" }),
)

/** Why a tenant holds or releases stock. It groups reports; the condition alone has behavior. */
export const StockConditionReason = Schema.Struct({
  code: ReasonCode,
  label: TrimmedText(120),
  /** An inactive reason stays readable and is no longer chosen. */
  active: Schema.Boolean,
})

export type StockConditionReason = Schema.Schema.Type<typeof StockConditionReason>

export const ListStockConditionReasonsInput = Schema.Struct(ScopedInput)

export const SetStockConditionReasonInput = Schema.Struct({
  ...ScopedInput,
  ...StockConditionReason.fields,
})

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
  /** One of the tenant's own active reasons. */
  reasonCode: Schema.optionalKey(ReasonCode),
  /** The document that asks for it, such as an inspection. */
  source: Schema.optionalKey(StockSource),
}).check(Schema.makeFilter(({ from, to }) => from !== to, { expected: "two different conditions" }))

export const HoldLotInput = Schema.Struct({
  ...ScopedInput,
  itemId: Uuid,
  lot: TrackingCode,
  to: UnusableCondition,
  reason: Reason,
  reasonCode: Schema.optionalKey(ReasonCode),
})

export const ReleaseLotInput = Schema.Struct({
  ...ScopedInput,
  itemId: Uuid,
  lot: TrackingCode,
  /**
   * What becomes of the units in the condition the lot was held in, in every warehouse. Omitted, they
   * stay in it and are released apart, such as when some of them are damaged.
   */
  to: Schema.optionalKey(StockCondition),
  reason: Reason,
  reasonCode: Schema.optionalKey(ReasonCode),
})

export const ListStockConditionChangesInput = Schema.Struct({
  ...ScopedInput,
  warehouseId: Schema.optionalKey(Uuid),
  itemId: Schema.optionalKey(Uuid),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

/** Open reservations that the stock left available may not cover any more, at most 200. */
const ReservationIds = Schema.Array(Uuid)

export const ChangedStockCondition = Schema.Struct({
  /** The legal entity of the warehouse. */
  legalEntityId: Uuid,
  change: StockConditionChange,
  reservationIds: ReservationIds,
})

export type ChangedStockCondition = Schema.Schema.Type<typeof ChangedStockCondition>

export const HeldLot = Schema.Struct({
  /**
   * One change per warehouse and earlier condition; empty when the lot was held already. Units that
   * could not be used before keep their condition.
   */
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

export const ReleasedLot = Schema.Struct({ changes: Schema.Array(StockConditionChange) })

export type ReleasedLot = Schema.Schema.Type<typeof ReleasedLot>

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
    | LotOnHold
    | StockConditionChangeConflict
    | StockConditionReasonUnknown
    | StockUnavailable
    | TrackedIdentityInvalid
    | TrackedIdentityRequired
    | TrackedIdentityUnavailable
    | Failure
  >
  /**
   * Holds a lot in every warehouse at once, and says who was promised it and where it went. What
   * arrives of it later is held too, until the lot is released.
   */
  readonly holdLot: (
    input: Schema.Codec.Encoded<typeof HoldLotInput>,
  ) => Effect.Effect<HeldLot, StockConditionReasonUnknown | TrackedIdentityUnavailable | Failure>
  /** Ends the hold of a lot in every warehouse. */
  readonly releaseLot: (
    input: Schema.Codec.Encoded<typeof ReleaseLotInput>,
  ) => Effect.Effect<ReleasedLot, LotNotOnHold | StockConditionReasonUnknown | Failure>
  /** Lets a lot that was tested again leave until another day; a test never shortens that. */
  readonly renewLot: (
    input: Schema.Codec.Encoded<typeof RenewLotInput>,
  ) => Effect.Effect<CorrectedLot, TrackedIdentityInvalid | TrackedIdentityUnavailable | Failure>
  /** The tenant's own reasons, also those that are no longer chosen. */
  readonly listReasons: (
    input: Schema.Codec.Encoded<typeof ListStockConditionReasonsInput>,
  ) => Effect.Effect<ReadonlyArray<StockConditionReason>, Failure>
  /** Adds a reason, or changes the label or the state of the one with this code. */
  readonly setReason: (
    input: Schema.Codec.Encoded<typeof SetStockConditionReasonInput>,
  ) => Effect.Effect<StockConditionReason, Failure>
}

export const StockConditionService = Context.Service<StockConditionService>(
  "tumaata/StockConditionService",
)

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
    readonly reasonCode?: string | null | undefined
  },
) =>
  JSON.stringify([
    change.warehouseId,
    change.itemId,
    change.quantity,
    change.from,
    change.to,
    change.reason,
    change.reasonCode ?? undefined,
    change.source?.type,
    change.source?.id,
    identityKey(change.identity ?? undefined),
  ])

type Outcome =
  | { readonly unknownReason: true }
  | { readonly heldLot: string }
  | { readonly conflict: true }
  | { readonly short: true }
  | { readonly problem: IdentityProblem }
  | { readonly done: Omit<ChangedStockCondition, "legalEntityId"> }

/**
 * A document that inspects stock needs its own grant, for both answers. Without a document, holding and
 * releasing are two grants.
 */
const capabilityFor = ({ from, to, source }: Pick<Change, "from" | "to" | "source">) => {
  if (source !== undefined && (from === "inspection" || to === "inspection")) {
    return InventoryCapabilities.conditionInspect
  }

  return to === "available"
    ? InventoryCapabilities.conditionRelease
    : InventoryCapabilities.conditionHold
}

type Coded = { readonly tenantId: string; readonly reasonCode?: string | undefined }

/** Whether a reason is given that the tenant does not have, or no longer uses. */
const reasonUnknown = async (tx: DrizzleTransaction, { tenantId, reasonCode }: Coded) => {
  if (reasonCode === undefined) return false

  const [reason] = await tx
    .select({ active: stockConditionReasons.active })
    .from(stockConditionReasons)
    .where(
      and(eq(stockConditionReasons.tenantId, tenantId), eq(stockConditionReasons.code, reasonCode)),
    )

  return reason?.active !== true
}

/** The first of these lots that is on hold, so it is released as a whole or not at all. */
const heldLotOf = async (tx: DrizzleTransaction, { tenantId, itemId, to, identity }: Change) => {
  if (to !== "available") return undefined

  const holds = await holdsOf(
    tx,
    { tenantId, itemId },
    (identity?.lots ?? []).map(({ code }) => code),
  )

  return holds.keys().next().value
}

/** Why a new change is refused before the units are looked at. */
const refusalOf = async (
  tx: DrizzleTransaction,
  input: Change,
  readClaims: ReadClaims,
  balance: Awaited<ReturnType<typeof lockBalance>>,
): Promise<Outcome | undefined> => {
  if (await reasonUnknown(tx, input)) return { unknownReason: true }

  if (balance === undefined || heldIn(balance, input.from) < BigInt(input.quantity)) {
    return { short: true }
  }

  // Units under inspection wait for the document that decides, which names itself as the source.
  if (input.source === undefined) {
    const leaving = { ...input, condition: input.from, quantity: -BigInt(input.quantity) }

    if (await takesClaimed(tx, readClaims, leaving)) return { short: true }
  }

  const heldLot = await heldLotOf(tx, input)

  return heldLot === undefined ? undefined : { heldLot }
}

const applyChange = async (
  tx: DrizzleTransaction,
  input: Change,
  readClaims: ReadClaims,
): Promise<Outcome> => {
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

  const refused = await refusalOf(tx, input, readClaims, balance)

  if (refused !== undefined) return refused

  const tracking = (await trackingOf(tx, tenantId, [itemId])).get(itemId) ?? "none"
  const mismatch = identityMismatch(itemId, tracking, BigInt(input.quantity), input.identity)

  if (mismatch !== undefined) return { problem: mismatch }

  const held = await lockLots(tx, input)
  const notHeld = await identityNotHeld(tx, input, held)

  if (notHeld !== undefined) return { problem: notHeld }

  const change = await writeChange(tx, input, held, {
    id: changeId,
    reason: input.reason,
    reasonCode: input.reasonCode,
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

/** The open hold of a lot, with the lot locked against receipts and other holds. */
const openHold = async (tx: DrizzleTransaction, tenantId: string, lotId: string) => {
  await tx
    .select({ id: lots.id })
    .from(lots)
    .where(and(eq(lots.tenantId, tenantId), eq(lots.id, lotId)))
    .for("no key update")

  const [hold] = await tx
    .select({ id: lotHolds.id, condition: lotHolds.condition })
    .from(lotHolds)
    .where(
      and(eq(lotHolds.tenantId, tenantId), eq(lotHolds.lotId, lotId), isNull(lotHolds.endedAt)),
    )

  return hold
}

type Ended = Pick<
  Schema.Schema.Type<typeof ReleaseLotInput>,
  "tenantId" | "principal" | "reason" | "reasonCode"
>

const endHold = (tx: DrizzleTransaction, holdId: string, input: Ended) =>
  tx
    .update(lotHolds)
    .set({
      endedAt: sql`clock_timestamp()`,
      endedBy: input.principal.userAccountId,
      endReason: input.reason,
      ...omitUndefined({ endReasonCode: input.reasonCode }),
    })
    .where(and(eq(lotHolds.tenantId, input.tenantId), eq(lotHolds.id, holdId)))

/**
 * Opens the hold, in place of one in the other condition, which it returns; the same hold again stays
 * as it is.
 */
const startHold = async (
  tx: DrizzleTransaction,
  lotId: string,
  input: Schema.Schema.Type<typeof HoldLotInput>,
) => {
  const open = await openHold(tx, input.tenantId, lotId)

  if (open?.condition === input.to) return undefined

  if (open !== undefined) await endHold(tx, open.id, input)

  await tx.insert(lotHolds).values({
    tenantId: input.tenantId,
    lotId,
    condition: input.to,
    reason: input.reason,
    ...omitUndefined({ reasonCode: input.reasonCode }),
    heldBy: input.principal.userAccountId,
    createdAt: sql`clock_timestamp()`,
  })

  return open?.condition
}

type Lots = Schema.Schema.Type<typeof HoldLotInput | typeof ReleaseLotInput>

const lotOf = async (tx: DrizzleTransaction, { tenantId, itemId, lot: code }: Lots) => {
  const [lot] = await tx
    .select({ id: lots.id })
    .from(lots)
    .where(and(eq(lots.tenantId, tenantId), eq(lots.itemId, itemId), eq(lots.code, code)))

  return lot?.id
}

/** Every unit of a lot in one condition and one warehouse. */
type LotUnits = Pick<Units, "warehouseId" | "from" | "to">

/**
 * Changes the condition of a lot in one warehouse. What waits for an inspection stays: its document
 * decides, and may accept it once the lot is not on hold.
 */
const changeLot = async (
  tx: DrizzleTransaction,
  input: Lots,
  readClaims: ReadClaims,
  { from, to, warehouseId }: LotUnits,
): Promise<ReadonlyArray<StockConditionChange>> => {
  const { tenantId, itemId, lot: code, reason, reasonCode, principal } = input
  const place = { tenantId, warehouseId, itemId, from, to }

  const named = (quantity: string): Units => ({
    ...place,
    quantity,
    identity: { lots: [{ code, quantity }] },
  })

  const held = await lockLots(tx, named("1"))

  if (from === to || held[0] === undefined) return []

  const claimed =
    from === "inspection" ? claimedOfLot(await claimsAt(tx, readClaims, place), code) : 0n

  const quantity = heldIn(held[0].balance, from) - claimed

  if (quantity <= 0n) return []

  const changedBy = principal.userAccountId

  return [await writeChange(tx, named(String(quantity)), held, { reason, reasonCode, changedBy })]
}

const releaseEverywhere = async (
  tx: DrizzleTransaction,
  input: Schema.Schema.Type<typeof ReleaseLotInput>,
  readClaims: ReadClaims,
): Promise<ReleasedLot | "not_held" | "unknown_reason"> => {
  const { tenantId, itemId } = input

  if (await reasonUnknown(tx, input)) return "unknown_reason"

  const lotId = await lotOf(tx, input)

  if (lotId === undefined) return "not_held"

  const key = { tenantId, itemId, lotId }
  const seen = await lockPlacesOf(tx, key)
  const hold = await openHold(tx, tenantId, lotId)

  if (hold === undefined) return "not_held"

  await endHold(tx, hold.id, input)

  const from = hold.condition
  const to = input.to ?? from
  const changes: StockConditionChange[] = []

  for (const warehouseId of await lockPlacesOf(tx, key, seen)) {
    changes.push(...(await changeLot(tx, input, readClaims, { warehouseId, from, to })))
  }

  return { changes }
}

const holdEverywhere = async (
  tx: DrizzleTransaction,
  input: Schema.Schema.Type<typeof HoldLotInput>,
  readClaims: ReadClaims,
): Promise<HeldLot | "no_lot" | "unknown_reason"> => {
  const { tenantId, itemId, lot, to } = input

  if (await reasonUnknown(tx, input)) return "unknown_reason"

  const lotId = await lotOf(tx, input)

  if (lotId === undefined) return "no_lot"

  const key = { tenantId, itemId, lotId }
  const seen = await lockPlacesOf(tx, key)
  const replaced = await startHold(tx, lotId, input)
  // Damaged units and those under inspection keep their own condition; none of them is available.
  const taken = ["available" as const, ...(replaced === undefined ? [] : [replaced])]
  const changes: StockConditionChange[] = []
  const reservationIds: string[] = []

  // A receipt that held the lot until now may have put it in a warehouse that did not have it.
  for (const warehouseId of await lockPlacesOf(tx, key, seen)) {
    for (const from of taken) {
      changes.push(...(await changeLot(tx, input, readClaims, { warehouseId, from, to })))
    }

    const place = { tenantId, warehouseId, itemId, from: "available" as const, to }
    const identity = { lots: [{ code: lot, quantity: "1" }] }

    reservationIds.push(...(await uncovered(tx, { ...place, quantity: "1", identity })))
  }

  const issued = await issuesOf(tx, tenantId, lotId)

  return {
    changes,
    reservationIds: reservationIds.slice(0, listed),
    issued: issued.slice(0, listed),
    moreIssued: issued.length > listed,
  }
}

const reasonSelection = {
  code: stockConditionReasons.code,
  label: stockConditionReasons.label,
  active: stockConditionReasons.active,
}

const unknownReason = ({ tenantId, reasonCode }: Coded) =>
  Effect.fail(new StockConditionReasonUnknown({ tenantId, code: reasonCode ?? "" }))

export const makeStockConditionService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const reaching = reachingWarehouses(authorization)
  const authorized = scopedCommand(authorization)
  const readClaims = yield* InspectionClaims

  const warehouseOf = (tenantId: string, warehouseId: string) =>
    database
      .query(
        (db) =>
          db
            .select({ id: warehouses.id, legalEntityId: warehouses.legalEntityId })
            .from(warehouses)
            .where(and(eq(warehouses.tenantId, tenantId), eq(warehouses.id, warehouseId))),
        "inventory.stock_condition.warehouse",
      )
      .pipe(Effect.map(([warehouse]) => warehouse))

  const list = Effect.fn("StockConditionService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListStockConditionChangesInput>,
  ) {
    const { decoded, within, require } = yield* reaching(
      ListStockConditionChangesInput,
      InventoryCapabilities.stockRead,
    )(input)

    const { tenantId, warehouseId, itemId, limit = 100 } = decoded

    // A warehouse the person may not see is refused, not shown as empty (ADR-0187 decision 9).
    if (warehouseId !== undefined) yield* require(yield* warehouseOf(tenantId, warehouseId))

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
              within(warehouses),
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
      capabilityFor(input),
    )(input)

    const { tenantId, warehouseId, itemId, quantity, changeId } = decoded
    const warehouse = yield* warehouseOf(tenantId, warehouseId)

    yield* require(warehouse)

    if (warehouse === undefined) {
      return yield* Effect.fail(new InventoryReferenceNotFound({ tenantId, warehouseId, itemId }))
    }

    const outcome = yield* database.transaction(
      (tx) => applyChange(tx, decoded, readClaims),
      "inventory.stock_condition.change",
    )

    if ("conflict" in outcome) {
      return yield* Effect.fail(new StockConditionChangeConflict({ tenantId, changeId }))
    }

    if ("unknownReason" in outcome) return yield* unknownReason(decoded)

    if ("heldLot" in outcome) {
      return yield* Effect.fail(new LotOnHold({ tenantId, itemId, lot: outcome.heldLot }))
    }

    if ("short" in outcome) {
      return yield* Effect.fail(
        new StockUnavailable({ tenantId, warehouseId, itemId, requested: quantity }),
      )
    }

    if ("problem" in outcome) {
      return yield* Effect.fail(identityFailure(tenantId, outcome.problem))
    }

    return { ...outcome.done, legalEntityId: warehouse.legalEntityId }
  })

  const holdLot = Effect.fn("StockConditionService.holdLot")(function* (
    input: Schema.Codec.Encoded<typeof HoldLotInput>,
  ) {
    // A lot can be in warehouses of every legal entity, so the grant is for the tenant.
    const decoded = yield* authorized(HoldLotInput, InventoryCapabilities.conditionHold)(input)

    const held = yield* database.transaction(
      (tx) => holdEverywhere(tx, decoded, readClaims),
      "inventory.stock_condition.hold_lot",
    )

    if (held === "unknown_reason") return yield* unknownReason(decoded)

    if (held === "no_lot") {
      const { tenantId, itemId, lot } = decoded

      return yield* Effect.fail(new TrackedIdentityUnavailable({ tenantId, itemId, identity: lot }))
    }

    return held
  })

  const releaseLot = Effect.fn("StockConditionService.releaseLot")(function* (
    input: Schema.Codec.Encoded<typeof ReleaseLotInput>,
  ) {
    const decoded = yield* authorized(
      ReleaseLotInput,
      InventoryCapabilities.conditionRelease,
    )(input)

    const released = yield* database.transaction(
      (tx) => releaseEverywhere(tx, decoded, readClaims),
      "inventory.stock_condition.release_lot",
    )

    if (released === "unknown_reason") return yield* unknownReason(decoded)

    if (released === "not_held") {
      const { tenantId, itemId, lot } = decoded

      return yield* Effect.fail(new LotNotOnHold({ tenantId, itemId, lot }))
    }

    return released
  })

  const listReasons = Effect.fn("StockConditionService.listReasons")(function* (
    input: Schema.Codec.Encoded<typeof ListStockConditionReasonsInput>,
  ) {
    const { decoded } = yield* reaching(
      ListStockConditionReasonsInput,
      InventoryCapabilities.stockRead,
    )(input)

    return yield* database.query(
      (db) =>
        db
          .select(reasonSelection)
          .from(stockConditionReasons)
          .where(eq(stockConditionReasons.tenantId, decoded.tenantId))
          .orderBy(asc(stockConditionReasons.code)),
      "inventory.stock_condition.reasons",
    )
  })

  const setReason = Effect.fn("StockConditionService.setReason")(function* (
    input: Schema.Codec.Encoded<typeof SetStockConditionReasonInput>,
  ) {
    const { tenantId, code, label, active } = yield* authorized(
      SetStockConditionReasonInput,
      InventoryCapabilities.conditionConfigure,
    )(input)

    const [reason] = yield* database.query(
      (db) =>
        db
          .insert(stockConditionReasons)
          .values({ tenantId, code, label, active })
          .onConflictDoUpdate({
            target: [stockConditionReasons.tenantId, stockConditionReasons.code],
            set: { label, active, updatedAt: new Date() },
          })
          .returning(reasonSelection),
      "inventory.stock_condition.set_reason",
    )

    return reason!
  })

  return {
    list,
    change,
    holdLot,
    releaseLot,
    renewLot: makeRenewLot(database, authorization),
    listReasons,
    setReason,
  } satisfies StockConditionService
})

export const StockConditionsLive = Layer.effect(StockConditionService, makeStockConditionService)
