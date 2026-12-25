import { and, asc, eq, gt, inArray, lt, ne, or, sql } from "drizzle-orm"

import {
  items,
  lotBalances,
  lotMovements,
  lots,
  serialUnits,
  type stockBalances,
} from "../../../../db/schema/inventory.ts"
import { type DrizzleTransaction, omitUndefined } from "../../../../framework/foundation/mod.ts"
import {
  LotExpired,
  LotRetestDue,
  TrackedIdentityInvalid,
  TrackedIdentityRequired,
  TrackedIdentityUnavailable,
} from "./errors.ts"
import { differingFact, factsNamed, factsOfLot, lotFactsProblem } from "./lot-facts.ts"
import type { StockIdentity } from "./stock-identity.ts"
import { hasAvailableStock, heldIn, type StockCondition } from "./stock-rules.ts"

/** What names a unit that an assignment identified (ADR-0196). */
export const ASSIGNMENT_SOURCE_TYPE = "inventory.identity_assignment"

export type Tracking = "none" | "lot" | "serial"

/** Why a tracked line cannot move; the caller turns each into its typed error (ADR-0131). */
export type IdentityProblem =
  | { readonly kind: "required"; readonly itemId: string; readonly tracking: "lot" | "serial" }
  | { readonly kind: "invalid"; readonly itemId: string; readonly reason: string }
  | { readonly kind: "unavailable"; readonly itemId: string; readonly identity: string }

/** The typed failure for a tracked line that cannot move. */
export const identityFailure = (tenantId: string, problem: IdentityProblem) => {
  if (problem.kind === "required") {
    return new TrackedIdentityRequired({
      tenantId,
      itemId: problem.itemId,
      tracking: problem.tracking,
    })
  }

  return problem.kind === "invalid"
    ? new TrackedIdentityInvalid({ tenantId, itemId: problem.itemId, reason: problem.reason })
    : new TrackedIdentityUnavailable({
        tenantId,
        itemId: problem.itemId,
        identity: problem.identity,
      })
}

const invalidIdentity = (itemId: string, reason: string): IdentityProblem => ({
  kind: "invalid",
  itemId,
  reason,
})

const lotMismatch = (
  itemId: string,
  units: bigint,
  identity: StockIdentity,
): IdentityProblem | undefined => {
  if (identity.serials !== undefined) {
    return invalidIdentity(itemId, "a lot item takes lots, not serials")
  }

  const given = identity.lots ?? []

  if (given.length === 0) return { kind: "required", itemId, tracking: "lot" }

  if (new Set(given.map((lot) => lot.code)).size !== given.length) {
    return invalidIdentity(itemId, "a lot appears once per line")
  }

  return given.reduce((sum, lot) => sum + BigInt(lot.quantity), 0n) === units
    ? undefined
    : invalidIdentity(itemId, "the lot quantities do not add up to the line quantity")
}

const serialMismatch = (
  itemId: string,
  units: bigint,
  identity: StockIdentity,
): IdentityProblem | undefined => {
  if (identity.lots !== undefined) {
    return invalidIdentity(itemId, "a serial item takes serials, not lots")
  }

  const serials = identity.serials ?? []

  if (serials.length === 0) return { kind: "required", itemId, tracking: "serial" }

  if (new Set(serials).size !== serials.length) {
    return invalidIdentity(itemId, "a serial appears once per line")
  }

  return BigInt(serials.length) === units
    ? undefined
    : invalidIdentity(itemId, "the number of serials is not the line quantity")
}

/**
 * Whether the identity given fits the item's tracking mode and the line's quantity: the right kind,
 * no repeats, and as many units as the quantity. It looks at nothing but the line.
 */
export const identityMismatch = (
  itemId: string,
  tracking: Tracking,
  quantity: bigint,
  identity: StockIdentity | undefined,
): IdentityProblem | undefined => {
  const units = quantity < 0n ? -quantity : quantity

  if (tracking === "none") {
    return identity === undefined ? undefined : invalidIdentity(itemId, "the item is not tracked")
  }

  if (identity === undefined) return { kind: "required", itemId, tracking }

  return tracking === "lot"
    ? lotMismatch(itemId, units, identity)
    : serialMismatch(itemId, units, identity)
}

/**
 * The tracking mode of each of these items, which stays as read until the transaction ends: a
 * change of the mode locks the item and so waits for this reader (ADR-0196).
 */
export const trackingOf = async (
  tx: DrizzleTransaction,
  tenantId: string,
  itemIds: ReadonlyArray<string>,
) => {
  const rows = await tx
    .select({ id: items.id, tracking: items.tracking })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), inArray(items.id, [...itemIds])))
    .orderBy(items.id)
    .for("key share")

  return new Map(rows.map((row) => [row.id, row.tracking]))
}

type Line = {
  readonly itemId: string
  readonly quantity: bigint
  readonly identity: StockIdentity | undefined
  /** The condition of the units; `available` when omitted (ADR-0197). */
  readonly condition?: StockCondition
}

const unavailableIdentity = (itemId: string, identity: string): IdentityProblem => ({
  kind: "unavailable",
  itemId,
  identity,
})

/**
 * Serials to issue are in stock in the warehouse, in the condition the line takes, and held by no
 * reservation (ADR-0140, ADR-0197); serials to receive are not in stock anywhere. The units are locked so two commands cannot both take one.
 */
const serialAvailability = async (
  tx: DrizzleTransaction,
  tenantId: string,
  warehouseId: string,
  line: Line,
): Promise<IdentityProblem | undefined> => {
  const serials = line.identity?.serials ?? []

  const found = await tx
    .select()
    .from(serialUnits)
    .where(
      and(
        eq(serialUnits.tenantId, tenantId),
        eq(serialUnits.itemId, line.itemId),
        inArray(serialUnits.serial, [...serials]),
      ),
    )
    .for("update")

  const byCode = new Map(found.map((unit) => [unit.serial, unit]))

  const misfit = serials.find((serial) => {
    const unit = byCode.get(serial)

    return line.quantity > 0n
      ? unit !== undefined && unit.status === "in_stock"
      : unit === undefined ||
          unit.status !== "in_stock" ||
          unit.warehouseId !== warehouseId ||
          unit.condition !== (line.condition ?? "available") ||
          unit.reservationId !== null
  })

  return misfit === undefined ? undefined : unavailableIdentity(line.itemId, misfit)
}

/** A stored balance, of an item or of a lot, as the pure rules read it. */
export const balanceOf = (row: {
  readonly onHand: string
  readonly reserved: string
  readonly inspection: string
  readonly blocked: string
}) => ({
  onHand: BigInt(row.onHand),
  reserved: BigInt(row.reserved),
  inspection: BigInt(row.inspection),
  blocked: BigInt(row.blocked),
})

/** The quantities of a balance, of an item or of a lot, that `balanceOf` reads. */
export const quantitiesOf = <T extends typeof stockBalances | typeof lotBalances>(table: T) => ({
  onHand: table.onHand,
  reserved: table.reserved,
  inspection: table.inspection,
  blocked: table.blocked,
})

/** What a signed quantity in a condition changes on a balance. */
export const balanceChange = (
  table: typeof stockBalances | typeof lotBalances,
  quantity: string,
  condition: StockCondition = "available",
) => ({
  onHand: sql`${table.onHand} + ${quantity}`,
  ...(condition === "available"
    ? undefined
    : { [condition]: sql`${table[condition]} + ${quantity}` }),
  updatedAt: new Date(),
})

/** A first balance of a quantity in a condition. */
export const firstBalance = (quantity: string, condition: StockCondition = "available") => ({
  onHand: quantity,
  ...(condition === "available" ? undefined : { [condition]: quantity }),
})

/** Each lot to issue holds enough here that may leave, read under the balance lock. */
const lotAvailability = async (
  tx: DrizzleTransaction,
  tenantId: string,
  warehouseId: string,
  line: Line,
): Promise<IdentityProblem | undefined> => {
  for (const lot of line.identity?.lots ?? []) {
    const held = (
      await tx
        .select(quantitiesOf(lotBalances))
        .from(lotBalances)
        .innerJoin(
          lots,
          and(eq(lots.tenantId, lotBalances.tenantId), eq(lots.id, lotBalances.lotId)),
        )
        .where(
          and(
            eq(lotBalances.tenantId, tenantId),
            eq(lotBalances.warehouseId, warehouseId),
            eq(lots.itemId, line.itemId),
            eq(lots.code, lot.code),
          ),
        )
        .for("update")
    )[0]

    const balance = held === undefined ? undefined : balanceOf(held)

    if (!hasAvailableStock(balance, BigInt(lot.quantity), line.condition)) {
      return unavailableIdentity(line.itemId, lot.code)
    }
  }

  return undefined
}

/** A lot that comes in has the facts it is recorded with (`INV-TRK-10`). */
export const factsProblem = async (
  tx: DrizzleTransaction,
  tenantId: string,
  { itemId, identity }: Pick<Line, "itemId" | "identity">,
): Promise<IdentityProblem | undefined> => {
  const reason = await lotFactsProblem(tx, tenantId, itemId, identity)

  return reason === undefined ? undefined : invalidIdentity(itemId, reason)
}

/**
 * Whether the stock is there to move by identity, under the balance locks the move holds: serials
 * to issue are in stock in the warehouse and not reserved, serials to receive are not in stock
 * anywhere, each lot to issue holds enough here that no reservation holds, and each lot to receive has
 * the facts it is recorded with.
 */
export const availabilityProblem = async (
  tx: DrizzleTransaction,
  tenantId: string,
  warehouseId: string,
  tracking: Tracking,
  line: Line,
): Promise<IdentityProblem | undefined> => {
  if (tracking === "serial") return serialAvailability(tx, tenantId, warehouseId, line)

  if (tracking === "none") return undefined

  return line.quantity < 0n
    ? lotAvailability(tx, tenantId, warehouseId, line)
    : factsProblem(tx, tenantId, line)
}

type Written = {
  readonly tenantId: string
  readonly warehouseId: string
  readonly source: { readonly type: string; readonly id: string }
  readonly movementId: string
  readonly line: Line
}

type LotOfItem = NonNullable<StockIdentity["lots"]>[number]

/**
 * The lot with this code, created on first sight with the facts named. The facts were checked before;
 * only a lot that another receipt created at this moment can still differ, and then nothing is written.
 */
const ensureLot = async (
  tx: DrizzleTransaction,
  tenantId: string,
  itemId: string,
  lot: LotOfItem,
) => {
  await tx
    .insert(lots)
    .values({ tenantId, itemId, code: lot.code, ...factsNamed(lot) })
    .onConflictDoNothing()

  const [recorded] = await tx
    .select({ id: lots.id, ...factsOfLot })
    .from(lots)
    .where(and(eq(lots.tenantId, tenantId), eq(lots.itemId, itemId), eq(lots.code, lot.code)))

  const raced = differingFact(recorded!, lot)

  if (raced !== undefined) throw new Error(raced)

  return recorded!.id
}

const addToLot = (
  tx: DrizzleTransaction,
  held: { readonly tenantId: string; readonly warehouseId: string; readonly lotId: string },
  quantity: string,
  condition?: StockCondition,
) =>
  tx
    .insert(lotBalances)
    .values({ ...held, ...firstBalance(quantity, condition) })
    .onConflictDoUpdate({
      target: [lotBalances.tenantId, lotBalances.warehouseId, lotBalances.lotId],
      set: balanceChange(lotBalances, quantity, condition),
    })

/** Receives or issues each lot of a line: balance and lot movement, creating a new lot on receipt. */
const writeLots = async (tx: DrizzleTransaction, written: Written) => {
  const { tenantId, warehouseId, movementId, line } = written
  const received = line.quantity > 0n

  for (const lot of line.identity?.lots ?? []) {
    const lotId = await ensureLot(tx, tenantId, line.itemId, lot)
    const signed = ((received ? 1n : -1n) * BigInt(lot.quantity)).toString()

    if (received) {
      await addToLot(tx, { tenantId, warehouseId, lotId }, signed, line.condition)
    } else {
      // The row exists and was checked for enough stock under the balance lock.
      await tx
        .update(lotBalances)
        .set(balanceChange(lotBalances, signed, line.condition))
        .where(
          and(
            eq(lotBalances.tenantId, tenantId),
            eq(lotBalances.warehouseId, warehouseId),
            eq(lotBalances.lotId, lotId),
          ),
        )
    }

    await tx.insert(lotMovements).values({ tenantId, movementId, lotId, quantity: signed })
  }
}

/** What an issued serial becomes: returned to the supplier, lost by a count, or issued. */
const issuedStatus = (sourceType: string) => {
  if (sourceType === "procurement.return") return "returned_to_supplier" as const

  return sourceType === "inventory.stock_count" ? ("missing" as const) : ("issued" as const)
}

/** Puts each serial in stock on receipt, or marks it issued (or returned to the supplier). */
const writeSerials = async (tx: DrizzleTransaction, written: Omit<Written, "movementId">) => {
  const { tenantId, warehouseId, source, line } = written
  const now = new Date()

  for (const serial of line.identity?.serials ?? []) {
    if (line.quantity > 0n) {
      const state = {
        status: "in_stock" as const,
        condition: line.condition ?? "available",
        warehouseId,
        receivedSourceType: source.type,
        receivedSourceId: source.id,
        issuedSourceType: null,
        issuedSourceId: null,
        issuedAt: null,
      }

      await tx
        .insert(serialUnits)
        .values({ tenantId, itemId: line.itemId, serial, ...state })
        .onConflictDoUpdate({
          target: [serialUnits.tenantId, serialUnits.itemId, serialUnits.serial],
          set: { ...state, updatedAt: now },
        })
    } else {
      await tx
        .update(serialUnits)
        .set({
          status: issuedStatus(source.type),
          condition: "available",
          warehouseId: null,
          issuedSourceType: source.type,
          issuedSourceId: source.id,
          issuedAt: now,
          reservationId: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(serialUnits.tenantId, tenantId),
            eq(serialUnits.itemId, line.itemId),
            eq(serialUnits.serial, serial),
          ),
        )
    }
  }
}

/**
 * Gives units that are on hand already their lots or serials (ADR-0196). Nothing moves, so there is
 * no movement to record; the source is the assignment.
 */
export const identifyOnHand = async (
  tx: DrizzleTransaction,
  units: Omit<Written, "movementId">,
) => {
  const { tenantId, warehouseId, line } = units

  for (const lot of line.identity?.lots ?? []) {
    const lotId = await ensureLot(tx, tenantId, line.itemId, lot)
    await addToLot(tx, { tenantId, warehouseId, lotId }, lot.quantity)
  }

  await writeSerials(tx, units)
}

/** The lots or serials a warehouse holds of an item. */
export type HeldIdentity = { readonly warehouseId: string; readonly identity: StockIdentity }

/** What every unit on hand is called now, one entry per warehouse; nothing for an untracked item. */
export const namedOnHand = async (
  tx: DrizzleTransaction,
  tenantId: string,
  itemId: string,
  tracking: Tracking,
): Promise<ReadonlyArray<HeldIdentity>> => {
  if (tracking === "none") return []

  if (tracking === "serial") {
    const units = await tx
      .select({ warehouseId: serialUnits.warehouseId, serial: serialUnits.serial })
      .from(serialUnits)
      .where(
        and(
          eq(serialUnits.tenantId, tenantId),
          eq(serialUnits.itemId, itemId),
          eq(serialUnits.status, "in_stock"),
        ),
      )
      .orderBy(asc(serialUnits.serial))

    return [...Map.groupBy(units, (unit) => unit.warehouseId!)].map(([warehouseId, held]) => ({
      warehouseId,
      identity: { serials: held.map(({ serial }) => serial) },
    }))
  }

  const held = await tx
    .select({
      warehouseId: lotBalances.warehouseId,
      code: lots.code,
      ...factsOfLot,
      quantity: lotBalances.onHand,
    })
    .from(lotBalances)
    .innerJoin(lots, and(eq(lots.tenantId, lotBalances.tenantId), eq(lots.id, lotBalances.lotId)))
    .where(and(eq(lots.tenantId, tenantId), eq(lots.itemId, itemId), gt(lotBalances.onHand, "0")))
    .orderBy(asc(lots.code))

  return [...Map.groupBy(held, (lot) => lot.warehouseId)].map(([warehouseId, found]) => ({
    warehouseId,
    identity: {
      lots: found.map(({ code, quantity, expiryDate, producedOn, retestOn, supplierLot }) => ({
        code,
        quantity,
        ...omitUndefined({
          expiry: expiryDate ?? undefined,
          producedOn: producedOn ?? undefined,
          retestOn: retestOn ?? undefined,
          supplierLot: supplierLot ?? undefined,
        }),
      })),
    },
  }))
}

/**
 * Takes the names off every unit on hand of an item. The lots and serials stay readable: a serial says
 * which document renamed it, and a lot holds nothing any more.
 */
export const forgetOnHand = async (
  tx: DrizzleTransaction,
  { tenantId, itemId, source }: Pick<Written, "tenantId" | "source"> & { readonly itemId: string },
) => {
  const now = new Date()

  await tx
    .update(serialUnits)
    .set({
      status: "renamed",
      warehouseId: null,
      issuedSourceType: source.type,
      issuedSourceId: source.id,
      issuedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(serialUnits.tenantId, tenantId),
        eq(serialUnits.itemId, itemId),
        eq(serialUnits.status, "in_stock"),
      ),
    )

  await tx
    .update(lotBalances)
    .set({ onHand: "0", updatedAt: now })
    .where(
      and(
        eq(lotBalances.tenantId, tenantId),
        gt(lotBalances.onHand, "0"),
        inArray(
          lotBalances.lotId,
          tx
            .select({ id: lots.id })
            .from(lots)
            .where(and(eq(lots.tenantId, tenantId), eq(lots.itemId, itemId))),
        ),
      ),
    )
}

/** Records what a written movement moved by identity: lot balances, or the state of each serial. */
export const writeIdentity = async (
  tx: DrizzleTransaction,
  args: Written & { readonly tracking: Tracking },
) => {
  if (args.tracking === "lot") await writeLots(tx, args)

  if (args.tracking === "serial") await writeSerials(tx, args)
}

/** A line's identity as one comparable text: its lots with quantities, or its serials, sorted. */
export const identityKey = (identity: StockIdentity | undefined) =>
  [
    ...(identity?.lots ?? []).map((lot) => `lot:${lot.code}:${lot.quantity}`),
    ...(identity?.serials ?? []).map((serial) => `serial:${serial}`),
  ]
    .toSorted()
    .join("|")

/** What an earlier load recorded per item, in the same form as `identityKey`. */
export const recordedIdentityKeys = async (
  tx: DrizzleTransaction,
  tenantId: string,
  source: { readonly type: string; readonly id: string },
  movementItems: ReadonlyMap<string, string>,
) => {
  const movementIds = [...movementItems.keys()]

  const lotRows = await tx
    .select({
      movementId: lotMovements.movementId,
      code: lots.code,
      quantity: lotMovements.quantity,
    })
    .from(lotMovements)
    .innerJoin(lots, and(eq(lots.tenantId, lotMovements.tenantId), eq(lots.id, lotMovements.lotId)))
    .where(and(eq(lotMovements.tenantId, tenantId), inArray(lotMovements.movementId, movementIds)))

  const serialRows = await tx
    .select({ itemId: serialUnits.itemId, serial: serialUnits.serial })
    .from(serialUnits)
    .where(
      and(
        eq(serialUnits.tenantId, tenantId),
        eq(serialUnits.receivedSourceType, source.type),
        eq(serialUnits.receivedSourceId, source.id),
      ),
    )

  const keys = new Map<string, string[]>()

  const add = (itemId: string, key: string) => keys.set(itemId, [...(keys.get(itemId) ?? []), key])

  for (const row of lotRows) {
    add(movementItems.get(row.movementId)!, `lot:${row.code}:${BigInt(row.quantity)}`)
  }

  for (const row of serialRows) add(row.itemId, `serial:${row.serial}`)

  return new Map([...keys].map(([itemId, found]) => [itemId, found.toSorted().join("|")]))
}

/**
 * Why the lots named may not leave on the business date, for the first of them: it expired before that
 * date (ADR-0140), or had to be tested again before it (ADR-0226). On either date itself it still may,
 * and a lot without a date has none to miss.
 */
export const outdatedLot = async (
  tx: DrizzleTransaction,
  tenantId: string,
  itemId: string,
  identity: StockIdentity | undefined,
  businessDate: string,
): Promise<LotExpired | LotRetestDue | undefined> => {
  const codes = (identity?.lots ?? []).map((lot) => lot.code)

  if (codes.length === 0) return undefined

  const [lot] = await tx
    .select({ code: lots.code, expiryDate: lots.expiryDate, retestOn: lots.retestOn })
    .from(lots)
    .where(
      and(
        eq(lots.tenantId, tenantId),
        eq(lots.itemId, itemId),
        inArray(lots.code, codes),
        or(lt(lots.expiryDate, businessDate), lt(lots.retestOn, businessDate)),
      ),
    )
    .orderBy(asc(lots.code))
    .limit(1)

  if (lot === undefined) return undefined

  const { code, expiryDate, retestOn } = lot
  const named = { tenantId, itemId, lot: code, businessDate }

  // A test does not help a lot that expired, so that is said first.
  return expiryDate !== null && expiryDate < businessDate
    ? new LotExpired({ ...named, expiryDate })
    : new LotRetestDue({ ...named, retestOn: retestOn! })
}

type Held = {
  readonly tenantId: string
  readonly warehouseId: string
  readonly itemId: string
  readonly reservationId: string
  readonly identity: StockIdentity
}

const lotIdOf = async (tx: DrizzleTransaction, tenantId: string, itemId: string, code: string) =>
  (
    await tx
      .select({ id: lots.id })
      .from(lots)
      .where(and(eq(lots.tenantId, tenantId), eq(lots.itemId, itemId), eq(lots.code, code)))
  )[0]!.id

/**
 * Holds the named lots and serials for a reservation (ADR-0140), after `availabilityProblem` found
 * them free under its locks: each lot's reserved quantity grows, and each serial names the
 * reservation. The database keeps a lot's reserved within its stock and a held serial in stock.
 */
export const holdIdentity = async (tx: DrizzleTransaction, held: Held) => {
  for (const lot of held.identity.lots ?? []) {
    const lotId = await lotIdOf(tx, held.tenantId, held.itemId, lot.code)

    await tx
      .update(lotBalances)
      .set({ reserved: sql`${lotBalances.reserved} + ${lot.quantity}`, updatedAt: new Date() })
      .where(
        and(
          eq(lotBalances.tenantId, held.tenantId),
          eq(lotBalances.warehouseId, held.warehouseId),
          eq(lotBalances.lotId, lotId),
        ),
      )
  }

  const serials = held.identity.serials ?? []

  if (serials.length > 0) {
    await tx
      .update(serialUnits)
      .set({ reservationId: held.reservationId, updatedAt: new Date() })
      .where(
        and(
          eq(serialUnits.tenantId, held.tenantId),
          eq(serialUnits.itemId, held.itemId),
          inArray(serialUnits.serial, [...serials]),
        ),
      )
  }
}

/**
 * The first lot or serial a reservation holds that may not leave now, because its condition changed
 * after it was promised (ADR-0197). Read under the balance lock.
 */
export const heldUnusable = async (
  tx: DrizzleTransaction,
  held: Omit<Held, "reservationId">,
): Promise<IdentityProblem | undefined> => {
  const { tenantId, warehouseId, itemId, identity } = held

  for (const lot of identity.lots ?? []) {
    const lotId = await lotIdOf(tx, tenantId, itemId, lot.code)

    const [balance] = await tx
      .select(quantitiesOf(lotBalances))
      .from(lotBalances)
      .where(
        and(
          eq(lotBalances.tenantId, tenantId),
          eq(lotBalances.warehouseId, warehouseId),
          eq(lotBalances.lotId, lotId),
        ),
      )
      .for("update")

    if (balance === undefined || heldIn(balanceOf(balance), "available") < BigInt(lot.quantity)) {
      return unavailableIdentity(itemId, lot.code)
    }
  }

  const serials = identity.serials ?? []

  if (serials.length === 0) return undefined

  const [unusable] = await tx
    .select({ serial: serialUnits.serial })
    .from(serialUnits)
    .where(
      and(
        eq(serialUnits.tenantId, tenantId),
        eq(serialUnits.itemId, itemId),
        inArray(serialUnits.serial, [...serials]),
        ne(serialUnits.condition, "available"),
      ),
    )
    .orderBy(asc(serialUnits.serial))
    .limit(1)
    .for("update")

  return unusable === undefined ? undefined : unavailableIdentity(itemId, unusable.serial)
}

/** Frees what a reservation held, when it is released or before its fulfilment moves it. */
export const freeIdentity = async (tx: DrizzleTransaction, held: Held) => {
  for (const lot of held.identity.lots ?? []) {
    const lotId = await lotIdOf(tx, held.tenantId, held.itemId, lot.code)

    await tx
      .update(lotBalances)
      .set({ reserved: sql`${lotBalances.reserved} - ${lot.quantity}`, updatedAt: new Date() })
      .where(
        and(
          eq(lotBalances.tenantId, held.tenantId),
          eq(lotBalances.warehouseId, held.warehouseId),
          eq(lotBalances.lotId, lotId),
        ),
      )
  }

  if ((held.identity.serials ?? []).length > 0) {
    await tx
      .update(serialUnits)
      .set({ reservationId: null, updatedAt: new Date() })
      .where(
        and(
          eq(serialUnits.tenantId, held.tenantId),
          eq(serialUnits.reservationId, held.reservationId),
        ),
      )
  }
}

/**
 * Moves a tracked line between warehouses inside one transaction (ADR-0137): each lot leaves the
 * source balance and joins the destination's, and each serial stays in stock with its warehouse
 * changed. The issue and the receipt are the movements already written for the line.
 */
export const moveIdentityBetween = async (
  tx: DrizzleTransaction,
  args: {
    readonly tenantId: string
    readonly sourceWarehouseId: string
    readonly destinationWarehouseId: string
    readonly itemId: string
    readonly identity: StockIdentity
    readonly condition: StockCondition
    readonly issueMovementId: string
    readonly receiptMovementId: string
  },
) => {
  const { tenantId, itemId } = args

  for (const lot of args.identity.lots ?? []) {
    const row = (
      await tx
        .select({ id: lots.id })
        .from(lots)
        .where(and(eq(lots.tenantId, tenantId), eq(lots.itemId, itemId), eq(lots.code, lot.code)))
    )[0]!

    const quantity = BigInt(lot.quantity).toString()

    await tx
      .update(lotBalances)
      .set(balanceChange(lotBalances, `-${quantity}`, args.condition))
      .where(
        and(
          eq(lotBalances.tenantId, tenantId),
          eq(lotBalances.warehouseId, args.sourceWarehouseId),
          eq(lotBalances.lotId, row.id),
        ),
      )

    await addToLot(
      tx,
      { tenantId, warehouseId: args.destinationWarehouseId, lotId: row.id },
      quantity,
      args.condition,
    )

    await tx.insert(lotMovements).values({
      tenantId,
      movementId: args.issueMovementId,
      lotId: row.id,
      quantity: `-${quantity}`,
    })

    await tx
      .insert(lotMovements)
      .values({ tenantId, movementId: args.receiptMovementId, lotId: row.id, quantity })
  }

  const serials = args.identity.serials ?? []

  if (serials.length > 0) {
    await tx
      .update(serialUnits)
      .set({ warehouseId: args.destinationWarehouseId, updatedAt: new Date() })
      .where(
        and(
          eq(serialUnits.tenantId, tenantId),
          eq(serialUnits.itemId, itemId),
          inArray(serialUnits.serial, [...serials]),
        ),
      )
  }
}

type AdjustedLine = {
  readonly tenantId: string
  readonly warehouseId: string
  readonly itemId: string
  readonly adjustment: bigint
  readonly identity: StockIdentity | undefined
}

/** Serials an adjustment adds back must be `missing`: a new unit enters by a receipt document. */
const restorableProblem = async (tx: DrizzleTransaction, line: AdjustedLine) => {
  const serials = line.identity?.serials ?? []

  const missing = await tx
    .select({ serial: serialUnits.serial })
    .from(serialUnits)
    .where(
      and(
        eq(serialUnits.tenantId, line.tenantId),
        eq(serialUnits.itemId, line.itemId),
        eq(serialUnits.status, "missing"),
        inArray(serialUnits.serial, [...serials]),
      ),
    )

  const found = new Set(missing.map((unit) => unit.serial))
  const unknown = serials.find((serial) => !found.has(serial))

  return unknown === undefined ? undefined : unavailableIdentity(line.itemId, unknown)
}

/**
 * Why an adjustment of an item cannot move by the identity given (ADR-0137): it fits the tracking
 * mode and quantity, a loss is in the warehouse, and a serial gain restores a missing unit.
 */
export const adjustmentProblem = async (
  tx: DrizzleTransaction,
  tracking: Tracking,
  line: AdjustedLine,
): Promise<IdentityProblem | undefined> => {
  const mismatch = identityMismatch(line.itemId, tracking, line.adjustment, line.identity)

  if (mismatch !== undefined || tracking === "none") return mismatch

  if (tracking === "serial" && line.adjustment > 0n) return restorableProblem(tx, line)

  return availabilityProblem(tx, line.tenantId, line.warehouseId, tracking, {
    itemId: line.itemId,
    quantity: line.adjustment,
    identity: line.identity,
  })
}

/** Writes what an adjustment moved: lot balances, or each serial to `missing` or back in stock. */
export const writeAdjustmentIdentity = async (
  tx: DrizzleTransaction,
  line: AdjustedLine & { readonly movementId: string },
) => {
  const { tenantId, warehouseId, itemId, adjustment, identity, movementId } = line

  if (identity?.lots !== undefined) {
    await writeLots(tx, {
      tenantId,
      warehouseId,
      source: { type: ADJUSTMENT_SOURCE_TYPE, id: movementId },
      movementId,
      line: { itemId, quantity: adjustment, identity },
    })
  }

  const serials = identity?.serials ?? []

  if (serials.length === 0) return

  const now = new Date()

  const state =
    adjustment < 0n
      ? {
          status: "missing" as const,
          warehouseId: null,
          issuedSourceType: ADJUSTMENT_SOURCE_TYPE,
          issuedSourceId: movementId,
          issuedAt: now,
        }
      : {
          status: "in_stock" as const,
          warehouseId,
          issuedSourceType: null,
          issuedSourceId: null,
          issuedAt: null,
        }

  await tx
    .update(serialUnits)
    .set({ ...state, updatedAt: now })
    .where(
      and(
        eq(serialUnits.tenantId, tenantId),
        eq(serialUnits.itemId, itemId),
        inArray(serialUnits.serial, [...serials]),
      ),
    )
}

const ADJUSTMENT_SOURCE_TYPE = "inventory.adjustment"

type CountedLine = {
  readonly tenantId: string
  readonly warehouseId: string
  readonly itemId: string
  readonly counted: bigint
  readonly identity: StockIdentity | undefined
  /** Counts only the units in this condition (ADR-0197); every unit on hand when omitted. */
  readonly condition?: StockCondition
}

/** What a count changes for a tracked item: what is short and what is over, each by identity. */
export type CountDifference = {
  readonly shortage?: { readonly quantity: bigint; readonly identity: StockIdentity }
  readonly surplus?: { readonly quantity: bigint; readonly identity: StockIdentity }
}

type Lot = NonNullable<StockIdentity["lots"]>[number]

const total = (lots: ReadonlyArray<Lot>) =>
  lots.reduce((sum, lot) => sum + BigInt(lot.quantity), 0n)

const lotDifference = async (
  tx: DrizzleTransaction,
  line: CountedLine,
): Promise<CountDifference> => {
  const held = await tx
    .select({ code: lots.code, ...quantitiesOf(lotBalances) })
    .from(lotBalances)
    .innerJoin(lots, and(eq(lots.tenantId, lotBalances.tenantId), eq(lots.id, lotBalances.lotId)))
    .where(
      and(
        eq(lotBalances.tenantId, line.tenantId),
        eq(lotBalances.warehouseId, line.warehouseId),
        eq(lots.itemId, line.itemId),
      ),
    )
    .for("update")

  const counted = new Map((line.identity?.lots ?? []).map((lot) => [lot.code, lot]))

  const onHand = new Map(
    held.map((row) => [
      row.code,
      line.condition === undefined ? BigInt(row.onHand) : heldIn(balanceOf(row), line.condition),
    ]),
  )

  const codes = [...new Set([...onHand.keys(), ...counted.keys()])]
  const deltas = codes.map((code) => lotDelta(code, onHand.get(code) ?? 0n, counted.get(code)))

  return {
    ...lotPart("shortage", deltas, -1n),
    ...lotPart("surplus", deltas, 1n),
  }
}

type LotDelta = { readonly code: string; readonly delta: bigint; readonly counted: Lot | undefined }

const lotDelta = (code: string, onHand: bigint, counted: Lot | undefined): LotDelta => ({
  code,
  delta: BigInt(counted?.quantity ?? "0") - onHand,
  counted,
})

/** The lots that moved in one direction, as one identity with their total. */
const lotPart = (
  name: "shortage" | "surplus",
  deltas: ReadonlyArray<LotDelta>,
  sign: 1n | -1n,
): CountDifference => {
  const moved = deltas
    .values()
    .filter((lot) => lot.delta * sign > 0n)
    .map((lot): Lot => {
      const quantity = (lot.delta * sign).toString()

      // A new lot carries its facts; a shortage takes from lots that already have theirs.
      return sign < 0n ? { code: lot.code, quantity } : { ...lot.counted, code: lot.code, quantity }
    })
    .toArray()

  return moved.length === 0 ? {} : { [name]: { quantity: total(moved), identity: { lots: moved } } }
}

/** A serial counted that the books do not hold must be `missing`; otherwise it is unavailable. */
const serialDifference = async (
  tx: DrizzleTransaction,
  line: CountedLine,
): Promise<CountDifference | IdentityProblem> => {
  const found = line.identity?.serials ?? []

  const units = await tx
    .select()
    .from(serialUnits)
    .where(and(eq(serialUnits.tenantId, line.tenantId), eq(serialUnits.itemId, line.itemId)))
    .for("update")

  const held = units
    .values()
    .filter(
      (unit) =>
        unit.status === "in_stock" &&
        unit.warehouseId === line.warehouseId &&
        (line.condition === undefined || unit.condition === line.condition),
    )
    .map((unit) => unit.serial)
    .toArray()

  const heldSet = new Set(held)
  const foundSet = new Set(found)
  const short = held.filter((serial) => !foundSet.has(serial))
  const over = found.filter((serial) => !heldSet.has(serial))
  const missing = new Set(units.filter((unit) => unit.status === "missing").map((u) => u.serial))
  const unknown = over.find((serial) => !missing.has(serial))

  if (unknown !== undefined) return unavailableIdentity(line.itemId, unknown)

  const part = (serials: ReadonlyArray<string>) => ({
    quantity: BigInt(serials.length),
    identity: { serials },
  })

  return {
    ...(short.length === 0 ? undefined : { shortage: part(short) }),
    ...(over.length === 0 ? undefined : { surplus: part(over) }),
  }
}

/**
 * The differences a count of a tracked item writes (ADR-0137). The counted lots or serials must add
 * up to the counted quantity; a tracked item omits identity only when it counted nothing.
 */
export const countDifference = async (
  tx: DrizzleTransaction,
  tracking: "lot" | "serial",
  line: CountedLine,
): Promise<CountDifference | IdentityProblem> => {
  const mismatch =
    line.counted === 0n && line.identity === undefined
      ? undefined
      : identityMismatch(line.itemId, tracking, line.counted, line.identity)

  if (mismatch !== undefined) return mismatch

  return tracking === "lot" ? lotDifference(tx, line) : serialDifference(tx, line)
}
