import { and, desc, eq, gt, isNotNull, max, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import type { DatabaseService } from "../../../framework/foundation/mod.ts"
import { inspectionDecisions, inspections, skippedArrivals } from "../db/schema.ts"

type Pair = { readonly tenantId: string; readonly itemId: string; readonly supplierPartyId: string }

/** The most verdicts a level can depend on. */
const HISTORY = 100

/** What was decided about a supplier's goods. The record is read from the decisions, never kept. */
export const makeSupplierRecords = (database: DatabaseService) => {
  const inspectedFrom = ({ tenantId, itemId, supplierPartyId }: Pair) =>
    and(
      eq(inspections.tenantId, tenantId),
      eq(inspections.itemId, itemId),
      eq(inspections.supplierPartyId, supplierPartyId),
    )

  const appliedDecision = and(
    eq(inspectionDecisions.tenantId, inspections.tenantId),
    eq(inspectionDecisions.inspectionId, inspections.id),
    isNotNull(inspectionDecisions.appliedAt),
  )

  /** Whether each of the last inspections passed, the newest first. */
  const verdicts = (pair: Pair, limit: number) =>
    database
      .query(
        (db) =>
          db
            .select({ passed: inspectionDecisions.passed })
            .from(inspections)
            .innerJoin(inspectionDecisions, appliedDecision)
            .where(inspectedFrom(pair))
            .orderBy(desc(inspectionDecisions.appliedAt), desc(inspectionDecisions.id))
            .limit(limit),
        "quality.supplier.verdicts",
      )
      .pipe(Effect.map((rows) => rows.map(({ passed }) => passed)))

  /** How many arrivals were skipped since goods of the supplier were last inspected. */
  const skippedInARow = (pair: Pair) =>
    database.query(async (db) => {
      const [last] = await db
        .select({ at: max(inspections.createdAt) })
        .from(inspections)
        .where(inspectedFrom(pair))

      const since = last?.at ?? undefined

      return await db.$count(
        skippedArrivals,
        and(
          eq(skippedArrivals.tenantId, pair.tenantId),
          eq(skippedArrivals.itemId, pair.itemId),
          eq(skippedArrivals.supplierPartyId, pair.supplierPartyId),
          since === undefined ? undefined : gt(skippedArrivals.createdAt, since),
        ),
      )
    }, "quality.supplier.skipped")

  const skip = (arrival: typeof skippedArrivals.$inferInsert) =>
    database.query((db) => db.insert(skippedArrivals).values(arrival), "quality.arrival.skip")

  /** The record of each supplier for each item it was inspected for. */
  const list = Effect.fnUntraced(function* (
    tenantId: string,
    of: { readonly itemId?: string; readonly supplierPartyId?: string },
  ) {
    const { itemId, supplierPartyId } = of

    const decided = yield* database.query((db) => {
      const pair = sql`partition by ${inspections.itemId}, ${inspections.supplierPartyId}`

      const ranked = db
        .select({
          itemId: inspections.itemId,
          supplierPartyId: inspections.supplierPartyId,
          passed: inspectionDecisions.passed,
          appliedAt: inspectionDecisions.appliedAt,
          rank: sql<number>`(row_number() over (${pair} order by ${inspectionDecisions.appliedAt} desc, ${inspectionDecisions.id} desc))::integer`.as(
            "rank",
          ),
          inspected: sql<number>`(count(*) over (${pair}))::integer`.as("inspected"),
          passes:
            sql<number>`(count(*) filter (where ${inspectionDecisions.passed}) over (${pair}))::integer`.as(
              "passes",
            ),
        })
        .from(inspections)
        .innerJoin(inspectionDecisions, appliedDecision)
        .where(
          and(
            eq(inspections.tenantId, tenantId),
            isNotNull(inspections.supplierPartyId),
            itemId === undefined ? undefined : eq(inspections.itemId, itemId),
            supplierPartyId === undefined
              ? undefined
              : eq(inspections.supplierPartyId, supplierPartyId),
          ),
        )
        .as("ranked")

      return db
        .select()
        .from(ranked)
        .where(sql`${ranked.rank} <= ${HISTORY}`)
        .orderBy(ranked.itemId, ranked.supplierPartyId, ranked.rank)
    }, "quality.supplier.records")

    const skips = yield* database.query(
      (db) =>
        db
          .select({
            itemId: skippedArrivals.itemId,
            supplierPartyId: skippedArrivals.supplierPartyId,
            skipped: sql<number>`count(*)::integer`,
          })
          .from(skippedArrivals)
          .where(
            and(
              eq(skippedArrivals.tenantId, tenantId),
              itemId === undefined ? undefined : eq(skippedArrivals.itemId, itemId),
              supplierPartyId === undefined
                ? undefined
                : eq(skippedArrivals.supplierPartyId, supplierPartyId),
            ),
          )
          .groupBy(skippedArrivals.itemId, skippedArrivals.supplierPartyId),
      "quality.supplier.skips",
    )

    const key = (row: { readonly itemId: string; readonly supplierPartyId: string | null }) =>
      `${row.itemId}:${row.supplierPartyId}`

    const skippedOf = new Map(skips.map((row) => [key(row), row.skipped]))

    return [...Map.groupBy(decided, key)].map(([pair, rows]) => {
      const newest = rows[0]!

      return {
        itemId: newest.itemId,
        supplierPartyId: newest.supplierPartyId!,
        inspected: newest.inspected,
        passed: newest.passes,
        skipped: skippedOf.get(pair) ?? 0,
        lastDecidedAt: newest.appliedAt!.toISOString(),
        verdicts: rows.map(({ passed }) => passed),
      }
    })
  })

  return { verdicts, skippedInARow, skip, list }
}
