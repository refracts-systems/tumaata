import { and, asc, eq, gte, inArray, lt, lte, or, gt, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  identityAssignmentLines,
  identityAssignments,
  items,
  itemValuations,
  lotBalances,
  lotHolds,
  lots,
  movements,
  serialUnits,
  openingStockPositions,
  stockBalances,
  valuationEntries,
  warehouses,
} from "../../../../db/schema/inventory.ts"
import {
  Database,
  type DrizzleTransaction,
  formatSignedMinor,
  requireExactMajorToMinor,
  requireSignedMajorToMinor,
  omitUndefined,
} from "../../../../framework/foundation/mod.ts"
import type { Principal as PrincipalSchema } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  legalEntityCommand,
  reachingCommand,
  reachingWarehouses,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { GeneralLedgerService, type PostingRoleType } from "../../accounting/mod.ts"
import { ProductService } from "../../product/mod.ts"
import { InventoryCapabilities } from "./capabilities.ts"
import { joinLines } from "./joined-lines.ts"
import { issuerOf, makeFindSerials } from "./find-serials.ts"
import { makeLotsNearDate } from "./lots-near-date.ts"
import { makeLotProposal } from "./lot-proposal.ts"
import { factsOfLot, makeCorrectLot } from "./lot-facts.ts"
import { makeLotTrace } from "./lot-trace.ts"
import { makeOpeningStockCheck } from "./opening-stock-check.ts"
import {
  firstUncarried,
  OpeningRejection,
  requestedOpeningRows,
  sameOpeningBundle,
} from "./opening-stock-rules.ts"
import {
  InventoryReferenceNotFound,
  OpeningStockAlreadyLoaded,
  OpeningStockConflict,
  OpeningStockInTransitNotCarried,
  OpeningStockLotTrackingUnsupported,
  OpeningStockReservationsNotCarried,
  ItemTrackingLocked,
  StockNotStockable,
  ReturnedStockNotIssued,
  StockUnavailable,
  StockValuationUnavailable,
} from "./errors.ts"
import {
  CountStockInput,
  IssueValuedStockInput,
  ReceiveReturnedStockInput,
  type OpeningRevaluation,
  OpeningStockInput,
  type OpeningStockLoad,
  expiringWithinDays,
  ListLotsInput,
  LookupSerialInput,
  type LotStockPage,
  ReceiveValuedStockInput,
  RegisterProductItemInput,
  SetItemTrackingInput,
  type SerialRecord,
  type StockIdentity,
  StockArrivalCheck,
  type ArrivedStock,
  StockKeepingService,
  type ValuedStockMovement,
  ValuationReportInput,
} from "./stock-keeping-contract.ts"
import { refuseClosedDay, stockDate } from "./stock-days.ts"
import { keepLotsHeld, lockLots, writeChange } from "./condition-changes.ts"
import { InspectionClaims, takesClaimed } from "./inspection-claims.ts"
import { heldIn, type StockCondition } from "./stock-rules.ts"
import { makeIssueReader } from "./returned-stock.ts"
import {
  availabilityProblem,
  balanceChange,
  balanceOf,
  outdatedLot,
  firstBalance,
  quantitiesOf,
  countDifference,
  identityFailure,
  type IdentityProblem,
  identityKey,
  identityMismatch,
  recordedIdentityKeys,
  ASSIGNMENT_SOURCE_TYPE,
  trackingOf,
  writeIdentity,
} from "./tracking.ts"
import {
  type Balance,
  LineValue,
  type PlannedLine,
  type Valuation,
  type ValuedLine,
  valueLine,
} from "./valuation.ts"

const minor = (value: string) => requireExactMajorToMinor(value, 2)
const major = (value: bigint) => formatSignedMinor(value, 2)

type Principal = Schema.Schema.Type<typeof PrincipalSchema>

/** How a line is written: the gain of an item that also lost stock, and the condition of the units. */
type WrittenAs = {
  readonly secondOfItem?: boolean
  readonly condition?: StockCondition | undefined
}

/** What locking and writing stock need of a move. */
type Movement = {
  readonly tenantId: string
  readonly warehouseId: string
  readonly source: { readonly type: string; readonly id: string }
  readonly reason: string
  readonly itemIds: ReadonlyArray<string>
  /** Refuses a caller who may not act in the legal entity of the warehouse (ADR-0187). */
  readonly require: (warehouse: {
    readonly id: string
    readonly legalEntityId: string
  }) => Effect.Effect<void, AuthorizationDenied>
}

type Plan = Movement & {
  /** Resolves the changes against locked on-hand stock; a count compares counted quantities. */
  readonly resolve: (onHand: ReadonlyMap<string, bigint>) => ReadonlyArray<PlannedLine>
  readonly principal: Principal
  readonly postingDate: string
  readonly gainRole: PostingRoleType
  readonly lossRole: PostingRoleType
  /** The lot or serials each line moves by, for tracked items (ADR-0131). */
  readonly identities?: ReadonlyMap<string, StockIdentity | undefined>
  /** The condition of the units of an item, when it is not `available` (ADR-0197). */
  readonly conditions?: ReadonlyMap<string, StockCondition>
  /** The goods are new to the company, so the quality module may hold them (ADR-0197). */
  readonly arrives?: boolean
  /** The party that supplied them, when the document knows it (ADR-0203). */
  readonly supplierPartyId?: string
  /** Why goods wait in inspection on arrival, when no quality rule takes them (ADR-0200). */
  readonly inspects?: string
  /** Reads under the locks what the changes are, for a count of tracked items (ADR-0137). */
  readonly expand?: (
    tx: DrizzleTransaction,
    onHand: ReadonlyMap<string, bigint>,
  ) => Promise<Expanded>
}

type Expanded =
  | { readonly problem: IdentityProblem }
  | {
      readonly lines: ReadonlyArray<PlannedLine>
      /** Keyed by item and direction, since one item can lose one lot and gain another. */
      readonly identities: ReadonlyMap<string, StockIdentity>
    }

const directionKey = (itemId: string, quantity: bigint) =>
  `${itemId}:${quantity > 0n ? "in" : "out"}`

const identityOf = (
  plan: Plan,
  expanded: ReadonlyMap<string, StockIdentity> | undefined,
  line: { readonly itemId: string; readonly quantity: bigint },
) => expanded?.get(directionKey(line.itemId, line.quantity)) ?? plan.identities?.get(line.itemId)

/** The signed changes of a count: one line per untracked item, a loss then a gain for a tracked one. */
const countChanges = async (
  tx: DrizzleTransaction,
  count: Schema.Schema.Type<typeof CountStockInput>,
  onHand: ReadonlyMap<string, bigint>,
): Promise<Expanded> => {
  const tracking = await trackingOf(
    tx,
    count.tenantId,
    count.lines.map((line) => line.itemId),
  )

  const lines: PlannedLine[] = []
  const identities = new Map<string, StockIdentity>()

  for (const line of count.lines) {
    const mode = tracking.get(line.itemId) ?? "none"
    const result = await countLine(tx, count, line, mode, onHand.get(line.itemId) ?? 0n)

    if ("problem" in result) return result

    for (const change of result.changes) {
      lines.push(change.line)

      if (change.identity !== undefined) {
        identities.set(directionKey(line.itemId, change.line.quantity), change.identity)
      }
    }
  }

  return { lines, identities }
}

/** What of a move adds available units, by which lots or serials. */
const arrivalsOf = (
  plan: Plan,
  valued: ReadonlyArray<ValuedLine>,
  expanded: ReadonlyMap<string, StockIdentity> | undefined,
) =>
  valued.flatMap((line) =>
    line.quantity > 0n && !plan.conditions?.has(line.itemId)
      ? [
          {
            itemId: line.itemId,
            quantity: String(line.quantity),
            ...omitUndefined({ identity: identityOf(plan, expanded, line) }),
          },
        ]
      : [],
  )

type Count = Schema.Schema.Type<typeof CountStockInput>

type Change = { readonly line: PlannedLine; readonly identity?: StockIdentity }

/** One count line: the net difference of an untracked item, or the loss and gain of a tracked one. */
const countLine = async (
  tx: DrizzleTransaction,
  count: Count,
  line: Count["lines"][number],
  mode: "none" | "lot" | "serial",
  onHand: bigint,
): Promise<{ readonly changes: ReadonlyArray<Change> } | { readonly problem: IdentityProblem }> => {
  const cost = omitUndefined({
    fallbackUnitCost: line.unitCost === undefined ? undefined : minor(line.unitCost),
  })

  const change = (quantity: bigint) => ({
    itemId: line.itemId,
    quantity,
    ...cost,
    ...omitUndefined({ condition: line.condition }),
  })

  if (mode === "none") {
    return line.identity === undefined
      ? { changes: [{ line: change(BigInt(line.countedQuantity) - onHand) }] }
      : { problem: { kind: "invalid", itemId: line.itemId, reason: "the item is not tracked" } }
  }

  const difference = await countDifference(tx, mode, {
    tenantId: count.tenantId,
    warehouseId: count.warehouseId,
    itemId: line.itemId,
    counted: BigInt(line.countedQuantity),
    identity: line.identity,
    ...omitUndefined({ condition: line.condition }),
  })

  if ("kind" in difference) return { problem: difference }

  const parts = [
    [difference.shortage, -1n],
    [difference.surplus, 1n],
  ] as const

  return {
    changes: parts.flatMap(([part, sign]) =>
      part === undefined ? [] : [{ line: change(sign * part.quantity), identity: part.identity }],
    ),
  }
}

type LockedStock = {
  readonly units: Map<string, string>
  readonly balances: Map<string, Balance>
  readonly valuations: Map<string, Valuation>
}

/** One journal per document: gains against the gain role, losses against the loss role. */
const journalFor = (
  valued: ReadonlyArray<ValuedLine>,
  gainRole: PostingRoleType,
  lossRole: PostingRoleType,
) => {
  const gains = valued.reduce((sum, line) => (line.value > 0n ? sum + line.value : sum), 0n)
  const losses = valued.reduce((sum, line) => (line.value < 0n ? sum - line.value : sum), 0n)

  return [
    ...(gains > 0n
      ? [
          { role: "inventory" as const, debit: major(gains), credit: "0" },
          { role: gainRole, debit: "0", credit: major(gains) },
        ]
      : []),
    ...(losses > 0n
      ? [
          { role: lossRole, debit: major(losses), credit: "0" },
          { role: "inventory" as const, debit: "0", credit: major(losses) },
        ]
      : []),
  ]
}

/** The tagged failure for a line that cannot move. */
const lineFailure = (
  reason: "unavailable" | "unvalued",
  plan: Movement,
  legalEntityId: string,
  line: PlannedLine,
) => {
  const requested = (line.quantity < 0n ? -line.quantity : line.quantity).toString()
  const scope = { tenantId: plan.tenantId, itemId: line.itemId, requested }

  return reason === "unavailable"
    ? new StockUnavailable({ ...scope, warehouseId: plan.warehouseId })
    : new StockValuationUnavailable({ ...scope, legalEntityId })
}

/** One loaded line; every amount is minor units. */
type OpeningRow = {
  readonly itemId: string
  readonly movementId: string
  readonly quantity: bigint
  readonly sourceValue: bigint
  readonly value: bigint
}

/** Distinct from the source type earlier opening receipts used, which carry no position. */
const OPENING_SOURCE_TYPE = "inventory.opening_stock_load"

/** The first source position the load does not carry, as the error the caller receives. */
const openingRejection = (
  tenantId: string,
  lines: Schema.Schema.Type<typeof OpeningStockInput>["lines"],
) => {
  const uncarried = firstUncarried(
    lines.map((line) => ({ ...line, identified: line.identity !== undefined })),
  )

  return uncarried === undefined
    ? undefined
    : OpeningRejection.$match(uncarried, {
        LotTrackingUnsupported: ({ itemId, tracking }) =>
          new OpeningStockLotTrackingUnsupported({ tenantId, itemId, tracking }),
        ReservationsNotCarried: ({ itemId, reserved }) =>
          new OpeningStockReservationsNotCarried({ tenantId, itemId, reserved }),
        InTransitNotCarried: ({ itemId, inTransit }) =>
          new OpeningStockInTransitNotCarried({ tenantId, itemId, inTransit }),
      })
}

/**
 * The opening journal: inventory takes the value held, migration clearing gives the source total
 * the source's control balance ties to, and the revaluation difference goes to inventory
 * adjustment (ADR-0117, ADR-0118). Zero amounts are left out, so all-zero stock posts nothing.
 */
const openingJournalFor = (rows: ReadonlyArray<OpeningRow>) => {
  const sourceValue = rows.reduce((sum, row) => sum + row.sourceValue, 0n)
  const value = rows.reduce((sum, row) => sum + row.value, 0n)
  const adjustment = value - sourceValue

  return [
    { role: "inventory" as const, debit: value, credit: 0n },
    { role: "migration_clearing" as const, debit: 0n, credit: sourceValue },
    {
      role: "inventory_adjustment" as const,
      debit: adjustment < 0n ? -adjustment : 0n,
      credit: adjustment > 0n ? adjustment : 0n,
    },
  ].flatMap((line) =>
    line.debit > 0n || line.credit > 0n
      ? [{ role: line.role, debit: major(line.debit), credit: major(line.credit) }]
      : [],
  )
}

/** The loaded position: the source total to clear, the revaluation difference, and the value held. */
const toOpeningLoad = (
  legalEntityId: string,
  opening: Pick<
    Schema.Schema.Type<typeof OpeningStockInput>,
    "openingId" | "warehouseId" | "cutoffDate"
  >,
  rows: ReadonlyArray<OpeningRow>,
  journalEntryId: string | null,
): OpeningStockLoad => {
  const total = (pick: (row: OpeningRow) => bigint) =>
    rows.reduce((sum, row) => sum + pick(row), 0n)

  return {
    legalEntityId,
    openingId: opening.openingId,
    warehouseId: opening.warehouseId,
    cutoffDate: opening.cutoffDate,
    journalEntryId,
    lines: rows.map((row) => ({
      itemId: row.itemId,
      movementId: row.movementId,
      quantity: row.quantity.toString(),
      sourceValue: major(row.sourceValue),
      value: major(row.value),
      adjustment: major(row.value - row.sourceValue),
    })),
    valueToClear: major(total((row) => row.sourceValue)),
    adjustment: major(total((row) => row.value - row.sourceValue)),
    value: major(total((row) => row.value)),
  }
}

/** The approval columns of an opening position; all null when the line was not revalued. */
const approvalColumns = (
  revaluation: Schema.Schema.Type<typeof OpeningRevaluation> | undefined,
) => ({
  adjustmentName: revaluation?.name ?? null,
  approvedBy: revaluation?.approvedBy ?? null,
  approvedAt: revaluation === undefined ? null : new Date(revaluation.approvedAt),
  approvalReference: revaluation?.reference ?? null,
})

export const makeStockKeepingService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)
  const reaching = reachingWarehouses(authorization)
  const reachingEntity = reachingCommand(authorization)
  const ledger = yield* GeneralLedgerService
  const productService = yield* ProductService
  const checkArrival = yield* StockArrivalCheck
  const readClaims = yield* InspectionClaims

  const replay = (tenantId: string, source: Movement["source"]) =>
    database
      .query(
        (db) =>
          db
            .select({
              itemId: valuationEntries.itemId,
              movementId: valuationEntries.movementId,
              quantity: valuationEntries.quantity,
              value: valuationEntries.value,
              journalEntryId: valuationEntries.journalEntryId,
              legalEntityId: valuationEntries.legalEntityId,
              warehouseId: movements.warehouseId,
            })
            .from(valuationEntries)
            .innerJoin(
              movements,
              and(
                eq(movements.tenantId, valuationEntries.tenantId),
                eq(movements.id, valuationEntries.movementId),
              ),
            )
            .where(
              and(
                eq(valuationEntries.tenantId, tenantId),
                eq(valuationEntries.sourceType, source.type),
                eq(valuationEntries.sourceId, source.id),
              ),
            )
            .orderBy(asc(valuationEntries.itemId)),
        "inventory.valuation.replay",
      )
      .pipe(
        Effect.map((rows) =>
          rows.length === 0
            ? undefined
            : {
                warehouseId: rows[0]!.warehouseId,
                moved: {
                  legalEntityId: rows[0]!.legalEntityId,
                  source,
                  lines: rows.map((row) => ({
                    itemId: row.itemId,
                    movementId: row.movementId,
                    quantity: row.quantity,
                    value: major(requireSignedMajorToMinor(row.value, 2)),
                  })),
                  journalEntryId: rows[0]!.journalEntryId,
                } satisfies ValuedStockMovement,
              },
        ),
      )

  /**
   * Locks valuations and balances in item order so concurrent documents cannot deadlock. The
   * valuation comes first because its row always exists here; the balance of an item's first receipt
   * in a warehouse does not, so nothing would hold the next document back.
   */
  const lockStock = (plan: Movement, legalEntityId: string) =>
    database.transaction(async (tx) => {
      const state: LockedStock = { units: new Map(), balances: new Map(), valuations: new Map() }

      for (const itemId of [...new Set(plan.itemIds)].toSorted()) {
        const item = (
          await tx
            .select({ unitOfMeasure: items.unitOfMeasure })
            .from(items)
            .where(and(eq(items.tenantId, plan.tenantId), eq(items.id, itemId)))
        )[0]

        if (item === undefined) return { missingItemId: itemId }
        state.units.set(itemId, item.unitOfMeasure)

        await tx
          .insert(itemValuations)
          .values({ tenantId: plan.tenantId, legalEntityId, itemId })
          .onConflictDoNothing()

        const valuation = (
          await tx
            .select({ quantity: itemValuations.quantity, value: itemValuations.value })
            .from(itemValuations)
            .where(
              and(
                eq(itemValuations.tenantId, plan.tenantId),
                eq(itemValuations.legalEntityId, legalEntityId),
                eq(itemValuations.itemId, itemId),
              ),
            )
            .for("update")
        )[0]!

        state.valuations.set(itemId, {
          quantity: BigInt(valuation.quantity),
          value: requireExactMajorToMinor(valuation.value, 2),
        })

        const balance = (
          await tx
            .select(quantitiesOf(stockBalances))
            .from(stockBalances)
            .where(
              and(
                eq(stockBalances.tenantId, plan.tenantId),
                eq(stockBalances.warehouseId, plan.warehouseId),
                eq(stockBalances.itemId, itemId),
              ),
            )
            .for("update")
        )[0]

        state.balances.set(
          itemId,
          balance === undefined ? { onHand: 0n, reserved: 0n } : balanceOf(balance),
        )
      }

      return { state }
    }, "inventory.valuation.lock")

  /** Writes one valued line: balance, movement, valuation, and its valuation entry. */
  const writeLine = async (
    tx: DrizzleTransaction,
    plan: Movement,
    legalEntityId: string,
    line: ValuedLine,
    unitOfMeasure: string,
    journalEntryId: string | null,
    { secondOfItem = false, condition }: WrittenAs = {},
  ) => {
    const change = balanceChange(stockBalances, line.quantity.toString(), condition)

    if (line.quantity > 0n) {
      await tx
        .insert(stockBalances)
        .values({
          tenantId: plan.tenantId,
          warehouseId: plan.warehouseId,
          itemId: line.itemId,
          ...firstBalance(line.quantity.toString(), condition),
        })
        .onConflictDoUpdate({
          target: [stockBalances.tenantId, stockBalances.warehouseId, stockBalances.itemId],
          set: change,
        })
    } else {
      // The balance row exists and is locked: availability was checked against it.
      await tx
        .update(stockBalances)
        .set(change)
        .where(
          and(
            eq(stockBalances.tenantId, plan.tenantId),
            eq(stockBalances.warehouseId, plan.warehouseId),
            eq(stockBalances.itemId, line.itemId),
          ),
        )
    }

    const movement = (
      await tx
        .insert(movements)
        .values({
          tenantId: plan.tenantId,
          warehouseId: plan.warehouseId,
          itemId: line.itemId,
          quantity: line.quantity.toString(),
          kind: line.quantity > 0n ? "receipt" : "issue",
          condition: condition ?? "available",
          referenceId: plan.source.id,
          unitOfMeasure,
          reason: plan.reason,
          // A gain of an item that also lost stock keeps its own key.
          idempotencyKey: `${plan.source.type}:${plan.source.id}:${line.itemId}${secondOfItem ? ":gain" : ""}`,
        })
        .returning({ id: movements.id })
    )[0]!

    await tx
      .update(itemValuations)
      .set({
        quantity: sql`${itemValuations.quantity} + ${line.quantity.toString()}`,
        value: sql`${itemValuations.value} + ${major(line.value)}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(itemValuations.tenantId, plan.tenantId),
          eq(itemValuations.legalEntityId, legalEntityId),
          eq(itemValuations.itemId, line.itemId),
        ),
      )
    await tx.insert(valuationEntries).values({
      tenantId: plan.tenantId,
      legalEntityId,
      itemId: line.itemId,
      movementId: movement.id,
      quantity: line.quantity.toString(),
      value: major(line.value),
      sourceType: plan.source.type,
      sourceId: plan.source.id,
      journalEntryId,
    })

    return {
      itemId: line.itemId,
      movementId: movement.id,
      quantity: line.quantity.toString(),
      value: major(line.value),
    }
  }

  const loadWarehouseLegalEntity = (plan: Movement) =>
    Effect.gen(function* () {
      const warehouse = (yield* database.query(
        (db) =>
          db
            .select({ legalEntityId: warehouses.legalEntityId })
            .from(warehouses)
            .where(and(eq(warehouses.tenantId, plan.tenantId), eq(warehouses.id, plan.warehouseId)))
            .for("share"),
        "inventory.valuation.warehouse",
      ))[0]

      if (warehouse === undefined) {
        return yield* Effect.fail(
          new InventoryReferenceNotFound({
            tenantId: plan.tenantId,
            warehouseId: plan.warehouseId,
            itemId: plan.itemIds[0]!,
          }),
        )
      }

      yield* plan.require({ id: plan.warehouseId, legalEntityId: warehouse.legalEntityId })

      return warehouse.legalEntityId
    })

  /** Values every changed line against the locked stock, failing on the first that cannot move. */
  /** What the plan moves, expanded under the locks for a count of tracked items. */
  const changesOf = (plan: Plan, state: LockedStock) =>
    Effect.gen(function* () {
      const onHand = new Map(
        [...state.balances].map(([itemId, balance]) => {
          const condition = plan.conditions?.get(itemId)

          return [itemId, condition === undefined ? balance.onHand : heldIn(balance, condition)]
        }),
      )

      const expand = plan.expand

      if (expand === undefined) {
        return { lines: plan.resolve(onHand), identities: undefined }
      }

      const expanded = yield* database.transaction(
        (tx) => expand(tx, onHand),
        "inventory.stock_count.expand",
      )

      if ("problem" in expanded) {
        return yield* Effect.fail(identityFailure(plan.tenantId, expanded.problem))
      }

      return expanded
    })

  const valueAll = (
    plan: Plan,
    legalEntityId: string,
    state: LockedStock,
    lines: ReadonlyArray<PlannedLine>,
  ) =>
    Effect.gen(function* () {
      const valued: ValuedLine[] = []

      for (const line of lines.filter((candidate) => candidate.quantity !== 0n)) {
        const outcome = valueLine(
          line,
          state.balances.get(line.itemId)!,
          state.valuations.get(line.itemId)!,
        )

        const failure = LineValue.$match(outcome, {
          Valued: (value) => {
            valued.push(value.line)

            return undefined
          },
          Unavailable: () => lineFailure("unavailable", plan, legalEntityId, line),
          Unvalued: () => lineFailure("unvalued", plan, legalEntityId, line),
        })

        if (failure !== undefined) return yield* Effect.fail(failure)
      }

      return valued
    })

  /** Holds what may not be used yet, before the transaction shows the goods to anyone. */
  const settleArrivals = (
    plan: Plan,
    legalEntityId: string,
    arrivals: ReadonlyArray<ArrivedStock["lines"][number]>,
  ) =>
    Effect.gen(function* () {
      if (arrivals.length === 0) return

      const { principal, tenantId, warehouseId, source } = plan

      const held =
        plan.arrives === true
          ? yield* checkArrival({
              principal,
              tenantId,
              legalEntityId,
              warehouseId,
              source,
              ...omitUndefined({ supplierPartyId: plan.supplierPartyId }),
              lines: arrivals,
            })
          : []

      yield* database.transaction(async (tx) => {
        const place = { tenantId, warehouseId }
        const changedBy = principal.userAccountId

        const taken = new Set(held.map(({ itemId }) => itemId))

        const waiting =
          plan.inspects === undefined
            ? []
            : arrivals.flatMap(({ itemId }) =>
                taken.has(itemId)
                  ? []
                  : [{ itemId, to: "inspection" as const, reason: plan.inspects!, source }],
              )

        for (const { itemId, to, reason, source: document } of [...held, ...waiting]) {
          const line = arrivals.find((arrived) => arrived.itemId === itemId)

          if (line === undefined) continue
          const units = { ...place, ...line, from: "available" as const, to }

          await writeChange(tx, units, await lockLots(tx, units), {
            reason,
            source: document,
            changedBy,
          })
        }

        for (const { itemId, identity } of arrivals) {
          await keepLotsHeld(tx, { ...place, itemId, identity, changedBy })
        }
      }, "inventory.stock_condition.arrival")
    })

  const move = (plan: Plan) =>
    database
      .withTransaction(
        Effect.gen(function* () {
          const legalEntityId = yield* loadWarehouseLegalEntity(plan)
          const replayed = yield* replay(plan.tenantId, plan.source)

          if (replayed !== undefined) {
            // The source can have moved stock of another warehouse than the one named now.
            yield* plan.require({
              id: replayed.warehouseId,
              legalEntityId: replayed.moved.legalEntityId,
            })

            return replayed.moved
          }

          const locked = yield* lockStock(plan, legalEntityId)

          if (locked.missingItemId !== undefined) {
            return yield* Effect.fail(
              new InventoryReferenceNotFound({
                tenantId: plan.tenantId,
                warehouseId: plan.warehouseId,
                itemId: locked.missingItemId,
              }),
            )
          }

          const state = locked.state!

          const { lines, identities } = yield* changesOf(plan, state)
          const valued = yield* valueAll(plan, legalEntityId, state, lines)

          // A tracked item moves only by identity, checked while its balance is locked.
          const modes = yield* database.transaction(async (tx) => {
            const tracking = await trackingOf(
              tx,
              plan.tenantId,
              valued.map((line) => line.itemId),
            )

            for (const line of valued) {
              const mode = tracking.get(line.itemId) ?? "none"

              const candidate = {
                itemId: line.itemId,
                quantity: line.quantity,
                identity: identityOf(plan, identities, line),
                ...omitUndefined({ condition: plan.conditions?.get(line.itemId) }),
              }

              const problem =
                identityMismatch(line.itemId, mode, line.quantity, candidate.identity) ??
                (await availabilityProblem(tx, plan.tenantId, plan.warehouseId, mode, candidate))

              if (problem !== undefined) return { problem }

              if (await takesClaimed(tx, readClaims, { ...plan, ...candidate })) {
                return { claimed: line }
              }
            }

            return { tracking }
          }, "inventory.tracking.verify")

          if (modes.problem !== undefined) {
            return yield* Effect.fail(identityFailure(plan.tenantId, modes.problem))
          }

          if (modes.claimed !== undefined) {
            return yield* Effect.fail(
              lineFailure("unavailable", plan, legalEntityId, modes.claimed),
            )
          }

          const journalLines = journalFor(valued, plan.gainRole, plan.lossRole)

          const journal =
            journalLines.length === 0
              ? null
              : yield* ledger.postDocumentEntry({
                  principal: plan.principal,
                  tenantId: plan.tenantId,
                  legalEntityId,
                  postingDate: plan.postingDate,
                  reference: `inventory/${plan.source.type}/${plan.source.id}`,
                  description: plan.reason,
                  source: plan.source,
                  lines: journalLines,
                })

          const written = yield* database.transaction(async (tx) => {
            const result: Array<ValuedStockMovement["lines"][number]> = []

            // Shapes and availability were checked above, so the guard may let tracked stock move.
            await tx.execute(sql`select set_config('tumaata.tracked_identity', 'on', true)`)

            await tx.execute(stockDate(plan.postingDate))

            const moved = new Set<string>()

            // A count lists a loss before the gain of the same item, and the sort keeps that order.
            for (const line of valued.toSorted((left, right) =>
              left.itemId.localeCompare(right.itemId),
            )) {
              const unit = state.units.get(line.itemId)!
              const condition = plan.conditions?.get(line.itemId)
              const secondOfItem = moved.has(line.itemId)
              moved.add(line.itemId)

              const movement = await writeLine(
                tx,
                plan,
                legalEntityId,
                line,
                unit,
                journal?.id ?? null,
                { secondOfItem, condition },
              )

              result.push(movement)

              await writeIdentity(tx, {
                tenantId: plan.tenantId,
                warehouseId: plan.warehouseId,
                source: plan.source,
                movementId: movement.movementId,
                tracking: modes.tracking!.get(line.itemId) ?? "none",
                line: {
                  itemId: line.itemId,
                  quantity: line.quantity,
                  identity: identityOf(plan, identities, line),
                  ...omitUndefined({ condition }),
                },
              })
            }

            await tx.execute(stockDate(undefined))

            return result
          }, "inventory.valuation.write")

          yield* settleArrivals(plan, legalEntityId, arrivalsOf(plan, valued, identities))

          return {
            legalEntityId,
            source: plan.source,
            lines: written,
            journalEntryId: journal?.id ?? null,
          } satisfies ValuedStockMovement
        }),
        "inventory.valuation.move",
      )
      .pipe(refuseClosedDay(plan.tenantId))

  const registerProductItem = Effect.fn("StockKeepingService.registerProductItem")(function* (
    input: Schema.Codec.Encoded<typeof RegisterProductItemInput>,
  ) {
    const decoded = yield* authorized(
      RegisterProductItemInput,
      InventoryCapabilities.itemCreate,
    )(input)

    const product = yield* productService.getProduct(decoded)

    if (product.type !== "stockable") {
      return yield* Effect.fail(
        new StockNotStockable({ tenantId: decoded.tenantId, productId: decoded.productId }),
      )
    }

    const rows = yield* database.query(
      (db) =>
        db
          .insert(items)
          .values({
            id: product.id,
            tenantId: product.tenantId,
            sku: product.code,
            name: product.name,
            unitOfMeasure: product.unitOfMeasure,
            tracking: decoded.tracking ?? "none",
          })
          .onConflictDoNothing({ target: items.id })
          .returning(),
      "inventory.item.register_product",
    )

    const row =
      rows[0] ??
      (yield* database.query(
        (db) =>
          db
            .select()
            .from(items)
            .where(and(eq(items.tenantId, decoded.tenantId), eq(items.id, product.id))),
        "inventory.item.get",
      ))[0]!

    return {
      id: row.id,
      tenantId: row.tenantId,
      sku: row.sku,
      name: row.name,
      unitOfMeasure: row.unitOfMeasure,
    }
  })

  const setItemTracking = Effect.fn("StockKeepingService.setItemTracking")(function* (
    input: Schema.Codec.Encoded<typeof SetItemTrackingInput>,
  ) {
    const decoded = yield* authorized(SetItemTrackingInput, InventoryCapabilities.itemCreate)(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const item = (yield* database.query(
          (db) =>
            db
              .select({ id: items.id })
              .from(items)
              .where(and(eq(items.tenantId, decoded.tenantId), eq(items.id, decoded.itemId)))
              .for("update"),
          "inventory.item.lock",
        ))[0]

        if (item === undefined) {
          return yield* Effect.fail(
            new InventoryReferenceNotFound({
              tenantId: decoded.tenantId,
              warehouseId: decoded.itemId,
              itemId: decoded.itemId,
            }),
          )
        }

        // A mode that is already set is not a change; otherwise stock or history locks it.
        const used = yield* database.query(
          (db) =>
            db
              .select({ id: movements.id })
              .from(movements)
              .where(
                and(eq(movements.tenantId, decoded.tenantId), eq(movements.itemId, decoded.itemId)),
              )
              .limit(1),
          "inventory.item.movements",
        )

        const held = yield* database.query(
          (db) =>
            db
              .select({ onHand: stockBalances.onHand })
              .from(stockBalances)
              .where(
                and(
                  eq(stockBalances.tenantId, decoded.tenantId),
                  eq(stockBalances.itemId, decoded.itemId),
                  gt(stockBalances.onHand, "0"),
                ),
              )
              .limit(1),
          "inventory.item.stock",
        )

        const current = (yield* database.query(
          (db) =>
            db
              .select({ tracking: items.tracking })
              .from(items)
              .where(and(eq(items.tenantId, decoded.tenantId), eq(items.id, decoded.itemId))),
          "inventory.item.tracking",
        ))[0]!.tracking

        if (current !== decoded.tracking && (used.length > 0 || held.length > 0)) {
          return yield* Effect.fail(
            new ItemTrackingLocked({ tenantId: decoded.tenantId, itemId: decoded.itemId }),
          )
        }

        yield* database.query(
          (db) =>
            db
              .update(items)
              .set({ tracking: decoded.tracking, updatedAt: new Date() })
              .where(and(eq(items.tenantId, decoded.tenantId), eq(items.id, decoded.itemId))),
          "inventory.item.set_tracking",
        )

        return { itemId: decoded.itemId, tracking: decoded.tracking }
      }),
      "inventory.item.set_tracking.atomic",
    )
  })

  const lookupSerial = Effect.fn("StockKeepingService.lookupSerial")(function* (
    input: Schema.Codec.Encoded<typeof LookupSerialInput>,
  ) {
    const { decoded, within } = yield* reaching(
      LookupSerialInput,
      InventoryCapabilities.stockRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            unit: serialUnits,
            sku: items.sku,
            itemName: items.name,
            warehouseName: warehouses.name,
            assignment: {
              id: identityAssignments.id,
              number: identityAssignments.number,
              assignedAt: identityAssignments.createdAt,
              replaces: sql<unknown>`(select line.replaces from ${identityAssignmentLines} line
                where line.tenant_id = ${serialUnits.tenantId}
                  and line.assignment_id = ${serialUnits.receivedSourceId}
                  and line.identity -> 'serials' ? ${serialUnits.serial} limit 1)`,
            },
          })
          .from(serialUnits)
          .leftJoin(
            identityAssignments,
            and(
              eq(serialUnits.receivedSourceType, ASSIGNMENT_SOURCE_TYPE),
              eq(identityAssignments.tenantId, serialUnits.tenantId),
              eq(identityAssignments.id, serialUnits.receivedSourceId),
            ),
          )
          .innerJoin(
            items,
            and(eq(items.tenantId, serialUnits.tenantId), eq(items.id, serialUnits.itemId)),
          )
          // A unit that left has no warehouse.
          .leftJoin(
            warehouses,
            and(
              eq(warehouses.tenantId, serialUnits.tenantId),
              eq(warehouses.id, serialUnits.warehouseId),
            ),
          )
          .where(
            // A unit that left belongs to no warehouse, so to no legal entity.
            and(
              eq(serialUnits.tenantId, decoded.tenantId),
              eq(serialUnits.serial, decoded.serial),
              within(warehouses),
            ),
          )
          .orderBy(asc(serialUnits.itemId)),
      "inventory.serial.lookup",
    )

    return rows.map(({ unit: row, assignment, ...names }): SerialRecord => ({
      ...names,
      id: row.id,
      itemId: row.itemId,
      serial: row.serial,
      status: row.status,
      condition: row.condition,
      warehouseId: row.warehouseId,
      receivedBy: { type: row.receivedSourceType, id: row.receivedSourceId },
      issuedBy: issuerOf(row),
      issuedAt: row.issuedAt?.toISOString() ?? null,
      knownFrom:
        assignment === null
          ? null
          : {
              assignmentId: assignment.id,
              number: assignment.number,
              assignedAt: assignment.assignedAt.toISOString(),
              // SAFETY: the column is written only from a validated StockIdentity.
              replaces: assignment.replaces as StockIdentity | null,
            },
    }))
  })

  // SAFETY: the check on `lot_holds` leaves only the two unusable conditions.
  const heldCondition = sql<"inspection" | "blocked" | null>`(select hold.condition
    from ${lotHolds} hold where hold.tenant_id = ${lots.tenantId} and hold.lot_id = ${lots.id}
      and hold.ended_at is null)`

  const listLots = Effect.fn("StockKeepingService.listLots")(function* (
    input: Schema.Codec.Encoded<typeof ListLotsInput>,
  ) {
    const { decoded, within, wholeTenant, require } = yield* reaching(
      ListLotsInput,
      InventoryCapabilities.stockRead,
    )(input)

    const {
      businessDate,
      expiry,
      itemId,
      retestBy,
      supplierLot,
      warehouseId,
      tenantId,
      limit = 100,
    } = decoded

    // One warehouse of another legal entity is refused, not shown as empty (ADR-0187 decision 9).
    if (warehouseId !== undefined && !wholeTenant) {
      const [warehouse] = yield* database.query(
        (db) =>
          db
            .select({ id: warehouses.id, legalEntityId: warehouses.legalEntityId })
            .from(warehouses)
            .where(and(eq(warehouses.tenantId, tenantId), eq(warehouses.id, warehouseId))),
        "inventory.lot.warehouse",
      )

      yield* require(warehouse)
    }

    // The expiry date itself is still in date (INV-TRK-6).
    const inExpiry =
      expiry === undefined || businessDate === undefined
        ? undefined
        : expiry === "expired"
          ? lt(lots.expiryDate, businessDate)
          : and(
              gte(lots.expiryDate, businessDate),
              lte(lots.expiryDate, sql`${businessDate}::date + ${expiringWithinDays}::int`),
            )

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            lotId: lots.id,
            code: lots.code,
            itemId: items.id,
            sku: items.sku,
            itemName: items.name,
            unitOfMeasure: items.unitOfMeasure,
            warehouseId: warehouses.id,
            warehouseName: warehouses.name,
            ...quantitiesOf(lotBalances),
            ...factsOfLot,
            heldIn: heldCondition,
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
              within(warehouses),
              gt(lotBalances.onHand, "0"),
              itemId === undefined ? undefined : eq(lots.itemId, itemId),
              retestBy === undefined ? undefined : lte(lots.retestOn, retestBy),
              supplierLot === undefined ? undefined : eq(lots.supplierLot, supplierLot),
              warehouseId === undefined ? undefined : eq(lotBalances.warehouseId, warehouseId),
              inExpiry,
            ),
          )
          // Ascending puts a lot without an expiry last.
          .orderBy(asc(lots.expiryDate), asc(lots.code), asc(lots.id), asc(warehouses.id))
          .limit(limit + 1),
      "inventory.lot.list",
    )

    return { lots: rows.slice(0, limit), more: rows.length > limit } satisfies LotStockPage
  })

  const receiveValued = Effect.fn("StockKeepingService.receiveValued")(function* (
    input: Schema.Codec.Encoded<typeof ReceiveValuedStockInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ReceiveValuedStockInput,
      InventoryCapabilities.stockReceive,
    )(input)

    const joined = joinLines(decoded.lines)

    return yield* move({
      ...decoded,
      require,
      reason: `receipt ${decoded.source.type}`,
      gainRole: decoded.counterRole,
      lossRole: decoded.counterRole,
      itemIds: joined.map((item) => item.itemId),
      identities: new Map(joined.map((item) => [item.itemId, item.identity])),
      arrives: true,
      resolve: () =>
        joined.map(({ itemId, quantity, lines }) => ({
          itemId,
          quantity,
          receiptValue: lines.reduce(
            (sum, line) => sum + BigInt(line.quantity) * minor(line.unitCost),
            0n,
          ),
        })),
    })
  })

  const issueValued = Effect.fn("StockKeepingService.issueValued")(function* (
    input: Schema.Codec.Encoded<typeof IssueValuedStockInput>,
  ) {
    const { decoded, require } = yield* reaching(
      IssueValuedStockInput,
      InventoryCapabilities.stockIssue,
    )(input)

    const deliveredOn = decoded.deliveredOn

    // A delivery refuses a lot that expired or had to be tested again before its date, before
    // anything is written (ADR-0140, ADR-0226).
    if (deliveredOn !== undefined) {
      const outdated = yield* database.transaction(async (tx) => {
        for (const { itemId, identity } of decoded.lines) {
          const failure = await outdatedLot(tx, decoded.tenantId, itemId, identity, deliveredOn)

          if (failure !== undefined) return failure
        }

        return undefined
      }, "inventory.lot.outdated")

      if (outdated !== undefined) return yield* Effect.fail(outdated)
    }

    const joined = joinLines(decoded.lines)

    return yield* move({
      ...decoded,
      require,
      reason: `issue ${decoded.source.type}`,
      gainRole: decoded.counterRole,
      lossRole: decoded.counterRole,
      itemIds: joined.map((item) => item.itemId),
      identities: new Map(joined.map((item) => [item.itemId, item.identity])),
      conditions: new Map(
        decoded.lines.flatMap(({ itemId, condition }) =>
          condition === undefined ? [] : [[itemId, condition] as const],
        ),
      ),
      resolve: () =>
        joined.map(({ itemId, quantity, lines }) => ({
          itemId,
          quantity: -quantity,
          ...omitUndefined({
            condition: lines[0]!.condition,
            issueValue: lines.reduce<bigint | undefined>(
              (sum, { unitCost, quantity: units }) =>
                sum === undefined || unitCost === undefined
                  ? undefined
                  : sum + minor(unitCost) * BigInt(units),
              0n,
            ),
          }),
        })),
    })
  })

  const issuedBy = makeIssueReader(database)

  const receiveReturned = Effect.fn("StockKeepingService.receiveReturned")(function* (
    input: Schema.Codec.Encoded<typeof ReceiveReturnedStockInput>,
  ) {
    const { decoded, require } = yield* reaching(
      ReceiveReturnedStockInput,
      InventoryCapabilities.stockReceive,
    )(input)

    const { tenantId, issue } = decoded

    const lines = joinLines(decoded.lines).map(({ itemId, quantity, identity, lines: own }) => ({
      itemId,
      quantity: String(quantity),
      returnedBefore: own[0]!.returnedBefore,
      ...omitUndefined({ identity }),
    }))

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const recorded = yield* replay(tenantId, decoded.source)

        const values =
          recorded === undefined ? yield* issuedBy.returnValues(tenantId, issue, lines) : undefined

        const moved = yield* move({
          ...decoded,
          require,
          reason: `return ${decoded.source.type}`,
          gainRole: "cost_of_goods_sold",
          lossRole: "cost_of_goods_sold",
          itemIds: lines.map((line) => line.itemId),
          identities: new Map(lines.map((line) => [line.itemId, line.identity])),
          arrives: true,
          inspects: "Returned by a customer",
          resolve: () =>
            lines.map((line) => ({
              itemId: line.itemId,
              quantity: BigInt(line.quantity),
              receiptValue: values?.byItem.get(line.itemId) ?? 0n,
            })),
        })

        if (values !== undefined && values.legalEntityId !== moved.legalEntityId) {
          return yield* Effect.fail(
            new ReturnedStockNotIssued({
              tenantId,
              itemId: lines[0]!.itemId,
              reason: "another legal entity issued it",
            }),
          )
        }

        return moved
      }),
      "inventory.returned.receive",
    )
  })

  const countStock = Effect.fn("StockKeepingService.countStock")(function* (
    input: Schema.Codec.Encoded<typeof CountStockInput>,
  ) {
    const { decoded, require } = yield* reaching(
      CountStockInput,
      InventoryCapabilities.stockCount,
    )(input)

    return yield* move({
      require,
      principal: decoded.principal,
      tenantId: decoded.tenantId,
      warehouseId: decoded.warehouseId,
      postingDate: decoded.postingDate,
      source: { type: "inventory.stock_count", id: decoded.countId },
      reason: "stock count",
      gainRole: "inventory_adjustment",
      lossRole: "inventory_adjustment",
      itemIds: decoded.lines.map((line) => line.itemId),
      conditions: new Map(
        decoded.lines.flatMap(({ itemId, condition }) =>
          condition === undefined ? [] : [[itemId, condition] as const],
        ),
      ),
      resolve: () => [],
      expand: (tx, onHand) => countChanges(tx, decoded, onHand),
    })
  })

  /** The recorded opening load of a document, with the warehouse it was loaded into. */
  const recordedOpening = (tenantId: string, openingId: string) =>
    database.query(
      (db) =>
        db
          .select({
            warehouseId: openingStockPositions.warehouseId,
            cutoffDate: openingStockPositions.cutoffDate,
            itemId: openingStockPositions.itemId,
            movementId: openingStockPositions.movementId,
            quantity: openingStockPositions.quantity,
            sourceValue: openingStockPositions.sourceValue,
            value: valuationEntries.value,
            journalEntryId: valuationEntries.journalEntryId,
          })
          .from(valuationEntries)
          .innerJoin(
            openingStockPositions,
            and(
              eq(openingStockPositions.tenantId, valuationEntries.tenantId),
              eq(openingStockPositions.movementId, valuationEntries.movementId),
            ),
          )
          .where(
            and(
              eq(valuationEntries.tenantId, tenantId),
              eq(valuationEntries.sourceType, OPENING_SOURCE_TYPE),
              eq(valuationEntries.sourceId, openingId),
            ),
          )
          .orderBy(asc(valuationEntries.itemId)),
      "inventory.opening_stock.recorded",
    )

  /** Posts the opening journal at the cutoff; null when the stock carries no value. */
  const postOpeningJournal = (
    decoded: Schema.Schema.Type<typeof OpeningStockInput>,
    legalEntityId: string,
    rows: ReadonlyArray<OpeningRow>,
  ) => {
    const lines = openingJournalFor(rows)

    return lines.length === 0
      ? Effect.succeed(null)
      : ledger
          .postDocumentEntry({
            principal: decoded.principal,
            tenantId: decoded.tenantId,
            legalEntityId,
            postingDate: decoded.cutoffDate,
            reference: `inventory/${OPENING_SOURCE_TYPE}/${decoded.openingId}`,
            description: decoded.revaluation?.name ?? "opening stock",
            source: { type: OPENING_SOURCE_TYPE, id: decoded.openingId },
            lines,
          })
          .pipe(Effect.map((entry) => entry.id))
  }

  const loadOpeningStock = Effect.fn("StockKeepingService.loadOpeningStock")(function* (
    input: Schema.Codec.Encoded<typeof OpeningStockInput>,
  ) {
    const { decoded, require } = yield* reachingEntity(
      OpeningStockInput,
      InventoryCapabilities.openingStockLoad,
    )(input)

    const rejection = openingRejection(decoded.tenantId, decoded.lines)

    if (rejection !== undefined) return yield* Effect.fail(rejection)

    const requested = requestedOpeningRows(decoded.lines).map((row) => ({
      ...row,
      movementId: "",
    }))

    const movement: Movement = {
      tenantId: decoded.tenantId,
      warehouseId: decoded.warehouseId,
      source: { type: OPENING_SOURCE_TYPE, id: decoded.openingId },
      reason: "opening stock",
      require: ({ legalEntityId }) => require(legalEntityId),
      itemIds: requested.map((row) => row.itemId),
    }

    return yield* database
      .withTransaction(
        Effect.gen(function* () {
          const legalEntityId = yield* loadWarehouseLegalEntity(movement)

          // Locking the valuation rows first serializes two loads of one item, so the reads below
          // see whatever the other load committed.
          const locked = yield* lockStock(movement, legalEntityId)

          if (locked.missingItemId !== undefined) {
            return yield* Effect.fail(
              new InventoryReferenceNotFound({
                tenantId: decoded.tenantId,
                warehouseId: decoded.warehouseId,
                itemId: locked.missingItemId,
              }),
            )
          }

          const recorded = yield* recordedOpening(decoded.tenantId, decoded.openingId)

          if (recorded.length > 0) {
            const rows = recorded.map((row) => ({
              itemId: row.itemId,
              movementId: row.movementId,
              quantity: BigInt(row.quantity),
              sourceValue: requireExactMajorToMinor(row.sourceValue, 2),
              value: requireExactMajorToMinor(row.value ?? "0", 2),
            }))

            const recordedIdentities = yield* database.transaction(
              (tx) =>
                recordedIdentityKeys(
                  tx,
                  decoded.tenantId,
                  movement.source,
                  new Map(recorded.map((row) => [row.movementId, row.itemId])),
                ),
              "inventory.opening_stock.identity",
            )

            // Lots and serials are part of the bundle: a retry must name the same ones.
            const sameIdentity = decoded.lines.every(
              (line) => identityKey(line.identity) === (recordedIdentities.get(line.itemId) ?? ""),
            )

            // A document is one approved bundle: a retry repeats it, and a changed one is a conflict.
            return sameIdentity &&
              sameOpeningBundle(
                {
                  warehouseId: recorded[0]!.warehouseId,
                  cutoffDate: recorded[0]!.cutoffDate,
                  rows,
                },
                {
                  warehouseId: decoded.warehouseId,
                  cutoffDate: decoded.cutoffDate,
                  rows: requested,
                },
              )
              ? toOpeningLoad(legalEntityId, decoded, rows, recorded[0]!.journalEntryId)
              : yield* Effect.fail(
                  new OpeningStockConflict({
                    tenantId: decoded.tenantId,
                    openingId: decoded.openingId,
                  }),
                )
          }

          const opened = (yield* database.query(
            (db) =>
              db
                .select({ itemId: openingStockPositions.itemId })
                .from(openingStockPositions)
                .where(
                  and(
                    eq(openingStockPositions.tenantId, decoded.tenantId),
                    eq(openingStockPositions.warehouseId, decoded.warehouseId),
                    inArray(openingStockPositions.itemId, movement.itemIds),
                  ),
                )
                .limit(1),
            "inventory.opening_stock.opened",
          ))[0]

          if (opened !== undefined) {
            return yield* Effect.fail(
              new OpeningStockAlreadyLoaded({
                tenantId: decoded.tenantId,
                warehouseId: decoded.warehouseId,
                itemId: opened.itemId,
              }),
            )
          }

          const state = locked.state!
          const revaluation = decoded.revaluation

          // A tracked item is carried only by its lots or serials, checked before anything is posted.
          const modes = yield* database.transaction(async (tx) => {
            const tracking = await trackingOf(tx, decoded.tenantId, movement.itemIds)

            for (const request of requested) {
              const mode = tracking.get(request.itemId) ?? "none"

              const candidate = {
                itemId: request.itemId,
                quantity: request.quantity,
                identity: decoded.lines.find((line) => line.itemId === request.itemId)?.identity,
              }

              const problem =
                identityMismatch(request.itemId, mode, request.quantity, candidate.identity) ??
                (await availabilityProblem(
                  tx,
                  decoded.tenantId,
                  decoded.warehouseId,
                  mode,
                  candidate,
                ))

              if (problem !== undefined) return { problem }
            }

            return { tracking }
          }, "inventory.opening_stock.tracking")

          if (modes.problem !== undefined) {
            return yield* Effect.fail(identityFailure(decoded.tenantId, modes.problem))
          }

          // The journal joins this transaction, so a later failure rolls back the posting too, and
          // a retry that finds the recorded load never reaches this point to post again.
          const journalEntryId = yield* postOpeningJournal(decoded, legalEntityId, requested)

          const rows = yield* database.transaction(async (tx) => {
            const written: OpeningRow[] = []

            await tx.execute(stockDate(decoded.cutoffDate))

            // Shapes and availability were checked above, so the guard may let tracked stock in.
            await tx.execute(sql`select set_config('tumaata.tracked_identity', 'on', true)`)

            // The receipt value is the value held, so the valuation entry stays one receipt per line.
            for (const request of requested) {
              const stated = decoded.lines.find((line) => line.itemId === request.itemId)!

              const result = await writeLine(
                tx,
                movement,
                legalEntityId,
                { itemId: request.itemId, quantity: request.quantity, value: request.value },
                state.units.get(request.itemId)!,
                journalEntryId,
              )

              await tx.insert(openingStockPositions).values({
                tenantId: decoded.tenantId,
                warehouseId: decoded.warehouseId,
                itemId: request.itemId,
                movementId: result.movementId,
                cutoffDate: decoded.cutoffDate,
                quantity: request.quantity.toString(),
                sourceValue: major(request.sourceValue),
                adjustment: major(request.value - request.sourceValue),
                // Only a line the owner revalued carries the approval.
                ...approvalColumns(
                  stated.movingAverageValue === undefined ? undefined : revaluation,
                ),
              })

              await writeIdentity(tx, {
                tenantId: decoded.tenantId,
                warehouseId: decoded.warehouseId,
                source: movement.source,
                movementId: result.movementId,
                tracking: modes.tracking!.get(request.itemId) ?? "none",
                line: {
                  itemId: request.itemId,
                  quantity: request.quantity,
                  identity: stated.identity,
                },
              })
              await keepLotsHeld(tx, {
                tenantId: decoded.tenantId,
                warehouseId: decoded.warehouseId,
                itemId: request.itemId,
                identity: stated.identity,
                changedBy: decoded.principal.userAccountId,
              })
              written.push({ ...request, movementId: result.movementId })
            }

            await tx.execute(stockDate(undefined))

            return written
          }, "inventory.opening_stock.write")

          return toOpeningLoad(legalEntityId, decoded, rows, journalEntryId)
        }),
        "inventory.opening_stock.load",
      )
      .pipe(refuseClosedDay(decoded.tenantId))
  })

  const valuation = Effect.fn("StockKeepingService.valuation")(function* (
    input: Schema.Codec.Encoded<typeof ValuationReportInput>,
  ) {
    const decoded = yield* legalEntityCommand(authorization)(
      ValuationReportInput,
      InventoryCapabilities.valuationRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            itemId: itemValuations.itemId,
            quantity: itemValuations.quantity,
            value: itemValuations.value,
          })
          .from(itemValuations)
          .where(
            and(
              eq(itemValuations.tenantId, decoded.tenantId),
              eq(itemValuations.legalEntityId, decoded.legalEntityId),
              or(gt(itemValuations.quantity, "0"), gt(itemValuations.value, "0")),
            ),
          )
          .orderBy(asc(itemValuations.itemId)),
      "inventory.valuation.report",
    )

    const normalized = rows.map((row) => ({
      itemId: row.itemId,
      quantity: row.quantity,
      value: major(requireExactMajorToMinor(row.value, 2)),
    }))

    return {
      legalEntityId: decoded.legalEntityId,
      rows: normalized,
      totalValue: major(normalized.reduce((sum, row) => sum + minor(row.value), 0n)),
    }
  })

  return {
    registerProductItem,
    setItemTracking,
    lookupSerial,
    findSerials: makeFindSerials(database, authorization),
    listLots,
    proposeLots: makeLotProposal(database, authorization),
    traceLot: makeLotTrace(database, authorization),
    correctLot: makeCorrectLot(database, authorization),
    lotsNearDate: makeLotsNearDate(database, authorization),
    receiveValued,
    issueValued,
    receiveReturned,
    countStock,
    checkOpeningStock: makeOpeningStockCheck(database, authorization),
    loadOpeningStock,
    valuation,
  } satisfies StockKeepingService
})

export const StockKeepingLive = Layer.effect(StockKeepingService, makeStockKeepingService)
