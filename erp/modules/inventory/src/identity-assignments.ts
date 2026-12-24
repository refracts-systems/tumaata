import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  identityAssignmentLines,
  identityAssignments,
  items,
  reservations,
  stockBalances,
  stockTransferLines,
  stockTransfers,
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
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import {
  InventoryReferenceNotFound,
  ItemTrackingLocked,
  type StockDayClosed,
  StockIdentityCountDiffers,
  StockIdentityWorkOpen,
  type TrackedIdentityInvalid,
  type TrackedIdentityRequired,
  type TrackedIdentityUnavailable,
} from "./errors.ts"
import { refuseClosedDay } from "./stock-days.ts"
import { factsNamed } from "./lot-facts.ts"
import { StockIdentity } from "./stock-identity.ts"
import {
  ASSIGNMENT_SOURCE_TYPE,
  factsProblem,
  forgetOnHand,
  type HeldIdentity,
  identifyOnHand,
  identityFailure,
  identityMismatch,
  type IdentityProblem,
  namedOnHand,
  quantitiesOf,
  type Tracking,
} from "./tracking.ts"
import { keepLotsHeld } from "./condition-changes.ts"

const ItemInput = { principal: Principal, tenantId: Uuid, itemId: Uuid }
const ItemTracking = Schema.Literals(["none", "lot", "serial"])

export const ListIdentityAssignmentsInput = Schema.Struct(ItemInput)

export const AssignIdentityInput = Schema.Struct({
  ...ItemInput,
  /** How the item is tracked from now on; `none` turns tracking off. */
  tracking: ItemTracking,
  reason: TrimmedText(500),
  /** Who counted the units; not always someone with an account. */
  countedBy: TrimmedText(200),
  /**
   * The lots or serials of every unit on hand, in every warehouse. A warehouse with more than one
   * line can hold takes several. Empty when the item moved before and nothing is on hand now, and
   * when tracking is turned off: the units then keep no name.
   */
  lines: Schema.Array(
    Schema.Struct({
      warehouseId: Uuid,
      identity: StockIdentity,
      /** What the same units are called now, for an item that is tracked already. */
      replaces: Schema.optionalKey(StockIdentity),
    }),
  ).check(Schema.isMaxLength(200)),
})

type AssignIdentity = Schema.Schema.Type<typeof AssignIdentityInput>

type AssignedLine = AssignIdentity["lines"][number]

/** The document that gave the stock on hand of an item its lots or serials, or took them away (ADR-0196). */
export const IdentityAssignment = Schema.Struct({
  id: Uuid,
  number: Schema.Int,
  itemId: Uuid,
  fromTracking: ItemTracking,
  tracking: ItemTracking,
  reason: Schema.String,
  countedBy: Schema.String,
  postedBy: Schema.String,
  /** From this moment the units are known by the new names. */
  assignedAt: InstantString,
  lines: Schema.Array(
    Schema.Struct({
      warehouseId: Uuid,
      quantity: PositiveQuantity,
      /** Null when tracking was turned off. */
      identity: Schema.NullOr(StockIdentity),
      /** What the units were called before, or null when they had no name. */
      replaces: Schema.NullOr(StockIdentity),
    }),
  ),
})

export type IdentityAssignment = Schema.Schema.Type<typeof IdentityAssignment>

type Failure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface IdentityAssignmentService {
  /** The assignments of an item, the newest first. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListIdentityAssignmentsInput>,
  ) => Effect.Effect<ReadonlyArray<IdentityAssignment>, Failure>
  /**
   * Starts, changes, or ends the tracking of an item that has stock or moved before: names every unit
   * on hand and changes the mode, in one transaction. It writes no movement and no journal. Ending it
   * needs the clear capability, because the traces end there.
   */
  readonly assign: (
    input: Schema.Codec.Encoded<typeof AssignIdentityInput>,
  ) => Effect.Effect<
    IdentityAssignment,
    | InventoryReferenceNotFound
    | ItemTrackingLocked
    | StockDayClosed
    | StockIdentityCountDiffers
    | StockIdentityWorkOpen
    | TrackedIdentityInvalid
    | TrackedIdentityRequired
    | TrackedIdentityUnavailable
    | Failure
  >
}

export const IdentityAssignmentService = Context.Service<IdentityAssignmentService>(
  "tumaata/IdentityAssignmentService",
)

const unitsOf = ({ identity }: { readonly identity: StockIdentity }) =>
  (identity.lots ?? []).reduce(
    (sum, lot) => sum + BigInt(lot.quantity),
    BigInt(identity.serials?.length ?? 0),
  )

const repeated = (itemId: string, reason: string): IdentityProblem => ({
  kind: "invalid",
  itemId,
  reason,
})

/** Whether the lines name lots or serials as asked, each serial once and each lot with one expiry. */
const namingProblem = ({
  itemId,
  tracking,
  lines,
}: AssignIdentity): IdentityProblem | undefined => {
  if (tracking === "none") {
    return lines.length === 0
      ? undefined
      : repeated(itemId, "turning tracking off names no lots or serials")
  }

  for (const line of lines) {
    const problem = identityMismatch(itemId, tracking, unitsOf(line), line.identity)

    if (problem !== undefined) return problem
  }

  const serials = lines.flatMap(({ identity }) => identity.serials ?? [])

  if (new Set(serials).size !== serials.length) {
    return repeated(itemId, "a serial appears once per assignment")
  }

  const lots = Map.groupBy(
    lines.flatMap(({ identity }) => identity.lots ?? []),
    ({ code }) => code,
  )

  const differs = lots
    .entries()
    .find(([, named]) => new Set(named.map((lot) => JSON.stringify(factsNamed(lot)))).size > 1)

  return differs === undefined
    ? undefined
    : repeated(itemId, `lot ${differs[0]} is given two expiry dates or other facts`)
}

/** How many units each name stands for; a serial stands for one. */
const namesOf = (warehouseId: string, { lots = [], serials = [] }: StockIdentity) => [
  ...lots.map((lot) => [`${warehouseId}:lot:${lot.code}`, BigInt(lot.quantity)] as const),
  ...serials.map((serial) => [`${warehouseId}:serial:${serial}`, 1n] as const),
]

const total = (named: ReadonlyArray<readonly [string, bigint]>) =>
  Map.groupBy(named, ([name]) => name)
    .entries()
    .map(([name, units]) => `${name}=${units.reduce((sum, [, count]) => sum + count, 0n)}`)
    .toArray()
    .toSorted()
    .join("\n")

/** Whether each line says which units on hand it renames, and together they are all of them. */
const replacingProblem = (
  { itemId, lines }: AssignIdentity,
  from: Tracking,
  held: ReadonlyArray<HeldIdentity>,
): IdentityProblem | undefined => {
  if (from === "none") {
    return lines.some(({ replaces }) => replaces !== undefined)
      ? repeated(itemId, "the units on hand have no lots or serials to replace")
      : undefined
  }

  for (const line of lines) {
    const problem = identityMismatch(itemId, from, unitsOf(line), line.replaces)

    if (problem !== undefined) return problem
  }

  const replaced = lines.flatMap((line) => namesOf(line.warehouseId, line.replaces ?? {}))
  const onHand = held.flatMap((line) => namesOf(line.warehouseId, line.identity))

  return total(replaced) === total(onHand)
    ? undefined
    : repeated(itemId, "the lots or serials replaced are not the ones on hand")
}

/** The first warehouse whose named units are not the units it holds. */
const firstDifference = (
  lines: ReadonlyArray<AssignedLine>,
  balances: ReadonlyArray<{ readonly warehouseId: string; readonly onHand: string }>,
) => {
  const held = new Map(balances.map(({ warehouseId, onHand }) => [warehouseId, BigInt(onHand)]))
  const named = new Map<string, bigint>()

  for (const line of lines) {
    named.set(line.warehouseId, (named.get(line.warehouseId) ?? 0n) + unitsOf(line))
  }

  const warehouseId = [...new Set([...held.keys(), ...named.keys()])]
    .toSorted()
    .find((id) => (held.get(id) ?? 0n) !== (named.get(id) ?? 0n))

  return warehouseId === undefined
    ? undefined
    : {
        warehouseId,
        onHand: String(held.get(warehouseId) ?? 0n),
        named: String(named.get(warehouseId) ?? 0n),
      }
}

type ItemKey = { readonly tenantId: string; readonly itemId: string }

const balancesOf = (tx: DrizzleTransaction, { tenantId, itemId }: ItemKey) =>
  tx
    .select({ warehouseId: stockBalances.warehouseId, ...quantitiesOf(stockBalances) })
    .from(stockBalances)
    .where(
      and(
        eq(stockBalances.tenantId, tenantId),
        eq(stockBalances.itemId, itemId),
        gt(stockBalances.onHand, "0"),
      ),
    )

/**
 * Locks the item and its stock and reads what decides the assignment. The balances come first, as
 * in every movement. A movement into a warehouse without a balance yet holds the item instead, so
 * the balances are read again once the item is locked.
 */
const lockItem = async (tx: DrizzleTransaction, key: ItemKey) => {
  await tx
    .select({ warehouseId: stockBalances.warehouseId })
    .from(stockBalances)
    .where(and(eq(stockBalances.tenantId, key.tenantId), eq(stockBalances.itemId, key.itemId)))
    .orderBy(asc(stockBalances.warehouseId))
    .for("update")

  const [item] = await tx
    .select({ tracking: items.tracking })
    .from(items)
    .where(and(eq(items.tenantId, key.tenantId), eq(items.id, key.itemId)))
    .for("update")

  if (item === undefined) return undefined

  const held = await tx
    .select({ id: reservations.id })
    .from(reservations)
    .where(
      and(
        eq(reservations.tenantId, key.tenantId),
        eq(reservations.itemId, key.itemId),
        eq(reservations.status, "active"),
      ),
    )
    .orderBy(asc(reservations.id))
    .limit(100)

  const moving = await tx
    .select({ id: stockTransfers.id })
    .from(stockTransferLines)
    .innerJoin(
      stockTransfers,
      and(
        eq(stockTransfers.tenantId, stockTransferLines.tenantId),
        eq(stockTransfers.id, stockTransferLines.transferId),
      ),
    )
    .where(
      and(
        eq(stockTransferLines.tenantId, key.tenantId),
        eq(stockTransferLines.itemId, key.itemId),
        eq(stockTransfers.status, "confirmed"),
      ),
    )
    .orderBy(asc(stockTransfers.id))
    .limit(100)

  return {
    tracking: item.tracking,
    balances: await balancesOf(tx, key),
    reservationIds: held.map(({ id }) => id),
    transferIds: moving.map(({ id }) => id),
  }
}

type WrittenLine = {
  readonly warehouseId: string
  readonly identity?: StockIdentity | undefined
  readonly replaces?: StockIdentity | undefined
}

const write = async (
  tx: DrizzleTransaction,
  input: AssignIdentity,
  from: Tracking,
  held: ReadonlyArray<HeldIdentity>,
) => {
  const { tenantId, itemId, tracking } = input

  // Turning tracking off keeps what each unit was called; there is nothing new to name.
  const lines: ReadonlyArray<WrittenLine> =
    tracking === "none"
      ? held.map(({ warehouseId, identity }) => ({ warehouseId, replaces: identity }))
      : input.lines

  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`inventory.identity_assignment:${tenantId}`}, 0))`,
  )

  const [last] = await tx
    .select({ number: identityAssignments.number })
    .from(identityAssignments)
    .where(eq(identityAssignments.tenantId, tenantId))
    .orderBy(desc(identityAssignments.number))
    .limit(1)

  const [assignment] = await tx
    .insert(identityAssignments)
    .values({
      tenantId,
      itemId,
      number: (last?.number ?? 0) + 1,
      fromTracking: from,
      tracking,
      reason: input.reason,
      countedBy: input.countedBy,
      postedBy: input.principal.userAccountId,
      // The locks are held now; the transaction may have waited for them since it began.
      createdAt: sql`clock_timestamp()`,
    })
    .returning({ id: identityAssignments.id })

  const source = { type: ASSIGNMENT_SOURCE_TYPE, id: assignment!.id }

  await forgetOnHand(tx, { tenantId, itemId, source })

  for (const [position, line] of lines.entries()) {
    const quantity = unitsOf({ identity: line.identity ?? line.replaces ?? {} })

    await tx.insert(identityAssignmentLines).values({
      tenantId,
      assignmentId: assignment!.id,
      position,
      warehouseId: line.warehouseId,
      quantity: String(quantity),
      ...omitUndefined({ identity: line.identity, replaces: line.replaces }),
    })

    await identifyOnHand(tx, {
      tenantId,
      warehouseId: line.warehouseId,
      source,
      line: { itemId, quantity, identity: line.identity },
    })

    // The new name can be one that is on hold.
    await keepLotsHeld(tx, {
      tenantId,
      warehouseId: line.warehouseId,
      itemId,
      identity: line.identity,
      changedBy: input.principal.userAccountId,
    })
  }

  // The database lets the mode of a used item change only after its assignment.
  await tx
    .update(items)
    .set({ tracking, updatedAt: new Date() })
    .where(and(eq(items.tenantId, tenantId), eq(items.id, itemId)))
}

const readAssignments = async (tx: DrizzleTransaction, { tenantId, itemId }: ItemKey) => {
  const documents = await tx
    .select()
    .from(identityAssignments)
    .where(and(eq(identityAssignments.tenantId, tenantId), eq(identityAssignments.itemId, itemId)))
    .orderBy(desc(identityAssignments.number))

  const lines =
    documents.length === 0
      ? []
      : await tx
          .select()
          .from(identityAssignmentLines)
          .where(
            and(
              eq(identityAssignmentLines.tenantId, tenantId),
              inArray(
                identityAssignmentLines.assignmentId,
                documents.map(({ id }) => id),
              ),
            ),
          )
          .orderBy(asc(identityAssignmentLines.position))

  return documents.map((document) => ({
    id: document.id,
    number: document.number,
    itemId: document.itemId,
    fromTracking: document.fromTracking,
    tracking: document.tracking,
    reason: document.reason,
    countedBy: document.countedBy,
    postedBy: document.postedBy,
    assignedAt: document.createdAt.toISOString(),
    lines: lines
      .filter((line) => line.assignmentId === document.id)
      .map(({ warehouseId, quantity, identity, replaces }) => ({
        warehouseId,
        quantity,
        identity,
        replaces,
      })),
  }))
}

const decodeAssignments = Schema.decodeUnknownEffect(Schema.Array(IdentityAssignment))

export const makeIdentityAssignmentService = Effect.gen(function* () {
  const database = yield* Database
  const authorized = scopedCommand(yield* AuthorizationService)

  const assignmentsOf = (key: ItemKey) =>
    database
      .transaction((tx) => readAssignments(tx, key), "inventory.identity_assignment.list")
      .pipe(Effect.flatMap(decodeAssignments))

  const list = Effect.fn("IdentityAssignmentService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListIdentityAssignmentsInput>,
  ) {
    return yield* assignmentsOf(
      yield* authorized(ListIdentityAssignmentsInput, InventoryCapabilities.stockRead)(input),
    )
  })

  const assign = Effect.fn("IdentityAssignmentService.assign")(function* (
    input: Schema.Codec.Encoded<typeof AssignIdentityInput>,
  ) {
    // Items are shared by the legal entities of a tenant, so the grant is for the tenant.
    const decoded = yield* authorized(
      AssignIdentityInput,
      input.tracking === "none"
        ? InventoryCapabilities.identityClear
        : InventoryCapabilities.identityAssign,
    )(input)

    const { tenantId, itemId, tracking, lines } = decoded
    const problem = namingProblem(decoded)

    if (problem !== undefined) return yield* Effect.fail(identityFailure(tenantId, problem))

    return yield* database
      .withTransaction(
        Effect.gen(function* () {
          const state = yield* database.transaction(
            (tx) => lockItem(tx, decoded),
            "inventory.identity_assignment.lock",
          )

          if (state === undefined) {
            return yield* Effect.fail(
              new InventoryReferenceNotFound({ tenantId, warehouseId: itemId, itemId }),
            )
          }

          if (state.tracking === tracking) {
            return yield* Effect.fail(new ItemTrackingLocked({ tenantId, itemId }))
          }

          const { reservationIds, transferIds } = state

          const unusableWarehouseIds = state.balances
            .filter(({ inspection, blocked }) => inspection !== "0" || blocked !== "0")
            .map(({ warehouseId }) => warehouseId)

          if (reservationIds.length + transferIds.length + unusableWarehouseIds.length > 0) {
            return yield* Effect.fail(
              new StockIdentityWorkOpen({
                tenantId,
                itemId,
                reservationIds,
                transferIds,
                unusableWarehouseIds,
              }),
            )
          }

          const difference =
            tracking === "none" ? undefined : firstDifference(lines, state.balances)

          if (difference !== undefined) {
            return yield* Effect.fail(
              new StockIdentityCountDiffers({ tenantId, itemId, ...difference }),
            )
          }

          const outcome = yield* database.transaction(async (tx) => {
            const held = await namedOnHand(tx, tenantId, itemId, state.tracking)

            const mismatch =
              tracking === "none"
                ? undefined
                : (replacingProblem(decoded, state.tracking, held) ??
                  (await factsProblem(tx, tenantId, {
                    itemId,
                    identity: { lots: lines.flatMap(({ identity }) => identity.lots ?? []) },
                  })))

            if (mismatch === undefined) await write(tx, decoded, state.tracking, held)

            return mismatch
          }, "inventory.identity_assignment.write")

          if (outcome !== undefined) {
            return yield* Effect.fail(identityFailure(tenantId, outcome))
          }

          return (yield* assignmentsOf(decoded))[0]!
        }),
        "inventory.identity_assignment.atomic",
      )
      .pipe(refuseClosedDay(tenantId))
  })

  return { list, assign } satisfies IdentityAssignmentService
})

export const IdentityAssignmentsLive = Layer.effect(
  IdentityAssignmentService,
  makeIdentityAssignmentService,
)
