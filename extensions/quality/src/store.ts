import { and, asc, desc, eq, inArray, ne } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  type DatabaseService,
  type DrizzleDatabase,
  omitUndefined,
} from "../../../framework/foundation/mod.ts"
import type { NumberingService } from "../../../framework/modules/numbering/mod.ts"
import {
  inspectionDecisionParts,
  inspectionDecisions,
  inspectionRules,
  inspections,
} from "../db/schema.ts"
import { Inspection, InspectionRule } from "./contract.ts"

import { type InspectionLevel, sampleAt } from "./sampling.ts"

/** The document type of an inspection, in numbering and as the source of a change of stock. */
export const INSPECTION_TYPE = "quality.inspection"

type InspectionRow = typeof inspections.$inferSelect

const storedRule = Schema.decodeUnknownSync(InspectionRule)

export const toRule = (row: typeof inspectionRules.$inferSelect): InspectionRule =>
  storedRule({
    itemId: row.itemId,
    onReceipt: row.onReceipt,
    secondRelease: row.secondRelease,
    characteristics: row.characteristics,
    sampling: row.sampling,
    supplierLevels: row.supplierLevels,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  })

const storedInspection = Schema.decodeUnknownSync(Inspection)

type NewInspection = {
  readonly id: string
  readonly tenantId: string
  readonly legalEntityId: string
  readonly warehouseId: string
  readonly itemId: string
  readonly quantity: string
  readonly identity?: unknown
  readonly source?: { readonly type: string; readonly id: string } | undefined
  readonly reason: string
  readonly openedBy: string
  readonly supplierPartyId?: string | undefined
  /** What the supplier's record asks; without one the item's normal sample applies. */
  readonly level?: InspectionLevel
}

/** Reads and writes inspections; the callers check who may. */
export const makeInspectionStore = (database: DatabaseService, numbering: NumberingService) => {
  const rulesQuery = (db: DrizzleDatabase, tenantId: string, itemIds: ReadonlyArray<string>) =>
    db
      .select()
      .from(inspectionRules)
      .where(
        and(eq(inspectionRules.tenantId, tenantId), inArray(inspectionRules.itemId, [...itemIds])),
      )
      .orderBy(asc(inspectionRules.itemId))

  const byItem = (rows: ReadonlyArray<typeof inspectionRules.$inferSelect>) =>
    new Map(rows.map((row) => [row.itemId, toRule(row)]))

  const rulesOf = (tenantId: string, itemIds: ReadonlyArray<string>) =>
    database
      .query((db) => rulesQuery(db, tenantId, itemIds), "quality.rule.of_items")
      .pipe(Effect.map(byItem))

  /** The rules of items that arrive, held in the order of the items until the receipt is stored. */
  const lockRulesOf = (tenantId: string, itemIds: ReadonlyArray<string>) =>
    database
      .query((db) => rulesQuery(db, tenantId, itemIds).for("update"), "quality.rule.lock_of_items")
      .pipe(Effect.map(byItem))

  const withDecisions = Effect.fnUntraced(function* (rows: ReadonlyArray<InspectionRow>) {
    if (rows.length === 0) return []

    const { tenantId } = rows[0]!

    const decisions = yield* database.query(
      (db) =>
        db
          .select()
          .from(inspectionDecisions)
          .where(
            and(
              eq(inspectionDecisions.tenantId, tenantId),
              inArray(
                inspectionDecisions.inspectionId,
                rows.map(({ id }) => id),
              ),
            ),
          )
          .orderBy(desc(inspectionDecisions.decidedAt), desc(inspectionDecisions.id)),
      "quality.inspection.decisions",
    )

    const parts =
      decisions.length === 0
        ? []
        : yield* database.query(
            (db) =>
              db
                .select()
                .from(inspectionDecisionParts)
                .where(
                  and(
                    eq(inspectionDecisionParts.tenantId, tenantId),
                    inArray(
                      inspectionDecisionParts.decisionId,
                      decisions.map(({ id }) => id),
                    ),
                  ),
                )
                .orderBy(asc(inspectionDecisionParts.position)),
            "quality.inspection.parts",
          )

    const partsOf = Map.groupBy(parts, ({ decisionId }) => decisionId)
    const decisionsOf = Map.groupBy(decisions, ({ inspectionId }) => inspectionId)

    return rows.map((row) =>
      storedInspection({
        ...row,
        source: row.sourceType === null ? null : { type: row.sourceType, id: row.sourceId },
        openedAt: row.createdAt.toISOString(),
        decisions: (decisionsOf.get(row.id) ?? []).map((decision) => ({
          ...decision,
          decidedAt: decision.decidedAt.toISOString(),
          appliedAt: decision.appliedAt?.toISOString() ?? null,
          parts: partsOf.get(decision.id) ?? [],
        })),
      }),
    )
  })

  const one = (rows: ReadonlyArray<InspectionRow>) =>
    withDecisions(rows).pipe(Effect.map(([inspection]) => inspection))

  const byId = (tenantId: string, inspectionId: string) =>
    and(eq(inspections.tenantId, tenantId), eq(inspections.id, inspectionId))

  const find = (tenantId: string, inspectionId: string) =>
    database
      .query(
        (db) => db.select().from(inspections).where(byId(tenantId, inspectionId)),
        "quality.inspection.find",
      )
      .pipe(Effect.flatMap(one))

  /** The inspection as it is now, locked against another decision. */
  const lock = (tenantId: string, inspectionId: string) =>
    database
      .query(
        (db) => db.select().from(inspections).where(byId(tenantId, inspectionId)).for("update"),
        "quality.inspection.lock",
      )
      .pipe(Effect.flatMap(one))

  /** Opens an inspection with the item's rule as it is now, or gives the one with this id. */
  const create = Effect.fnUntraced(function* (input: NewInspection, rule?: InspectionRule) {
    const { tenantId, legalEntityId, id, source } = input
    const existing = yield* lock(tenantId, id)

    if (existing !== undefined) return existing

    const level = input.level ?? "normal"
    const sample = rule === undefined ? undefined : sampleAt(level, rule, input.quantity)

    const { number } = yield* numbering
      .allocate({
        tenantId,
        scopeId: legalEntityId,
        documentType: INSPECTION_TYPE,
        documentId: id,
        documentDate: new Date().toISOString().slice(0, 10),
        prefix: "QI/",
      })
      .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

    const rows = yield* database.query(
      (db) =>
        db
          .insert(inspections)
          .values({
            id,
            tenantId,
            legalEntityId,
            warehouseId: input.warehouseId,
            itemId: input.itemId,
            number,
            quantity: input.quantity,
            reason: input.reason,
            openedBy: input.openedBy,
            level,
            ...sample,
            secondRelease: rule?.secondRelease ?? false,
            characteristics: rule?.characteristics ?? [],
            ...omitUndefined({
              identity: input.identity,
              sourceType: source?.type,
              sourceId: source?.id,
              supplierPartyId: input.supplierPartyId,
            }),
          })
          .returning(),
      "quality.inspection.create",
    )

    return (yield* withDecisions(rows))[0]!
  })

  return { rulesOf, lockRulesOf, withDecisions, find, lock, create }
}

export type InspectionStore = ReturnType<typeof makeInspectionStore>

/** Inspections whose units still wait in `inspection`. */
export const undecided = ne(inspections.status, "decided")
