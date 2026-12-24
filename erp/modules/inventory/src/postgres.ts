import {
  and,
  type AnyColumn,
  asc,
  eq,
  exists,
  gte,
  ilike,
  inArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Data from "effect/Data"

import {
  items,
  movements,
  reservations,
  stockBalances,
  stockTransferLines,
  stockTransfers,
  warehouses,
  identityAssignments,
} from "../../../../db/schema/inventory.ts"
import {
  Database,
  DatabaseFailure,
  type DrizzleDatabase,
  type DrizzleTransaction,
  isDatabaseConstraint,
  omitUndefined,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  reachingCommand,
  reachingWarehouses,
} from "../../../../framework/modules/authorization/mod.ts"
import { MessagingService } from "../../../../framework/modules/messaging/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import {
  AdjustStockInput,
  CompleteStockTransferInput,
  ConfirmStockTransferInput,
  CreateItemInput,
  CreateStockTransferInput,
  CreateWarehouseInput,
  FulfillReservationInput,
  InventoryService,
  ListItemsInput,
  ListStockBalancesInput,
  ListStockMovementsInput,
  ListStockReservationsInput,
  ListStockTransfersInput,
  ListWarehousesInput,
  ReceiveStockInput,
  ReleaseReservationInput,
  ReserveStockInput,
  StockCorrection,
  StockReservation,
  StockTransfer,
  StockTransferLine,
  StockTransferStatus,
} from "./contract.ts"
import {
  InventoryReferenceNotFound,
  InventoryUnitOfMeasureMismatch,
  InventoryWarehouseLegalEntityMismatch,
  ItemAlreadyExists,
  StockCorrectionIdempotencyConflict,
  StockReservationIdempotencyConflict,
  StockReservationInvalidState,
  StockReservationLegalEntityMismatch,
  StockReservationNotFound,
  StockTransferDifferentLegalEntity,
  StockTransferDuplicateItem,
  StockTransferInvalidState,
  StockTransferItemNotFound,
  StockTransferNotFound,
  StockTransferSameWarehouse,
  StockTransferWarehouseNotFound,
  LotExpired,
  StockUnavailable,
  TrackedIdentityRequired,
  WarehouseAlreadyExists,
  WarehouseBranchNotFound,
  WarehouseLegalEntityNotFound,
} from "./errors.ts"
import type { StockIdentity } from "./stock-identity.ts"
import {
  adjustmentProblem,
  availabilityProblem,
  balanceOf,
  type ExpiredLot,
  expiredLot,
  balanceChange,
  firstBalance,
  freeIdentity,
  heldUnusable,
  holdIdentity,
  identityFailure,
  identityKey,
  identityMismatch,
  type IdentityProblem,
  moveIdentityBetween,
  quantitiesOf,
  trackingOf,
  writeAdjustmentIdentity,
  writeIdentity,
} from "./tracking.ts"
import { refuseClosedDay } from "./stock-days.ts"
import { InventoryStockCorrectedEvent, StockCorrectedEventPayload } from "./events.ts"
import { keepLotsHeld } from "./condition-changes.ts"
import { InspectionClaims, type ReadClaims, takesClaimed } from "./inspection-claims.ts"
import {
  correctionKeepsReservations,
  decideReservationClose,
  hasAvailableStock,
  type StockCondition,
  ReservationCloseDecision,
  transferWithinLegalEntity,
  unitOfMeasureMatches,
  warehouseInLegalEntity,
} from "./stock-rules.ts"

const referenceFailure = (tenantId: string, warehouseId: string, itemId: string) =>
  new InventoryReferenceNotFound({ tenantId, warehouseId, itemId })

const warehouseSelection = {
  id: warehouses.id,
  tenantId: warehouses.tenantId,
  legalEntityId: warehouses.legalEntityId,
  primaryBranchId: warehouses.primaryBranchId,
  name: warehouses.name,
}

const itemSelection = {
  id: items.id,
  tenantId: items.tenantId,
  sku: items.sku,
  name: items.name,
  unitOfMeasure: items.unitOfMeasure,
}

const balanceSelection = {
  tenantId: stockBalances.tenantId,
  warehouseId: stockBalances.warehouseId,
  itemId: stockBalances.itemId,
  onHand: stockBalances.onHand,
  reserved: stockBalances.reserved,
  inspection: stockBalances.inspection,
  blocked: stockBalances.blocked,
  unitOfMeasure: items.unitOfMeasure,
}

/** Whether the next change of the item's tracking after a movement was the one that started it. */
const beforeTracking = sql<boolean>`coalesce((
  select assignment.from_tracking = 'none' from ${identityAssignments} assignment
  where assignment.tenant_id = movements.tenant_id and assignment.item_id = movements.item_id
    and assignment.created_at > movements.created_at
  order by assignment.number limit 1), false)`

const movementSelection = {
  id: movements.id,
  tenantId: movements.tenantId,
  warehouseId: movements.warehouseId,
  itemId: movements.itemId,
  quantity: movements.quantity,
  kind: movements.kind,
  referenceId: movements.referenceId,
  unitOfMeasure: movements.unitOfMeasure,
  reason: movements.reason,
  idempotencyKey: movements.idempotencyKey,
}

const correctionSelection = {
  id: movements.id,
  tenantId: movements.tenantId,
  kind: movements.kind,
  warehouseId: movements.warehouseId,
  itemId: movements.itemId,
  adjustment: movements.quantity,
  unitOfMeasure: movements.unitOfMeasure,
  reason: movements.reason,
  idempotencyKey: movements.idempotencyKey,
  identity: movements.identity,
}

/** A retry repeats the correction when everything it states, lots and serials included, agrees. */
const sameCorrection = (
  recorded: {
    readonly warehouseId: string
    readonly itemId: string
    readonly adjustment: string
    readonly unitOfMeasure: string | null
    readonly reason: string | null
    readonly identity: unknown
  },
  request: {
    readonly warehouseId: string
    readonly itemId: string
    readonly adjustment: string
    readonly unitOfMeasure: string
    readonly reason: string
    readonly identity: StockIdentity | undefined
  },
) =>
  recorded.warehouseId === request.warehouseId &&
  recorded.itemId === request.itemId &&
  recorded.adjustment === request.adjustment &&
  recorded.unitOfMeasure === request.unitOfMeasure &&
  recorded.reason === request.reason &&
  // SAFETY: the column is written only from a validated StockIdentity.
  identityKey((recorded.identity ?? undefined) as StockIdentity | undefined) ===
    identityKey(request.identity)

const toStockCorrection = (row: {
  readonly id: string
  readonly tenantId: string
  readonly kind: "receipt" | "issue" | "reservation" | "release"
  readonly warehouseId: string
  readonly itemId: string
  readonly adjustment: string
  readonly unitOfMeasure: string | null
  readonly reason: string | null
  readonly idempotencyKey: string | null
}): StockCorrection => ({
  id: row.id,
  tenantId: row.tenantId,
  warehouseId: row.warehouseId,
  itemId: row.itemId,
  adjustment: row.adjustment,
  unitOfMeasure: row.unitOfMeasure!,
  reason: row.reason!,
  idempotencyKey: row.idempotencyKey!,
})

const reservationSelection = {
  id: reservations.id,
  tenantId: reservations.tenantId,
  warehouseId: reservations.warehouseId,
  itemId: reservations.itemId,
  quantity: reservations.quantity,
  idempotencyKey: reservations.idempotencyKey,
  status: reservations.status,
  identity: reservations.identity,
}

type ReservationRow = Schema.Schema.Type<typeof StockReservation>

const toReservation = (row: {
  readonly id: string
  readonly tenantId: string
  readonly warehouseId: string
  readonly itemId: string
  readonly quantity: string
  readonly idempotencyKey: string | null
  readonly status: ReservationRow["status"]
  readonly identity: unknown
}): ReservationRow => ({
  ...row,
  // SAFETY: the column is written only from a validated StockIdentity.
  identity: (row.identity ?? null) as StockIdentity | null,
})

const lotExpired = (tenantId: string, itemId: string, expired: ExpiredLot, businessDate: string) =>
  new LotExpired({
    tenantId,
    itemId,
    lot: expired.code,
    expiryDate: expired.expiryDate,
    businessDate,
  })

const transferSelection = {
  id: stockTransfers.id,
  tenantId: stockTransfers.tenantId,
  legalEntityId: stockTransfers.legalEntityId,
  sourceWarehouseId: stockTransfers.sourceWarehouseId,
  destinationWarehouseId: stockTransfers.destinationWarehouseId,
  status: stockTransfers.status,
  confirmedAt: stockTransfers.confirmedAt,
  completedAt: stockTransfers.completedAt,
}

const transferLineSelection = {
  itemId: stockTransferLines.itemId,
  quantity: stockTransferLines.quantity,
  identity: stockTransferLines.identity,
  condition: stockTransferLines.condition,
}

/**
 * A stored line as the contract returns it: the identity key is present only for a tracked line, and
 * the condition only for units that are not available.
 */
const toTransferLine = (row: {
  readonly itemId: string
  readonly quantity: string
  readonly identity: unknown
  readonly condition: StockCondition
}): StockTransferLine => ({
  itemId: row.itemId,
  quantity: row.quantity,
  ...omitUndefined({
    // SAFETY: the column is written only from a validated StockIdentity.
    identity: (row.identity ?? undefined) as StockIdentity | undefined,
    condition: row.condition === "available" ? undefined : row.condition,
  }),
})

const toStockTransfer = (
  row: {
    readonly id: string
    readonly tenantId: string
    readonly legalEntityId: string
    readonly sourceWarehouseId: string
    readonly destinationWarehouseId: string
    readonly status: StockTransferStatus
    readonly confirmedAt: Date | null
    readonly completedAt: Date | null
  },
  lines: readonly StockTransferLine[],
): StockTransfer => ({
  id: row.id,
  tenantId: row.tenantId,
  legalEntityId: row.legalEntityId,
  sourceWarehouseId: row.sourceWarehouseId,
  destinationWarehouseId: row.destinationWarehouseId,
  status: row.status,
  confirmedAt: row.confirmedAt?.toISOString() ?? null,
  completedAt: row.completedAt?.toISOString() ?? null,
  lines,
})

/** Receives a tracked line in the destination at confirm, with the identity the issue took out. */
const receiveTrackedLine = async (
  tx: DrizzleTransaction,
  args: {
    readonly tenantId: string
    readonly transferId: string
    readonly sourceWarehouseId: string
    readonly destinationWarehouseId: string
    readonly itemId: string
    readonly quantity: string
    readonly identity: StockIdentity
    readonly condition: StockCondition
    readonly issueMovementId: string
    readonly timestamp: Date
  },
) => {
  await tx
    .insert(stockBalances)
    .values({
      tenantId: args.tenantId,
      warehouseId: args.destinationWarehouseId,
      itemId: args.itemId,
      ...firstBalance(args.quantity, args.condition),
    })
    .onConflictDoUpdate({
      target: [stockBalances.tenantId, stockBalances.warehouseId, stockBalances.itemId],
      set: {
        ...balanceChange(stockBalances, args.quantity, args.condition),
        updatedAt: args.timestamp,
      },
    })

  const receipt = (
    await tx
      .insert(movements)
      .values({
        tenantId: args.tenantId,
        warehouseId: args.destinationWarehouseId,
        itemId: args.itemId,
        quantity: args.quantity,
        kind: "receipt" as const,
        condition: args.condition,
        referenceId: args.transferId,
      })
      .returning({ id: movements.id })
  )[0]!

  await moveIdentityBetween(tx, { ...args, receiptMovementId: receipt.id })
}

const trackingOfItem = async (tx: DrizzleTransaction, tenantId: string, itemId: string) =>
  (await trackingOf(tx, tenantId, [itemId])).get(itemId) ?? "none"

type RequiredIdentity = Extract<IdentityProblem, { readonly kind: "required" }>

const identityRequired = (tenantId: string, problem: RequiredIdentity) =>
  new TrackedIdentityRequired({ tenantId, itemId: problem.itemId, tracking: problem.tracking })

/** A command that states only a quantity cannot move a tracked item (ADR-0137). */
const quantityOnlyProblem = async (
  tx: DrizzleTransaction,
  tenantId: string,
  itemId: string,
): Promise<RequiredIdentity | undefined> => {
  const tracking = await trackingOfItem(tx, tenantId, itemId)

  return tracking === "none" ? undefined : { kind: "required", itemId, tracking }
}

type TransferRow = { readonly id: string; readonly tenantId: string } & Record<
  "sourceWarehouseId" | "destinationWarehouseId",
  string
>

type StoredLine = Parameters<typeof toTransferLine>[0]

/** Whether the source balance can cover a line. */
const hasLine = (
  balance: Parameters<typeof balanceOf>[0] | undefined,
  line: Pick<StoredLine, "quantity" | "condition">,
) =>
  hasAvailableStock(
    balance === undefined ? undefined : balanceOf(balance),
    BigInt(line.quantity),
    line.condition,
  )

/** The first line whose identity does not fit its item's tracking mode and quantity. */
const firstIdentityMismatch = async (
  tx: DrizzleTransaction,
  tenantId: string,
  lines: ReadonlyArray<StockTransferLine>,
) => {
  const tracking = await trackingOf(
    tx,
    tenantId,
    lines.map((line) => line.itemId),
  )

  return lines
    .values()
    .map((line) =>
      identityMismatch(
        line.itemId,
        tracking.get(line.itemId) ?? "none",
        BigInt(line.quantity),
        line.identity,
      ),
    )
    .find((problem) => problem !== undefined)
}

/** The first tracked line whose lots or serials are not at the source, read under its locks. */
const firstTrackedProblem = async (
  tx: DrizzleTransaction,
  row: TransferRow,
  lines: readonly StoredLine[],
) => {
  for (const line of lines) {
    const identity = toTransferLine(line).identity

    if (identity === undefined) continue

    const problem = await availabilityProblem(
      tx,
      row.tenantId,
      row.sourceWarehouseId,
      identity.serials === undefined ? "lot" : "serial",
      {
        itemId: line.itemId,
        quantity: -BigInt(line.quantity),
        identity,
        condition: line.condition,
      },
    )

    if (problem !== undefined) return problem
  }

  return undefined
}

/** The first line with units under inspection, which wait where they are (INV-COND-4). */
const firstClaimed = async (
  tx: DrizzleTransaction,
  readClaims: ReadClaims,
  row: TransferRow,
  lines: readonly StoredLine[],
) => {
  for (const line of lines) {
    const leaving = {
      ...toTransferLine(line),
      tenantId: row.tenantId,
      warehouseId: row.sourceWarehouseId,
      condition: line.condition,
      quantity: -BigInt(line.quantity),
    }

    if (await takesClaimed(tx, readClaims, leaving)) return line
  }

  return undefined
}

/** Receives every tracked line in the destination, after the source issues were written. */
const receiveTrackedLines = async (
  tx: DrizzleTransaction,
  row: TransferRow,
  lines: readonly StoredLine[],
  issueByItem: ReadonlyMap<string, string>,
  timestamp: Date,
) => {
  for (const line of lines) {
    const identity = toTransferLine(line).identity

    if (identity === undefined) continue

    await receiveTrackedLine(tx, {
      tenantId: row.tenantId,
      transferId: row.id,
      destinationWarehouseId: row.destinationWarehouseId,
      sourceWarehouseId: row.sourceWarehouseId,
      itemId: line.itemId,
      quantity: line.quantity,
      identity,
      condition: line.condition,
      issueMovementId: issueByItem.get(line.itemId)!,
      timestamp,
    })
  }
}

const mapTransferCreateError = (
  error: DatabaseFailure,
  input: Schema.Schema.Type<typeof CreateStockTransferInput>,
) =>
  isDatabaseConstraint(error, "stock_transfers_distinct_warehouses_check", "23514")
    ? new StockTransferSameWarehouse({
        tenantId: input.tenantId,
        warehouseId: input.sourceWarehouseId,
      })
    : error

const escapeLikePattern = (value: string) =>
  value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")

export type CompleteTransferOutcome = Data.TaggedEnum<{
  NotFound: {}
  Existing: {
    readonly transfer: {
      readonly id: string
      readonly tenantId: string
      readonly legalEntityId: string
      readonly sourceWarehouseId: string
      readonly destinationWarehouseId: string
      readonly status: "draft" | "confirmed" | "completed"
      readonly confirmedAt: string | null
      readonly completedAt: string | null
      readonly lines: readonly StockTransferLine[]
    }
  }
  InvalidState: { readonly status: "draft" | "confirmed" | "completed" }
  Completed: { readonly transfer: ReturnType<typeof toStockTransfer> }
}>

export const CompleteTransferOutcome = Data.taggedEnum<CompleteTransferOutcome>()

export type ConfirmTransferOutcome = Data.TaggedEnum<{
  NotFound: {}
  Existing: {
    readonly transfer: {
      readonly id: string
      readonly tenantId: string
      readonly legalEntityId: string
      readonly sourceWarehouseId: string
      readonly destinationWarehouseId: string
      readonly status: "draft" | "confirmed" | "completed"
      readonly confirmedAt: string | null
      readonly completedAt: string | null
      readonly lines: readonly StockTransferLine[]
    }
  }
  IdentityProblem: { readonly problem: IdentityProblem }
  Unavailable: { readonly warehouseId: string; readonly itemId: string; readonly requested: string }
  Confirmed: { readonly transfer: ReturnType<typeof toStockTransfer> }
}>

export const ConfirmTransferOutcome = Data.taggedEnum<ConfirmTransferOutcome>()

export type CreateTransferOutcome = Data.TaggedEnum<{
  WarehouseNotFound: { readonly warehouseId: string }
  DifferentLegalEntity: {
    readonly sourceWarehouseId: string
    readonly destinationWarehouseId: string
  }
  ItemNotFound: { readonly itemId: string }
  IdentityProblem: { readonly problem: IdentityProblem }
  Created: { readonly transfer: ReturnType<typeof toStockTransfer> }
}>

export const CreateTransferOutcome = Data.taggedEnum<CreateTransferOutcome>()

export type FulfillReservationOutcome = Data.TaggedEnum<{
  NotFound: {}
  IdentityProblem: { readonly problem: IdentityProblem }
  Expired: { readonly itemId: string; readonly expired: ExpiredLot }
  Existing: {
    readonly reservation: ReservationRow
  }
  InvalidState: { readonly status: "active" | "released" | "fulfilled" }
  Unavailable: { readonly warehouseId: string; readonly itemId: string; readonly requested: string }
  Fulfilled: {
    readonly reservation: ReservationRow
  }
}>

export const FulfillReservationOutcome = Data.taggedEnum<FulfillReservationOutcome>()

/**
 * Why a reservation cannot be fulfilled by identity (ADR-0140): an untracked item takes none; a
 * reservation that named lots or serials moves exactly those; one that did not needs them now, free
 * in the warehouse. Lots moved need the business date and must not have expired before it.
 */
type FulfilmentArgs = {
  readonly tenantId: string
  readonly warehouseId: string
  readonly itemId: string
  readonly tracking: "none" | "lot" | "serial"
  readonly units: bigint
  readonly held: StockIdentity | undefined
  readonly given: StockIdentity | undefined
  readonly businessDate: string | undefined
}

/** Why the identity given at fulfilment cannot be used, before anything is read. */
const givenIdentityConflict = ({ tracking, held, given }: FulfilmentArgs) => {
  if (tracking === "none") return given === undefined ? undefined : "the item is not tracked"

  return held !== undefined && given !== undefined && identityKey(held) !== identityKey(given)
    ? "the reservation already holds its lots or serials"
    : undefined
}

/** A reservation that held no identity takes the given one, which must be free in the warehouse. */
const unheldIdentityProblem = async (tx: DrizzleTransaction, args: FulfilmentArgs) => {
  // What it holds was free when it was promised; its condition can have changed since.
  if (args.held !== undefined) return heldUnusable(tx, { ...args, identity: args.held })

  return (
    identityMismatch(args.itemId, args.tracking, args.units, args.given) ??
    (await availabilityProblem(tx, args.tenantId, args.warehouseId, args.tracking, {
      itemId: args.itemId,
      quantity: -args.units,
      identity: args.given,
    }))
  )
}

const fulfilmentProblem = async (
  tx: DrizzleTransaction,
  args: FulfilmentArgs,
): Promise<FulfillReservationOutcome | undefined> => {
  const { tenantId, itemId } = args

  const invalid = (reason: string) =>
    FulfillReservationOutcome.IdentityProblem({ problem: { kind: "invalid", itemId, reason } })

  const conflict = givenIdentityConflict(args)

  if (conflict !== undefined) return invalid(conflict)

  if (args.tracking === "none") return undefined
  const problem = await unheldIdentityProblem(tx, args)

  if (problem !== undefined) return FulfillReservationOutcome.IdentityProblem({ problem })

  if (args.tracking !== "lot") return undefined

  if (args.businessDate === undefined) return invalid("moving a lot needs the business date")
  const lot = args.held ?? args.given
  const expired = await expiredLot(tx, tenantId, itemId, lot, args.businessDate)

  return expired === undefined ? undefined : FulfillReservationOutcome.Expired({ itemId, expired })
}

/** Writes a fulfilment's issue, freeing what the reservation held and moving the identity. */
const issueReserved = async (
  tx: DrizzleTransaction,
  args: {
    readonly tenantId: string
    readonly warehouseId: string
    readonly itemId: string
    readonly reservationId: string
    readonly tracking: "none" | "lot" | "serial"
    readonly units: bigint
    readonly held: StockIdentity | undefined
    readonly identity: StockIdentity | undefined
  },
) => {
  const { tenantId, warehouseId, itemId, reservationId, tracking, units, held, identity } = args

  if (held !== undefined) {
    await freeIdentity(tx, { tenantId, warehouseId, itemId, reservationId, identity: held })
  }

  const issue = (moved: StockIdentity | null) =>
    tx
      .insert(movements)
      .values({
        tenantId,
        warehouseId,
        itemId,
        quantity: String(-units),
        kind: "issue",
        referenceId: reservationId,
        identity: moved,
      })
      .returning({ id: movements.id })

  if (tracking === "none") {
    await issue(null)

    return
  }

  // The identity was checked before, so the guard may let tracked stock move.
  await tx.execute(sql`select set_config('tumaata.tracked_identity', 'on', true)`)
  const [movement] = await issue(identity ?? null)

  await writeIdentity(tx, {
    tenantId,
    warehouseId,
    source: { type: "inventory.reservation", id: reservationId },
    movementId: movement!.id,
    line: { itemId, quantity: -units, identity },
    tracking,
  })
}

export type ReleaseReservationOutcome = Data.TaggedEnum<{
  NotFound: {}
  Existing: {
    readonly reservation: ReservationRow
  }
  InvalidState: { readonly status: "active" | "released" | "fulfilled" }
  Unavailable: { readonly warehouseId: string; readonly itemId: string; readonly requested: string }
  Released: {
    readonly reservation: ReservationRow
  }
}>

export const ReleaseReservationOutcome = Data.taggedEnum<ReleaseReservationOutcome>()

export type ReserveStockOutcome = Data.TaggedEnum<{
  LegalEntityMismatch: {}
  IdempotencyConflict: {}
  IdentityProblem: { readonly problem: IdentityProblem }
  Expired: { readonly expired: ExpiredLot }
  Existing: {
    readonly reservation: ReservationRow
  }
  Unavailable: {}
  Created: {
    readonly reservation: ReservationRow
  }
}>

export const ReserveStockOutcome = Data.taggedEnum<ReserveStockOutcome>()

/** Why the lots or serials a reservation names cannot be held: misfit, not free, or expired. */
const reservedIdentityProblem = async (
  tx: DrizzleTransaction,
  decoded: Schema.Schema.Type<typeof ReserveStockInput>,
): Promise<ReserveStockOutcome | undefined> => {
  const { tenantId, warehouseId, itemId, identity } = decoded

  if (identity === undefined) return undefined
  const tracking = await trackingOfItem(tx, tenantId, itemId)
  const units = BigInt(decoded.quantity)

  const problem =
    identityMismatch(itemId, tracking, units, identity) ??
    (await availabilityProblem(tx, tenantId, warehouseId, tracking, {
      itemId,
      quantity: -units,
      identity,
    }))

  if (problem !== undefined) return ReserveStockOutcome.IdentityProblem({ problem })
  // SAFETY: the input schema requires a business date whenever lots are named.
  const expired = await expiredLot(tx, tenantId, itemId, identity, decoded.businessDate!)

  return expired === undefined ? undefined : ReserveStockOutcome.Expired({ expired })
}

export type AdjustStockOutcome = Data.TaggedEnum<{
  IdempotencyConflict: {}
  Existing: { readonly correction: ReturnType<typeof toStockCorrection> }
  NotFound: {}
  UomMismatch: { readonly expected: string; readonly actual: string }
  Unavailable: {}
  IdentityProblem: { readonly problem: IdentityProblem }
  Created: { readonly correction: ReturnType<typeof toStockCorrection>; readonly occurredAt: Date }
}>

export const AdjustStockOutcome = Data.taggedEnum<AdjustStockOutcome>()

export type ReceiveStockOutcome = Data.TaggedEnum<{
  NotFound: {}
  IdentityProblem: { readonly problem: RequiredIdentity }
  LegalEntityMismatch: {}
  Created: {
    readonly balance: {
      unitOfMeasure: string
      tenantId: string
      warehouseId: string
      itemId: string
      onHand: string
      reserved: string
      inspection: string
      blocked: string
    }
  }
}>

export const ReceiveStockOutcome = Data.taggedEnum<ReceiveStockOutcome>()

export const makeInventoryPostgresService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const messaging = yield* MessagingService
  const readClaims = yield* InspectionClaims
  const clock = yield* Clock.Clock
  const now = () => new Date(clock.currentTimeMillisUnsafe())

  const reaching = reachingWarehouses(authorization)
  const reachingEntity = reachingCommand(authorization)

  type Warehouse<T> = { readonly id: T; readonly legalEntityId: T }

  type Reach = {
    readonly wholeTenant: boolean
    readonly within: (warehouse: Warehouse<AnyColumn>) => SQL | undefined
    readonly require: (
      warehouse: Warehouse<string> | undefined,
    ) => Effect.Effect<void, AuthorizationDenied>
  }

  const place = { id: warehouses.id, legalEntityId: warehouses.legalEntityId }

  /**
   * Stock belongs to a warehouse, whose legal entity never changes, so a command may check both before
   * it locks anything. A record that does not exist is refused to a limited caller, and one that
   * touches two warehouses needs the capability in both (ADR-0199).
   */
  const requirePlaces = (
    reach: Reach,
    places: (db: DrizzleDatabase) => Promise<ReadonlyArray<Warehouse<string>>>,
  ) =>
    reach.wholeTenant
      ? Effect.void
      : database
          .query(places, "inventory.warehouse.lookup")
          .pipe(
            Effect.flatMap((found) =>
              found.length === 0
                ? reach.require(undefined)
                : Effect.forEach(found, reach.require, { discard: true }),
            ),
          )

  const requireWarehouse = (reach: Reach, tenantId: string, warehouseId: string) =>
    requirePlaces(reach, (db) =>
      db
        .select(place)
        .from(warehouses)
        .where(and(eq(warehouses.tenantId, tenantId), eq(warehouses.id, warehouseId))),
    )

  const requireReservation = (
    reach: Reach,
    { tenantId, reservationId }: { readonly tenantId: string; readonly reservationId: string },
  ) =>
    requirePlaces(reach, (db) =>
      db
        .select(place)
        .from(reservations)
        .innerJoin(
          warehouses,
          and(
            eq(warehouses.tenantId, reservations.tenantId),
            eq(warehouses.id, reservations.warehouseId),
          ),
        )
        .where(and(eq(reservations.tenantId, tenantId), eq(reservations.id, reservationId))),
    )

  const ofTransfer = and(
    eq(warehouses.tenantId, stockTransfers.tenantId),
    or(
      eq(warehouses.id, stockTransfers.sourceWarehouseId),
      eq(warehouses.id, stockTransfers.destinationWarehouseId),
    ),
  )

  const requireTransfer = (
    reach: Reach,
    { tenantId, transferId }: { readonly tenantId: string; readonly transferId: string },
  ) =>
    requirePlaces(reach, (db) =>
      db
        .select(place)
        .from(stockTransfers)
        .innerJoin(warehouses, ofTransfer)
        .where(and(eq(stockTransfers.tenantId, tenantId), eq(stockTransfers.id, transferId))),
    )

  /** A transfer is shown to whoever may see one of its two warehouses. */
  const transferWithin = (db: DrizzleDatabase, reach: Reach) =>
    reach.wholeTenant
      ? undefined
      : exists(
          db
            .select({ id: warehouses.id })
            .from(warehouses)
            .where(and(ofTransfer, reach.within(warehouses))),
        )

  const warehouseWithin = (
    db: DrizzleDatabase,
    reach: Reach,
    row: { readonly tenantId: AnyColumn; readonly warehouseId: AnyColumn },
  ) =>
    reach.wholeTenant
      ? undefined
      : exists(
          db
            .select({ id: warehouses.id })
            .from(warehouses)
            .where(
              and(
                eq(warehouses.tenantId, row.tenantId),
                eq(warehouses.id, row.warehouseId),
                reach.within(warehouses),
              ),
            ),
        )

  const store = {
    listWarehouses: (input) =>
      Effect.gen(function* () {
        const { decoded, within, requireSome } = yield* reaching(
          ListWarehousesInput,
          InventoryCapabilities.warehouseRead,
        )(input)

        if (decoded.legalEntityId !== undefined) yield* requireSome(decoded.legalEntityId)

        return yield* database.query(
          (db) =>
            db
              .select(warehouseSelection)
              .from(warehouses)
              .where(
                and(
                  eq(warehouses.tenantId, decoded.tenantId),
                  within(warehouses),
                  decoded.legalEntityId === undefined
                    ? undefined
                    : eq(warehouses.legalEntityId, decoded.legalEntityId),
                ),
              )
              .orderBy(asc(warehouses.id))
              .limit(decoded.limit ?? 200),
          "inventory.warehouse.list",
        )
      }),
    listItems: (input) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(ListItemsInput)(input)
        yield* authorization.authorize({
          principal: decoded.principal,
          tenantId: decoded.tenantId,
          capability: InventoryCapabilities.itemRead,
        })
        const search = decoded.search === undefined ? undefined : escapeLikePattern(decoded.search)

        return yield* database.query(
          (db) =>
            db
              .select(itemSelection)
              .from(items)
              .where(
                and(
                  eq(items.tenantId, decoded.tenantId),
                  search === undefined
                    ? undefined
                    : or(ilike(items.sku, `%${search}%`), ilike(items.name, `%${search}%`)),
                ),
              )
              .orderBy(asc(items.id))
              .limit(decoded.limit ?? 200),
          "inventory.item.list",
        )
      }),
    listStockBalances: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reaching(
          ListStockBalancesInput,
          InventoryCapabilities.stockRead,
        )(input)

        if (decoded.warehouseId !== undefined) {
          yield* requireWarehouse(reach, decoded.tenantId, decoded.warehouseId)
        }

        return yield* database.query(
          (db) =>
            db
              .select(balanceSelection)
              .from(stockBalances)
              .innerJoin(
                items,
                and(eq(items.tenantId, stockBalances.tenantId), eq(items.id, stockBalances.itemId)),
              )
              .where(
                and(
                  eq(stockBalances.tenantId, decoded.tenantId),
                  warehouseWithin(db, reach, stockBalances),
                  decoded.warehouseId === undefined
                    ? undefined
                    : eq(stockBalances.warehouseId, decoded.warehouseId),
                  decoded.itemId === undefined
                    ? undefined
                    : eq(stockBalances.itemId, decoded.itemId),
                ),
              )
              .orderBy(asc(stockBalances.warehouseId), asc(stockBalances.itemId))
              .limit(decoded.limit ?? 200),
          "inventory.stock.balance.list",
        )
      }),
    listStockReservations: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reaching(
          ListStockReservationsInput,
          InventoryCapabilities.stockRead,
        )(input)

        if (decoded.warehouseId !== undefined) {
          yield* requireWarehouse(reach, decoded.tenantId, decoded.warehouseId)
        }

        return yield* database
          .query(
            (db) =>
              db
                .select(reservationSelection)
                .from(reservations)
                .where(
                  and(
                    eq(reservations.tenantId, decoded.tenantId),
                    warehouseWithin(db, reach, reservations),
                    decoded.warehouseId === undefined
                      ? undefined
                      : eq(reservations.warehouseId, decoded.warehouseId),
                    decoded.itemId === undefined
                      ? undefined
                      : eq(reservations.itemId, decoded.itemId),
                    decoded.status === undefined
                      ? undefined
                      : eq(reservations.status, decoded.status),
                  ),
                )
                .orderBy(asc(reservations.id))
                .limit(decoded.limit ?? 200),
            "inventory.stock.reservation.list",
          )
          .pipe(Effect.map((rows) => rows.map(toReservation)))
      }),
    listStockTransfers: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reaching(
          ListStockTransfersInput,
          InventoryCapabilities.stockRead,
        )(input)

        if (decoded.warehouseId !== undefined) {
          yield* requireWarehouse(reach, decoded.tenantId, decoded.warehouseId)
        }

        return yield* database.transaction(async (tx) => {
          const transfers = await tx
            .select(transferSelection)
            .from(stockTransfers)
            .where(
              and(
                eq(stockTransfers.tenantId, decoded.tenantId),
                transferWithin(tx, reach),
                decoded.warehouseId === undefined
                  ? undefined
                  : or(
                      eq(stockTransfers.sourceWarehouseId, decoded.warehouseId),
                      eq(stockTransfers.destinationWarehouseId, decoded.warehouseId),
                    ),
                decoded.status === undefined
                  ? undefined
                  : eq(stockTransfers.status, decoded.status),
              ),
            )
            .orderBy(asc(stockTransfers.id))
            .limit(decoded.limit ?? 200)

          if (transfers.length === 0) return []

          const lines = await tx
            .select({
              transferId: stockTransferLines.transferId,
              itemId: stockTransferLines.itemId,
              quantity: stockTransferLines.quantity,
              condition: stockTransferLines.condition,
            })
            .from(stockTransferLines)
            .where(
              and(
                eq(stockTransferLines.tenantId, decoded.tenantId),
                inArray(
                  stockTransferLines.transferId,
                  transfers.map((transfer) => transfer.id),
                ),
              ),
            )
            .orderBy(asc(stockTransferLines.transferId), asc(stockTransferLines.itemId))

          const linesByTransfer = new Map<string, StockTransferLine[]>()

          for (const line of lines) {
            const transferLines = linesByTransfer.get(line.transferId) ?? []
            transferLines.push(toTransferLine({ ...line, identity: null }))
            linesByTransfer.set(line.transferId, transferLines)
          }

          return transfers.map((transfer) =>
            toStockTransfer(transfer, linesByTransfer.get(transfer.id) ?? []),
          )
        }, "inventory.stock.transfer.list")
      }),
    listStockMovements: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reaching(
          ListStockMovementsInput,
          InventoryCapabilities.stockRead,
        )(input)

        if (decoded.warehouseId !== undefined) {
          yield* requireWarehouse(reach, decoded.tenantId, decoded.warehouseId)
        }

        return yield* database.query(
          (db) =>
            db
              .select({ ...movementSelection, beforeTracking })
              .from(movements)
              .where(
                and(
                  eq(movements.tenantId, decoded.tenantId),
                  warehouseWithin(db, reach, movements),
                  decoded.warehouseId === undefined
                    ? undefined
                    : eq(movements.warehouseId, decoded.warehouseId),
                  decoded.itemId === undefined ? undefined : eq(movements.itemId, decoded.itemId),
                  decoded.kind === undefined ? undefined : eq(movements.kind, decoded.kind),
                ),
              )
              .orderBy(asc(movements.createdAt), asc(movements.id))
              .limit(decoded.limit ?? 200),
          "inventory.stock.movement.list",
        )
      }),
    createWarehouse: (input) =>
      Effect.gen(function* () {
        const { decoded, require } = yield* reachingEntity(
          CreateWarehouseInput,
          InventoryCapabilities.warehouseCreate,
        )(input)

        yield* require(decoded.legalEntityId)

        const name = decoded.name.trim()
        const primaryBranchId = decoded.primaryBranchId ?? null

        const rows = yield* database
          .query(
            (db) =>
              db
                .insert(warehouses)
                .values({
                  tenantId: decoded.tenantId,
                  legalEntityId: decoded.legalEntityId,
                  primaryBranchId,
                  name,
                })
                .returning({
                  id: warehouses.id,
                  tenantId: warehouses.tenantId,
                  legalEntityId: warehouses.legalEntityId,
                  primaryBranchId: warehouses.primaryBranchId,
                  name: warehouses.name,
                }),
            "inventory.warehouse.create",
          )
          .pipe(
            Effect.mapError((error) => {
              if (isDatabaseConstraint(error, "warehouses_tenant_name_key")) {
                return new WarehouseAlreadyExists({ tenantId: decoded.tenantId, name })
              }

              if (isDatabaseConstraint(error, "warehouses_tenant_legal_entity_fkey", "23503")) {
                return new WarehouseLegalEntityNotFound({
                  tenantId: decoded.tenantId,
                  legalEntityId: decoded.legalEntityId,
                })
              }

              if (
                primaryBranchId !== null &&
                isDatabaseConstraint(error, "warehouses_tenant_legal_entity_branch_fkey", "23503")
              ) {
                return new WarehouseBranchNotFound({
                  tenantId: decoded.tenantId,
                  legalEntityId: decoded.legalEntityId,
                  branchId: primaryBranchId,
                })
              }

              return error
            }),
          )

        return rows[0]!
      }),
    createItem: (input) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(CreateItemInput)(input)
        yield* authorization.authorize({
          principal: decoded.principal,
          tenantId: decoded.tenantId,
          capability: InventoryCapabilities.itemCreate,
        })
        const sku = decoded.sku.trim().toUpperCase()
        const unitOfMeasure = decoded.unitOfMeasure.trim().toUpperCase()

        const rows = yield* database
          .query(
            (db) =>
              db
                .insert(items)
                .values({
                  tenantId: decoded.tenantId,
                  sku,
                  name: decoded.name.trim(),
                  unitOfMeasure,
                })
                .returning({
                  id: items.id,
                  tenantId: items.tenantId,
                  sku: items.sku,
                  name: items.name,
                  unitOfMeasure: items.unitOfMeasure,
                }),
            "inventory.item.create",
          )
          .pipe(
            Effect.mapError((error) =>
              isDatabaseConstraint(error, "items_tenant_sku_key")
                ? new ItemAlreadyExists({ tenantId: decoded.tenantId, sku })
                : error,
            ),
          )

        return rows[0]!
      }),
    receiveStock: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reaching(
          ReceiveStockInput,
          InventoryCapabilities.stockReceive,
        )(input)

        yield* requireWarehouse(reach, decoded.tenantId, decoded.warehouseId)

        const balance = yield* database
          .transaction(async (tx) => {
            const [warehouse] = await tx
              .select({ legalEntityId: warehouses.legalEntityId })
              .from(warehouses)
              .where(
                and(
                  eq(warehouses.tenantId, decoded.tenantId),
                  eq(warehouses.id, decoded.warehouseId),
                ),
              )
              .for("update")

            const [item] = await tx
              .select({ unitOfMeasure: items.unitOfMeasure })
              .from(items)
              .where(and(eq(items.tenantId, decoded.tenantId), eq(items.id, decoded.itemId)))

            if (warehouse === undefined || item === undefined) return ReceiveStockOutcome.NotFound()

            if (!warehouseInLegalEntity(warehouse.legalEntityId, decoded.legalEntityId)) {
              return ReceiveStockOutcome.LegalEntityMismatch()
            }

            const problem = await quantityOnlyProblem(tx, decoded.tenantId, decoded.itemId)

            if (problem !== undefined) return ReceiveStockOutcome.IdentityProblem({ problem })

            const rows = await tx
              .insert(stockBalances)
              .values({
                tenantId: decoded.tenantId,
                warehouseId: decoded.warehouseId,
                itemId: decoded.itemId,
                onHand: decoded.quantity,
              })
              .onConflictDoUpdate({
                target: [stockBalances.tenantId, stockBalances.warehouseId, stockBalances.itemId],
                set: {
                  onHand: sql`${stockBalances.onHand} + ${decoded.quantity}`,
                  updatedAt: now(),
                },
              })
              .returning({
                tenantId: stockBalances.tenantId,
                warehouseId: stockBalances.warehouseId,
                itemId: stockBalances.itemId,
                ...quantitiesOf(stockBalances),
              })

            await tx.insert(movements).values({
              tenantId: decoded.tenantId,
              warehouseId: decoded.warehouseId,
              itemId: decoded.itemId,
              quantity: decoded.quantity,
              kind: "receipt",
              referenceId: decoded.referenceId ?? null,
            })

            return ReceiveStockOutcome.Created({
              balance: { ...rows[0]!, unitOfMeasure: item.unitOfMeasure },
            })
          }, "inventory.stock.receive")
          .pipe(
            Effect.mapError((error) =>
              isDatabaseConstraint(error, "stock_balances_warehouse_fkey", "23503") ||
              isDatabaseConstraint(error, "stock_balances_item_fkey", "23503")
                ? referenceFailure(decoded.tenantId, decoded.warehouseId, decoded.itemId)
                : error,
            ),
          )

        if (ReceiveStockOutcome.$is("IdentityProblem")(balance)) {
          return yield* Effect.fail(identityRequired(decoded.tenantId, balance.problem))
        }

        if (ReceiveStockOutcome.$is("NotFound")(balance)) {
          return yield* Effect.fail(
            referenceFailure(decoded.tenantId, decoded.warehouseId, decoded.itemId),
          )
        }

        if (ReceiveStockOutcome.$is("LegalEntityMismatch")(balance)) {
          return yield* Effect.fail(
            new InventoryWarehouseLegalEntityMismatch({
              tenantId: decoded.tenantId,
              warehouseId: decoded.warehouseId,
              legalEntityId: decoded.legalEntityId!,
            }),
          )
        }

        return balance.balance
      }),
    adjustStock: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reaching(
          AdjustStockInput,
          InventoryCapabilities.stockAdjust,
        )(input)

        yield* requireWarehouse(reach, decoded.tenantId, decoded.warehouseId)

        const unitOfMeasure = decoded.unitOfMeasure.trim().toUpperCase()
        const reason = decoded.reason.trim()
        const commandId = decoded.commandId.trim()
        const correlationId = decoded.correlationId.trim()
        const causationId = decoded.causationId?.trim() ?? null
        const idempotencyKey = decoded.idempotencyKey.trim()

        const request = {
          warehouseId: decoded.warehouseId,
          itemId: decoded.itemId,
          adjustment: decoded.adjustment,
          unitOfMeasure,
          reason,
          identity: decoded.identity,
        }

        const result = yield* database
          .withTransaction(
            Effect.gen(function* () {
              const mutation = yield* database.transaction(async (tx) => {
                const [existing] = await tx
                  .select(correctionSelection)
                  .from(movements)
                  .where(
                    and(
                      eq(movements.tenantId, decoded.tenantId),
                      eq(movements.idempotencyKey, idempotencyKey),
                    ),
                  )
                  .for("update")

                if (existing !== undefined) {
                  if (!sameCorrection(existing, request)) {
                    return AdjustStockOutcome.IdempotencyConflict()
                  }

                  return AdjustStockOutcome.Existing({ correction: toStockCorrection(existing) })
                }

                const [item] = await tx
                  .select({ unitOfMeasure: items.unitOfMeasure })
                  .from(items)
                  .where(and(eq(items.tenantId, decoded.tenantId), eq(items.id, decoded.itemId)))
                  .for("update")

                const [warehouse] = await tx
                  .select({ id: warehouses.id })
                  .from(warehouses)
                  .where(
                    and(
                      eq(warehouses.tenantId, decoded.tenantId),
                      eq(warehouses.id, decoded.warehouseId),
                    ),
                  )

                if (item === undefined || warehouse === undefined) {
                  return AdjustStockOutcome.NotFound()
                }

                if (!unitOfMeasureMatches(item.unitOfMeasure, unitOfMeasure)) {
                  return AdjustStockOutcome.UomMismatch({
                    expected: item.unitOfMeasure,
                    actual: unitOfMeasure,
                  })
                }

                const adjustment = BigInt(decoded.adjustment)
                const occurredAt = now()

                const [balance] = await tx
                  .select(quantitiesOf(stockBalances))
                  .from(stockBalances)
                  .where(
                    and(
                      eq(stockBalances.tenantId, decoded.tenantId),
                      eq(stockBalances.warehouseId, decoded.warehouseId),
                      eq(stockBalances.itemId, decoded.itemId),
                    ),
                  )
                  .for("update")

                if (balance !== undefined) {
                  const [existingAfterLock] = await tx
                    .select(correctionSelection)
                    .from(movements)
                    .where(
                      and(
                        eq(movements.tenantId, decoded.tenantId),
                        eq(movements.idempotencyKey, idempotencyKey),
                      ),
                    )
                    .for("update")

                  if (existingAfterLock !== undefined) {
                    if (!sameCorrection(existingAfterLock, request)) {
                      return AdjustStockOutcome.IdempotencyConflict()
                    }

                    return AdjustStockOutcome.Existing({
                      correction: toStockCorrection(existingAfterLock),
                    })
                  }
                }

                const adjusted = {
                  tenantId: decoded.tenantId,
                  warehouseId: decoded.warehouseId,
                  itemId: decoded.itemId,
                  adjustment,
                  identity: decoded.identity,
                }

                const tracking = await trackingOfItem(tx, decoded.tenantId, decoded.itemId)
                const problem = await adjustmentProblem(tx, tracking, adjusted)

                if (problem !== undefined) return AdjustStockOutcome.IdentityProblem({ problem })

                // The identity was checked above, so the guard may let tracked stock move.
                await tx.execute(sql`select set_config('tumaata.tracked_identity', 'on', true)`)

                if (adjustment < 0n) {
                  if (
                    !correctionKeepsReservations(
                      balance === undefined ? undefined : balanceOf(balance),
                      adjustment,
                    )
                  )
                    return AdjustStockOutcome.Unavailable()
                  await tx
                    .update(stockBalances)
                    .set({
                      onHand: sql`${stockBalances.onHand} + ${decoded.adjustment}`,
                      updatedAt: occurredAt,
                    })
                    .where(
                      and(
                        eq(stockBalances.tenantId, decoded.tenantId),
                        eq(stockBalances.warehouseId, decoded.warehouseId),
                        eq(stockBalances.itemId, decoded.itemId),
                      ),
                    )
                } else {
                  await tx
                    .insert(stockBalances)
                    .values({
                      tenantId: decoded.tenantId,
                      warehouseId: decoded.warehouseId,
                      itemId: decoded.itemId,
                      onHand: decoded.adjustment,
                    })
                    .onConflictDoUpdate({
                      target: [
                        stockBalances.tenantId,
                        stockBalances.warehouseId,
                        stockBalances.itemId,
                      ],
                      set: {
                        onHand: sql`${stockBalances.onHand} + ${decoded.adjustment}`,
                        updatedAt: occurredAt,
                      },
                    })
                }

                const [correction] = await tx
                  .insert(movements)
                  .values({
                    tenantId: decoded.tenantId,
                    warehouseId: decoded.warehouseId,
                    itemId: decoded.itemId,
                    quantity: decoded.adjustment,
                    kind: adjustment < 0n ? "issue" : "receipt",
                    unitOfMeasure,
                    reason,
                    idempotencyKey,
                    identity: decoded.identity ?? null,
                  })
                  .returning(correctionSelection)

                await writeAdjustmentIdentity(tx, { ...adjusted, movementId: correction!.id })

                if (adjustment > 0n) {
                  await keepLotsHeld(tx, {
                    ...adjusted,
                    changedBy: decoded.principal.userAccountId,
                  })
                }

                return AdjustStockOutcome.Created({
                  correction: toStockCorrection(correction!),
                  occurredAt,
                })
              }, "inventory.stock.adjust")

              if (AdjustStockOutcome.$is("Created")(mutation)) {
                const payload = yield* Schema.decodeUnknownEffect(StockCorrectedEventPayload)({
                  correctionId: mutation.correction.id,
                  warehouseId: mutation.correction.warehouseId,
                  itemId: mutation.correction.itemId,
                })

                yield* messaging.append({
                  eventId: uuidv7(),
                  eventType: InventoryStockCorrectedEvent.id,
                  eventVersion: InventoryStockCorrectedEvent.version,
                  tenantId: decoded.tenantId,
                  aggregateType: InventoryStockCorrectedEvent.aggregateType,
                  aggregateId: mutation.correction.id,
                  commandId,
                  correlationId,
                  causationId,
                  idempotencyKey,
                  actorPrincipalId: decoded.principal.userAccountId,
                  occurredAt: mutation.occurredAt.toISOString(),
                  payload,
                })
              }

              return mutation
            }),
            "inventory.stock.adjust.atomic",
          )
          .pipe(
            Effect.catch((error) => {
              if (!isDatabaseConstraint(error, "movements_tenant_idempotency_key")) {
                return Effect.fail(error)
              }

              return database
                .query(
                  (db) =>
                    db
                      .select(correctionSelection)
                      .from(movements)
                      .where(
                        and(
                          eq(movements.tenantId, decoded.tenantId),
                          eq(movements.idempotencyKey, idempotencyKey),
                        ),
                      ),
                  "inventory.stock.adjust.idempotency",
                )
                .pipe(
                  Effect.map((rows) => {
                    const existing = rows[0]

                    return existing !== undefined && sameCorrection(existing, request)
                      ? AdjustStockOutcome.Existing({ correction: toStockCorrection(existing) })
                      : AdjustStockOutcome.IdempotencyConflict()
                  }),
                )
            }),
          )

        if (AdjustStockOutcome.$is("IdempotencyConflict")(result)) {
          return yield* Effect.fail(
            new StockCorrectionIdempotencyConflict({ tenantId: decoded.tenantId, idempotencyKey }),
          )
        }

        if (AdjustStockOutcome.$is("NotFound")(result)) {
          return yield* Effect.fail(
            referenceFailure(decoded.tenantId, decoded.warehouseId, decoded.itemId),
          )
        }

        if (AdjustStockOutcome.$is("UomMismatch")(result)) {
          return yield* Effect.fail(
            new InventoryUnitOfMeasureMismatch({
              tenantId: decoded.tenantId,
              itemId: decoded.itemId,
              expected: result.expected,
              actual: result.actual,
            }),
          )
        }

        if (AdjustStockOutcome.$is("IdentityProblem")(result)) {
          return yield* Effect.fail(identityFailure(decoded.tenantId, result.problem))
        }

        if (AdjustStockOutcome.$is("Unavailable")(result)) {
          return yield* Effect.fail(
            new StockUnavailable({
              tenantId: decoded.tenantId,
              warehouseId: decoded.warehouseId,
              itemId: decoded.itemId,
              requested: decoded.adjustment,
            }),
          )
        }

        return result.correction
      }),
    reserveStock: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reaching(
          ReserveStockInput,
          InventoryCapabilities.stockReserve,
        )(input)

        yield* requireWarehouse(reach, decoded.tenantId, decoded.warehouseId)

        const normalizedIdempotencyKey = decoded.idempotencyKey?.trim()

        /** A retry is the same request: same stock, quantity, and lots or serials. */
        const sameRequest = (existing: ReservationRow) =>
          existing.warehouseId === decoded.warehouseId &&
          existing.itemId === decoded.itemId &&
          existing.quantity === decoded.quantity &&
          identityKey(existing.identity ?? undefined) === identityKey(decoded.identity)

        const reservation = yield* database
          .transaction(async (tx) => {
            if (decoded.legalEntityId !== undefined) {
              const [warehouse] = await tx
                .select({ legalEntityId: warehouses.legalEntityId })
                .from(warehouses)
                .where(
                  and(
                    eq(warehouses.tenantId, decoded.tenantId),
                    eq(warehouses.id, decoded.warehouseId),
                  ),
                )
                .for("update")

              if (!warehouseInLegalEntity(warehouse?.legalEntityId, decoded.legalEntityId)) {
                return ReserveStockOutcome.LegalEntityMismatch()
              }
            }

            if (normalizedIdempotencyKey !== undefined) {
              const existingRows = await tx
                .select(reservationSelection)
                .from(reservations)
                .where(
                  and(
                    eq(reservations.tenantId, decoded.tenantId),
                    eq(reservations.idempotencyKey, normalizedIdempotencyKey),
                  ),
                )
                .for("update")

              const existing = existingRows[0]

              if (existing !== undefined) {
                const recorded = toReservation(existing)

                return sameRequest(recorded)
                  ? ReserveStockOutcome.Existing({ reservation: recorded })
                  : ReserveStockOutcome.IdempotencyConflict()
              }
            }

            // The balance is locked before the lots and serials, as every other movement locks.
            await tx
              .select({ itemId: stockBalances.itemId })
              .from(stockBalances)
              .where(
                and(
                  eq(stockBalances.tenantId, decoded.tenantId),
                  eq(stockBalances.warehouseId, decoded.warehouseId),
                  eq(stockBalances.itemId, decoded.itemId),
                ),
              )
              .for("update")

            const identity = decoded.identity
            const refused = await reservedIdentityProblem(tx, decoded)

            if (refused !== undefined) return refused

            const updated = await tx
              .update(stockBalances)
              .set({
                reserved: sql`${stockBalances.reserved} + ${decoded.quantity}`,
                updatedAt: now(),
              })
              .where(
                and(
                  eq(stockBalances.tenantId, decoded.tenantId),
                  eq(stockBalances.warehouseId, decoded.warehouseId),
                  eq(stockBalances.itemId, decoded.itemId),
                  // Only stock in condition `available` can be promised (INV-COND-1).
                  gte(
                    sql`${stockBalances.onHand} - ${stockBalances.inspection} -
                      ${stockBalances.blocked} - ${stockBalances.reserved}`,
                    decoded.quantity,
                  ),
                ),
              )
              .returning({ itemId: stockBalances.itemId })

            if (updated[0] === undefined) return ReserveStockOutcome.Unavailable()

            const rows = await tx
              .insert(reservations)
              .values({
                tenantId: decoded.tenantId,
                warehouseId: decoded.warehouseId,
                itemId: decoded.itemId,
                quantity: decoded.quantity,
                idempotencyKey: normalizedIdempotencyKey ?? null,
                identity: identity ?? null,
              })
              .returning(reservationSelection)

            const row = toReservation(rows[0]!)

            if (identity !== undefined) {
              await holdIdentity(tx, {
                tenantId: decoded.tenantId,
                warehouseId: decoded.warehouseId,
                itemId: decoded.itemId,
                reservationId: row.id,
                identity,
              })
            }

            await tx.insert(movements).values({
              tenantId: decoded.tenantId,
              warehouseId: decoded.warehouseId,
              itemId: decoded.itemId,
              quantity: decoded.quantity,
              kind: "reservation",
              referenceId: row.id,
            })

            return ReserveStockOutcome.Created({ reservation: row })
          }, "inventory.stock.reserve")
          .pipe(
            Effect.catch((error) => {
              if (
                !isDatabaseConstraint(error, "reservations_tenant_idempotency_key") ||
                normalizedIdempotencyKey === undefined
              )
                return Effect.fail(error)

              return database
                .query(
                  (db) =>
                    db
                      .select(reservationSelection)
                      .from(reservations)
                      .where(
                        and(
                          eq(reservations.tenantId, decoded.tenantId),
                          eq(reservations.idempotencyKey, normalizedIdempotencyKey),
                        ),
                      ),
                  "inventory.stock.reserve.idempotency",
                )
                .pipe(
                  Effect.map((rows) => {
                    const existing = rows[0] === undefined ? undefined : toReservation(rows[0])

                    return existing !== undefined && sameRequest(existing)
                      ? ReserveStockOutcome.Existing({ reservation: existing })
                      : ReserveStockOutcome.IdempotencyConflict()
                  }),
                )
            }),
          )

        if (ReserveStockOutcome.$is("LegalEntityMismatch")(reservation)) {
          return yield* Effect.fail(
            new StockReservationLegalEntityMismatch({
              tenantId: decoded.tenantId,
              warehouseId: decoded.warehouseId,
              legalEntityId: decoded.legalEntityId!,
            }),
          )
        }

        if (ReserveStockOutcome.$is("IdempotencyConflict")(reservation)) {
          return yield* Effect.fail(
            new StockReservationIdempotencyConflict({
              tenantId: decoded.tenantId,
              idempotencyKey: normalizedIdempotencyKey!,
            }),
          )
        }

        if (ReserveStockOutcome.$is("IdentityProblem")(reservation)) {
          return yield* Effect.fail(identityFailure(decoded.tenantId, reservation.problem))
        }

        if (ReserveStockOutcome.$is("Expired")(reservation)) {
          return yield* Effect.fail(
            lotExpired(
              decoded.tenantId,
              decoded.itemId,
              reservation.expired,
              decoded.businessDate!,
            ),
          )
        }

        if (
          ReserveStockOutcome.$is("Existing")(reservation) ||
          ReserveStockOutcome.$is("Created")(reservation)
        ) {
          return reservation.reservation
        }

        return yield* Effect.fail(
          new StockUnavailable({
            tenantId: decoded.tenantId,
            warehouseId: decoded.warehouseId,
            itemId: decoded.itemId,
            requested: decoded.quantity,
          }),
        )
      }),
    releaseReservation: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reaching(
          ReleaseReservationInput,
          InventoryCapabilities.stockRelease,
        )(input)

        yield* requireReservation(reach, decoded)

        const result = yield* database.transaction(async (tx) => {
          const [locked] = await tx
            .select(reservationSelection)
            .from(reservations)
            .where(
              and(
                eq(reservations.tenantId, decoded.tenantId),
                eq(reservations.id, decoded.reservationId),
              ),
            )
            .for("update")

          if (locked === undefined) return ReleaseReservationOutcome.NotFound()

          const reservation = toReservation(locked)
          const closing = decideReservationClose(reservation.status, "release")

          if (ReservationCloseDecision.$is("Existing")(closing)) {
            return ReleaseReservationOutcome.Existing({ reservation })
          }

          if (ReservationCloseDecision.$is("InvalidState")(closing)) {
            return ReleaseReservationOutcome.InvalidState({ status: closing.status })
          }

          const timestamp = now()

          const [releasedBalance] = await tx
            .update(stockBalances)
            .set({
              reserved: sql`${stockBalances.reserved} - ${reservation.quantity}`,
              updatedAt: timestamp,
            })
            .where(
              and(
                eq(stockBalances.tenantId, decoded.tenantId),
                eq(stockBalances.warehouseId, reservation.warehouseId),
                eq(stockBalances.itemId, reservation.itemId),
                sql`${stockBalances.reserved} >= ${reservation.quantity}`,
              ),
            )
            .returning({ tenantId: stockBalances.tenantId })

          if (releasedBalance === undefined) {
            return ReleaseReservationOutcome.Unavailable({
              warehouseId: reservation.warehouseId,
              itemId: reservation.itemId,
              requested: reservation.quantity,
            })
          }

          // The lots and serials it named are free for others again (ADR-0140).
          if (reservation.identity !== null) {
            await freeIdentity(tx, {
              tenantId: decoded.tenantId,
              warehouseId: reservation.warehouseId,
              itemId: reservation.itemId,
              reservationId: reservation.id,
              identity: reservation.identity,
            })
          }

          const [released] = await tx
            .update(reservations)
            .set({ status: "released", updatedAt: timestamp })
            .where(eq(reservations.id, reservation.id))
            .returning(reservationSelection)

          await tx.insert(movements).values({
            tenantId: decoded.tenantId,
            warehouseId: reservation.warehouseId,
            itemId: reservation.itemId,
            quantity: String(-BigInt(reservation.quantity)),
            kind: "release",
            referenceId: reservation.id,
          })

          return ReleaseReservationOutcome.Released({ reservation: toReservation(released!) })
        }, "inventory.stock.release")

        if (ReleaseReservationOutcome.$is("NotFound")(result)) {
          return yield* Effect.fail(
            new StockReservationNotFound({
              tenantId: decoded.tenantId,
              reservationId: decoded.reservationId,
            }),
          )
        }

        if (ReleaseReservationOutcome.$is("InvalidState")(result)) {
          return yield* Effect.fail(
            new StockReservationInvalidState({
              tenantId: decoded.tenantId,
              reservationId: decoded.reservationId,
              operation: "release",
              status: result.status,
            }),
          )
        }

        if (ReleaseReservationOutcome.$is("Unavailable")(result)) {
          return yield* Effect.fail(
            new StockUnavailable({
              tenantId: decoded.tenantId,
              warehouseId: result.warehouseId,
              itemId: result.itemId,
              requested: result.requested,
            }),
          )
        }

        return result.reservation
      }),
    fulfillReservation: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reaching(
          FulfillReservationInput,
          InventoryCapabilities.stockFulfill,
        )(input)

        yield* requireReservation(reach, decoded)

        const result = yield* database.transaction(async (tx) => {
          const [locked] = await tx
            .select(reservationSelection)
            .from(reservations)
            .where(
              and(
                eq(reservations.tenantId, decoded.tenantId),
                eq(reservations.id, decoded.reservationId),
              ),
            )
            .for("update")

          if (locked === undefined) return FulfillReservationOutcome.NotFound()

          const reservation = toReservation(locked)
          const closing = decideReservationClose(reservation.status, "fulfill")

          if (ReservationCloseDecision.$is("Existing")(closing)) {
            return FulfillReservationOutcome.Existing({ reservation })
          }

          if (ReservationCloseDecision.$is("InvalidState")(closing)) {
            return FulfillReservationOutcome.InvalidState({ status: closing.status })
          }

          // The balance is locked before the lots and serials, as every other movement locks.
          await tx
            .select({ itemId: stockBalances.itemId })
            .from(stockBalances)
            .where(
              and(
                eq(stockBalances.tenantId, decoded.tenantId),
                eq(stockBalances.warehouseId, reservation.warehouseId),
                eq(stockBalances.itemId, reservation.itemId),
              ),
            )
            .for("update")

          const tracking = await trackingOfItem(tx, decoded.tenantId, reservation.itemId)
          const units = BigInt(reservation.quantity)
          const held = reservation.identity ?? undefined

          // A reservation that named identity moves it; one that did not takes it here (ADR-0140).
          const identity = held ?? decoded.identity

          const plan = await fulfilmentProblem(tx, {
            tenantId: decoded.tenantId,
            warehouseId: reservation.warehouseId,
            itemId: reservation.itemId,
            tracking,
            units,
            held,
            given: decoded.identity,
            businessDate: decoded.businessDate,
          })

          if (plan !== undefined) return plan

          const timestamp = now()

          const [fulfilledBalance] = await tx
            .update(stockBalances)
            .set({
              onHand: sql`${stockBalances.onHand} - ${reservation.quantity}`,
              reserved: sql`${stockBalances.reserved} - ${reservation.quantity}`,
              updatedAt: timestamp,
            })
            .where(
              and(
                eq(stockBalances.tenantId, decoded.tenantId),
                eq(stockBalances.warehouseId, reservation.warehouseId),
                eq(stockBalances.itemId, reservation.itemId),
                sql`${stockBalances.onHand} - ${stockBalances.inspection} -
                  ${stockBalances.blocked} >= ${reservation.quantity}`,
                sql`${stockBalances.reserved} >= ${reservation.quantity}`,
              ),
            )
            .returning({ tenantId: stockBalances.tenantId })

          if (fulfilledBalance === undefined) {
            return FulfillReservationOutcome.Unavailable({
              warehouseId: reservation.warehouseId,
              itemId: reservation.itemId,
              requested: reservation.quantity,
            })
          }

          const [fulfilled] = await tx
            .update(reservations)
            .set({ status: "fulfilled", updatedAt: timestamp })
            .where(eq(reservations.id, reservation.id))
            .returning(reservationSelection)

          await issueReserved(tx, {
            tenantId: decoded.tenantId,
            warehouseId: reservation.warehouseId,
            itemId: reservation.itemId,
            reservationId: reservation.id,
            tracking,
            units,
            held,
            identity,
          })

          return FulfillReservationOutcome.Fulfilled({ reservation: toReservation(fulfilled!) })
        }, "inventory.stock.fulfill")

        if (FulfillReservationOutcome.$is("NotFound")(result)) {
          return yield* Effect.fail(
            new StockReservationNotFound({
              tenantId: decoded.tenantId,
              reservationId: decoded.reservationId,
            }),
          )
        }

        if (FulfillReservationOutcome.$is("IdentityProblem")(result)) {
          return yield* Effect.fail(identityFailure(decoded.tenantId, result.problem))
        }

        if (FulfillReservationOutcome.$is("Expired")(result)) {
          return yield* Effect.fail(
            lotExpired(decoded.tenantId, result.itemId, result.expired, decoded.businessDate!),
          )
        }

        if (FulfillReservationOutcome.$is("InvalidState")(result)) {
          return yield* Effect.fail(
            new StockReservationInvalidState({
              tenantId: decoded.tenantId,
              reservationId: decoded.reservationId,
              operation: "fulfill",
              status: result.status,
            }),
          )
        }

        if (FulfillReservationOutcome.$is("Unavailable")(result)) {
          return yield* Effect.fail(
            new StockUnavailable({
              tenantId: decoded.tenantId,
              warehouseId: result.warehouseId,
              itemId: result.itemId,
              requested: result.requested,
            }),
          )
        }

        return result.reservation
      }),
    createTransfer: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reaching(
          CreateStockTransferInput,
          InventoryCapabilities.stockTransferCreate,
        )(input)

        yield* requireWarehouse(reach, decoded.tenantId, decoded.sourceWarehouseId)
        yield* requireWarehouse(reach, decoded.tenantId, decoded.destinationWarehouseId)

        if (decoded.sourceWarehouseId === decoded.destinationWarehouseId) {
          return yield* Effect.fail(
            new StockTransferSameWarehouse({
              tenantId: decoded.tenantId,
              warehouseId: decoded.sourceWarehouseId,
            }),
          )
        }

        const itemIds = new Set<string>()

        for (const line of decoded.lines) {
          if (itemIds.has(line.itemId)) {
            return yield* Effect.fail(
              new StockTransferDuplicateItem({ tenantId: decoded.tenantId, itemId: line.itemId }),
            )
          }

          itemIds.add(line.itemId)
        }

        const result = yield* database
          .transaction(async (tx) => {
            const warehouseRows = await tx
              .select({
                id: warehouses.id,
                legalEntityId: warehouses.legalEntityId,
              })
              .from(warehouses)
              .where(
                and(
                  eq(warehouses.tenantId, decoded.tenantId),
                  inArray(warehouses.id, [
                    decoded.sourceWarehouseId,
                    decoded.destinationWarehouseId,
                  ]),
                ),
              )
              .for("update")

            const warehousesById = new Map(warehouseRows.map((row) => [row.id, row]))
            const sourceWarehouse = warehousesById.get(decoded.sourceWarehouseId)
            const destinationWarehouse = warehousesById.get(decoded.destinationWarehouseId)

            const missingWarehouseId =
              sourceWarehouse === undefined
                ? decoded.sourceWarehouseId
                : destinationWarehouse === undefined
                  ? decoded.destinationWarehouseId
                  : undefined

            if (missingWarehouseId !== undefined) {
              return CreateTransferOutcome.WarehouseNotFound({ warehouseId: missingWarehouseId })
            }

            if (
              !transferWithinLegalEntity(
                sourceWarehouse!.legalEntityId,
                destinationWarehouse!.legalEntityId,
              )
            ) {
              return CreateTransferOutcome.DifferentLegalEntity({
                sourceWarehouseId: decoded.sourceWarehouseId,
                destinationWarehouseId: decoded.destinationWarehouseId,
              })
            }

            const itemRows = await tx
              .select({ id: items.id })
              .from(items)
              .where(and(eq(items.tenantId, decoded.tenantId), inArray(items.id, [...itemIds])))
              .for("update")

            const existingItemIds = new Set(itemRows.map((row) => row.id))

            const missingItemId = decoded.lines.find(
              (line) => !existingItemIds.has(line.itemId),
            )?.itemId

            if (missingItemId !== undefined) {
              return CreateTransferOutcome.ItemNotFound({ itemId: missingItemId })
            }

            const problem = await firstIdentityMismatch(tx, decoded.tenantId, decoded.lines)

            if (problem !== undefined) return CreateTransferOutcome.IdentityProblem({ problem })

            const [row] = await tx
              .insert(stockTransfers)
              .values({
                tenantId: decoded.tenantId,
                legalEntityId: sourceWarehouse!.legalEntityId,
                sourceWarehouseId: decoded.sourceWarehouseId,
                destinationWarehouseId: decoded.destinationWarehouseId,
              })
              .returning(transferSelection)

            await tx.insert(stockTransferLines).values(
              decoded.lines.map((line) => ({
                tenantId: decoded.tenantId,
                transferId: row!.id,
                itemId: line.itemId,
                quantity: line.quantity,
                identity: line.identity ?? null,
                condition: line.condition ?? ("available" as const),
              })),
            )

            return CreateTransferOutcome.Created({ transfer: toStockTransfer(row!, decoded.lines) })
          }, "inventory.stock.transfer.create")
          .pipe(Effect.mapError((error) => mapTransferCreateError(error, decoded)))

        if (CreateTransferOutcome.$is("WarehouseNotFound")(result)) {
          return yield* Effect.fail(
            new StockTransferWarehouseNotFound({
              tenantId: decoded.tenantId,
              warehouseId: result.warehouseId,
            }),
          )
        }

        if (CreateTransferOutcome.$is("DifferentLegalEntity")(result)) {
          return yield* Effect.fail(
            new StockTransferDifferentLegalEntity({
              tenantId: decoded.tenantId,
              sourceWarehouseId: result.sourceWarehouseId,
              destinationWarehouseId: result.destinationWarehouseId,
            }),
          )
        }

        if (CreateTransferOutcome.$is("IdentityProblem")(result)) {
          return yield* Effect.fail(identityFailure(decoded.tenantId, result.problem))
        }

        if (CreateTransferOutcome.$is("ItemNotFound")(result)) {
          return yield* Effect.fail(
            new StockTransferItemNotFound({ tenantId: decoded.tenantId, itemId: result.itemId }),
          )
        }

        return result.transfer
      }),
    confirmTransfer: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reaching(
          ConfirmStockTransferInput,
          InventoryCapabilities.stockTransferConfirm,
        )(input)

        yield* requireTransfer(reach, decoded)

        const result = yield* database.transaction(async (tx) => {
          const [row] = await tx
            .select(transferSelection)
            .from(stockTransfers)
            .where(
              and(
                eq(stockTransfers.tenantId, decoded.tenantId),
                eq(stockTransfers.id, decoded.transferId),
              ),
            )
            .for("update")

          if (row === undefined) return ConfirmTransferOutcome.NotFound()

          const lines = await tx
            .select(transferLineSelection)
            .from(stockTransferLines)
            .where(
              and(
                eq(stockTransferLines.tenantId, decoded.tenantId),
                eq(stockTransferLines.transferId, decoded.transferId),
              ),
            )
            .orderBy(stockTransferLines.itemId)

          const current = toStockTransfer(row, lines.map(toTransferLine))

          if (row.status !== "draft") return ConfirmTransferOutcome.Existing({ transfer: current })

          const balances =
            lines.length === 0
              ? []
              : await tx
                  .select({
                    itemId: stockBalances.itemId,
                    ...quantitiesOf(stockBalances),
                  })
                  .from(stockBalances)
                  .where(
                    and(
                      eq(stockBalances.tenantId, decoded.tenantId),
                      eq(stockBalances.warehouseId, row.sourceWarehouseId),
                      inArray(
                        stockBalances.itemId,
                        lines.map((line) => line.itemId),
                      ),
                    ),
                  )
                  .orderBy(stockBalances.itemId)
                  .for("update")

          const balancesByItem = new Map(balances.map((balance) => [balance.itemId, balance]))

          const short = lines.find((line) => !hasLine(balancesByItem.get(line.itemId), line))

          if (short !== undefined) {
            return ConfirmTransferOutcome.Unavailable({
              warehouseId: row.sourceWarehouseId,
              itemId: short.itemId,
              requested: short.quantity,
            })
          }

          const claimed = await firstClaimed(tx, readClaims, row, lines)

          if (claimed !== undefined) {
            return ConfirmTransferOutcome.Unavailable({
              warehouseId: row.sourceWarehouseId,
              itemId: claimed.itemId,
              requested: claimed.quantity,
            })
          }

          const problem = await firstTrackedProblem(tx, row, lines)

          if (problem !== undefined) return ConfirmTransferOutcome.IdentityProblem({ problem })

          const timestamp = now()

          // Tracked lines move now, in both warehouses; the identity guard is on for this transaction.
          await tx.execute(sql`select set_config('tumaata.tracked_identity', 'on', true)`)

          for (const line of lines) {
            await tx
              .update(stockBalances)
              .set({
                ...balanceChange(stockBalances, `-${line.quantity}`, line.condition),
                updatedAt: timestamp,
              })
              .where(
                and(
                  eq(stockBalances.tenantId, decoded.tenantId),
                  eq(stockBalances.warehouseId, row.sourceWarehouseId),
                  eq(stockBalances.itemId, line.itemId),
                ),
              )
          }

          const issues =
            lines.length === 0
              ? []
              : await tx
                  .insert(movements)
                  .values(
                    lines.map((line) => ({
                      tenantId: decoded.tenantId,
                      warehouseId: row.sourceWarehouseId,
                      itemId: line.itemId,
                      quantity: String(-BigInt(line.quantity)),
                      kind: "issue" as const,
                      condition: line.condition,
                      referenceId: row.id,
                    })),
                  )
                  .returning({ id: movements.id, itemId: movements.itemId })

          const issueByItem = new Map(issues.map((issue) => [issue.itemId, issue.id]))

          await receiveTrackedLines(tx, row, lines, issueByItem, timestamp)

          const [confirmed] = await tx
            .update(stockTransfers)
            .set({ status: "confirmed", confirmedAt: timestamp, updatedAt: timestamp })
            .where(
              and(
                eq(stockTransfers.tenantId, decoded.tenantId),
                eq(stockTransfers.id, decoded.transferId),
                eq(stockTransfers.status, "draft"),
              ),
            )
            .returning(transferSelection)

          return ConfirmTransferOutcome.Confirmed({
            transfer: toStockTransfer(confirmed!, lines.map(toTransferLine)),
          })
        }, "inventory.stock.transfer.confirm")

        if (ConfirmTransferOutcome.$is("NotFound")(result)) {
          return yield* Effect.fail(
            new StockTransferNotFound({
              tenantId: decoded.tenantId,
              transferId: decoded.transferId,
            }),
          )
        }

        if (ConfirmTransferOutcome.$is("IdentityProblem")(result)) {
          return yield* Effect.fail(identityFailure(decoded.tenantId, result.problem))
        }

        if (ConfirmTransferOutcome.$is("Unavailable")(result)) {
          return yield* Effect.fail(
            new StockUnavailable({
              tenantId: decoded.tenantId,
              warehouseId: result.warehouseId,
              itemId: result.itemId,
              requested: result.requested,
            }),
          )
        }

        return result.transfer
      }),
    completeTransfer: (input) =>
      Effect.gen(function* () {
        const { decoded, ...reach } = yield* reaching(
          CompleteStockTransferInput,
          InventoryCapabilities.stockTransferComplete,
        )(input)

        yield* requireTransfer(reach, decoded)

        const result = yield* database.transaction(async (tx) => {
          const [row] = await tx
            .select(transferSelection)
            .from(stockTransfers)
            .where(
              and(
                eq(stockTransfers.tenantId, decoded.tenantId),
                eq(stockTransfers.id, decoded.transferId),
              ),
            )
            .for("update")

          if (row === undefined) return CompleteTransferOutcome.NotFound()

          const lines = await tx
            .select(transferLineSelection)
            .from(stockTransferLines)
            .where(
              and(
                eq(stockTransferLines.tenantId, decoded.tenantId),
                eq(stockTransferLines.transferId, decoded.transferId),
              ),
            )
            .orderBy(stockTransferLines.itemId)

          const current = toStockTransfer(row, lines.map(toTransferLine))

          if (row.status === "completed")
            return CompleteTransferOutcome.Existing({ transfer: current })

          if (row.status !== "confirmed") {
            return CompleteTransferOutcome.InvalidState({ status: row.status })
          }

          const timestamp = now()

          // Tracked lines were received at confirm (ADR-0137).
          const untracked = lines.filter((line) => line.identity === null)

          for (const line of untracked) {
            await tx
              .insert(stockBalances)
              .values({
                tenantId: decoded.tenantId,
                warehouseId: row.destinationWarehouseId,
                itemId: line.itemId,
                ...firstBalance(line.quantity, line.condition),
              })
              .onConflictDoUpdate({
                target: [stockBalances.tenantId, stockBalances.warehouseId, stockBalances.itemId],
                set: {
                  ...balanceChange(stockBalances, line.quantity, line.condition),
                  updatedAt: timestamp,
                },
              })
          }

          if (untracked.length > 0) {
            await tx.insert(movements).values(
              untracked.map((line) => ({
                tenantId: decoded.tenantId,
                warehouseId: row.destinationWarehouseId,
                itemId: line.itemId,
                quantity: line.quantity,
                kind: "receipt" as const,
                condition: line.condition,
                referenceId: row.id,
              })),
            )
          }

          const [completed] = await tx
            .update(stockTransfers)
            .set({ status: "completed", completedAt: timestamp, updatedAt: timestamp })
            .where(
              and(
                eq(stockTransfers.tenantId, decoded.tenantId),
                eq(stockTransfers.id, decoded.transferId),
                eq(stockTransfers.status, "confirmed"),
              ),
            )
            .returning(transferSelection)

          return CompleteTransferOutcome.Completed({
            transfer: toStockTransfer(completed!, lines.map(toTransferLine)),
          })
        }, "inventory.stock.transfer.complete")

        if (CompleteTransferOutcome.$is("NotFound")(result)) {
          return yield* Effect.fail(
            new StockTransferNotFound({
              tenantId: decoded.tenantId,
              transferId: decoded.transferId,
            }),
          )
        }

        if (CompleteTransferOutcome.$is("InvalidState")(result)) {
          return yield* Effect.fail(
            new StockTransferInvalidState({
              tenantId: decoded.tenantId,
              transferId: decoded.transferId,
              operation: "complete",
              status: result.status,
            }),
          )
        }

        return result.transfer
      }),
  } satisfies InventoryService

  return {
    listWarehouses: Effect.fn("InventoryStore.listWarehouses")(
      (input: Parameters<typeof store.listWarehouses>[0]) => store.listWarehouses(input),
    ),
    listItems: Effect.fn("InventoryStore.listItems")(
      (input: Parameters<typeof store.listItems>[0]) => store.listItems(input),
    ),
    listStockBalances: Effect.fn("InventoryStore.listStockBalances")(
      (input: Parameters<typeof store.listStockBalances>[0]) => store.listStockBalances(input),
    ),
    listStockReservations: Effect.fn("InventoryStore.listStockReservations")(
      (input: Parameters<typeof store.listStockReservations>[0]) =>
        store.listStockReservations(input),
    ),
    listStockTransfers: Effect.fn("InventoryStore.listStockTransfers")(
      (input: Parameters<typeof store.listStockTransfers>[0]) => store.listStockTransfers(input),
    ),
    listStockMovements: Effect.fn("InventoryStore.listStockMovements")(
      (input: Parameters<typeof store.listStockMovements>[0]) => store.listStockMovements(input),
    ),
    createWarehouse: Effect.fn("InventoryStore.createWarehouse")(
      (input: Parameters<typeof store.createWarehouse>[0]) => store.createWarehouse(input),
    ),
    createItem: Effect.fn("InventoryStore.createItem")(
      (input: Parameters<typeof store.createItem>[0]) => store.createItem(input),
    ),
    receiveStock: Effect.fn("InventoryStore.receiveStock")(
      (input: Parameters<typeof store.receiveStock>[0]) =>
        store.receiveStock(input).pipe(refuseClosedDay(input.tenantId)),
    ),
    adjustStock: Effect.fn("InventoryStore.adjustStock")(
      (input: Parameters<typeof store.adjustStock>[0]) =>
        store.adjustStock(input).pipe(refuseClosedDay(input.tenantId)),
    ),
    reserveStock: Effect.fn("InventoryStore.reserveStock")(
      (input: Parameters<typeof store.reserveStock>[0]) => store.reserveStock(input),
    ),
    releaseReservation: Effect.fn("InventoryStore.releaseReservation")(
      (input: Parameters<typeof store.releaseReservation>[0]) => store.releaseReservation(input),
    ),
    fulfillReservation: Effect.fn("InventoryStore.fulfillReservation")(
      (input: Parameters<typeof store.fulfillReservation>[0]) =>
        store.fulfillReservation(input).pipe(refuseClosedDay(input.tenantId)),
    ),
    createTransfer: Effect.fn("InventoryStore.createTransfer")(
      (input: Parameters<typeof store.createTransfer>[0]) => store.createTransfer(input),
    ),
    confirmTransfer: Effect.fn("InventoryStore.confirmTransfer")(
      (input: Parameters<typeof store.confirmTransfer>[0]) =>
        store.confirmTransfer(input).pipe(refuseClosedDay(input.tenantId)),
    ),
    completeTransfer: Effect.fn("InventoryStore.completeTransfer")(
      (input: Parameters<typeof store.completeTransfer>[0]) =>
        store.completeTransfer(input).pipe(refuseClosedDay(input.tenantId)),
    ),
  } satisfies InventoryService
})
