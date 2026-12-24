import { and, eq, inArray } from "drizzle-orm"
import * as Effect from "effect/Effect"

import {
  lotMovements,
  lots,
  serialUnits,
  valuationEntries,
} from "../../../../db/schema/inventory.ts"
import {
  type DatabaseService,
  type DrizzleTransaction,
  requireSignedMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import { ReturnedStockNotIssued } from "./errors.ts"
import type { StockIdentity } from "./stock-identity.ts"

type Source = { readonly type: string; readonly id: string }

type Line = {
  readonly itemId: string
  readonly quantity: string
  readonly returnedBefore: string
  readonly identity?: StockIdentity
}

/**
 * The cost of the units that come back after `before` others did. Each cumulative cost is rounded
 * once, so the returns of an issue add up to its cost however they are split.
 */
export const returnedCost = (
  issued: { readonly quantity: bigint; readonly value: bigint },
  before: bigint,
  quantity: bigint,
) => {
  const costOf = (units: bigint) =>
    (issued.value * units * 2n + issued.quantity) / (issued.quantity * 2n)

  return costOf(before + quantity) - costOf(before)
}

/** Why the lot or serials of a line are not those that were issued, if they are not. */
const foreignIdentity = async (
  tx: DrizzleTransaction,
  tenantId: string,
  issue: Source,
  movementId: string,
  { itemId, identity }: Line,
) => {
  const serials = identity?.serials ?? []

  if (serials.length > 0) {
    const issued = await tx
      .select({ serial: serialUnits.serial })
      .from(serialUnits)
      .where(
        and(
          eq(serialUnits.tenantId, tenantId),
          eq(serialUnits.itemId, itemId),
          eq(serialUnits.status, "issued"),
          eq(serialUnits.issuedSourceType, issue.type),
          eq(serialUnits.issuedSourceId, issue.id),
          inArray(serialUnits.serial, [...serials]),
        ),
      )

    if (issued.length < serials.length) return "a serial did not leave with this document"
  }

  const given = identity?.lots ?? []

  if (given.length > 0) {
    const issued = new Map(
      (
        await tx
          .select({ code: lots.code, quantity: lotMovements.quantity })
          .from(lotMovements)
          .innerJoin(
            lots,
            and(eq(lots.tenantId, lotMovements.tenantId), eq(lots.id, lotMovements.lotId)),
          )
          .where(and(eq(lotMovements.tenantId, tenantId), eq(lotMovements.movementId, movementId)))
      ).map((row) => [row.code, -BigInt(row.quantity)]),
    )

    if (given.some((lot) => BigInt(lot.quantity) > (issued.get(lot.code) ?? 0n))) {
      return "a lot did not leave with this document in this quantity"
    }
  }

  return undefined
}

/** Reads what a document issued, to take some of it back. */
export const makeIssueReader = (database: DatabaseService) => ({
  /** The cost of each item that comes back, or a failure when the document did not issue it. */
  returnValues: Effect.fn("StockKeeping.returnValues")(function* (
    tenantId: string,
    issue: Source,
    lines: ReadonlyArray<Line>,
  ) {
    const read = yield* database.transaction(async (tx) => {
      const entries = new Map(
        (
          await tx
            .select({
              itemId: valuationEntries.itemId,
              movementId: valuationEntries.movementId,
              legalEntityId: valuationEntries.legalEntityId,
              quantity: valuationEntries.quantity,
              value: valuationEntries.value,
            })
            .from(valuationEntries)
            .where(
              and(
                eq(valuationEntries.tenantId, tenantId),
                eq(valuationEntries.sourceType, issue.type),
                eq(valuationEntries.sourceId, issue.id),
              ),
            )
        ).map((row) => [row.itemId, row]),
      )

      const byItem = new Map<string, bigint>()
      let legalEntityId: string | undefined

      for (const line of lines) {
        const { itemId } = line
        const entry = entries.get(itemId)
        const issued = entry === undefined ? 0n : -BigInt(entry.quantity)
        const before = BigInt(line.returnedBefore)

        if (entry === undefined || before + BigInt(line.quantity) > issued) {
          return { problem: { itemId, reason: "more comes back than this document issued" } }
        }

        const foreign = await foreignIdentity(tx, tenantId, issue, entry.movementId, line)

        if (foreign !== undefined) return { problem: { itemId, reason: foreign } }

        legalEntityId = entry.legalEntityId
        byItem.set(
          itemId,
          returnedCost(
            { quantity: issued, value: -requireSignedMajorToMinor(entry.value, 2) },
            before,
            BigInt(line.quantity),
          ),
        )
      }

      return { byItem, legalEntityId }
    }, "inventory.returned.values")

    return read.problem === undefined
      ? read
      : yield* Effect.fail(new ReturnedStockNotIssued({ tenantId, ...read.problem }))
  }),
})
