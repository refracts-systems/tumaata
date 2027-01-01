import { and, desc, eq, inArray, type SQL } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  contributeObjects,
  type ObjectEntry,
  type ObjectScope,
  type ObjectSource,
} from "../../../erp/modules/documents/mod.ts"
import { Database, Uuid, wordsMatch } from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  reachingWarehouses,
  scopedCommand,
} from "../../../framework/modules/authorization/mod.ts"
import {
  inspectionDecisions,
  inspections,
  inspectionSearchText,
  recalls,
  recallSearchText,
} from "../db/schema.ts"
import { QualityCapabilities } from "./capabilities.ts"
import { InspectionReleaseSubject } from "./contract.ts"
import { INSPECTION_TYPE } from "./store.ts"

const ScopeInput = Schema.Struct({ principal: Principal, tenantId: Uuid })

const inspectionEntry = (row: typeof inspections.$inferSelect) => ({
  id: row.id,
  number: row.number,
  name: null,
  state: row.status,
  legalEntityId: row.legalEntityId,
  partyId: row.supplierPartyId,
  date: row.createdAt.toISOString().slice(0, 10),
})

const makeQualityObjects = Effect.gen(function* () {
  const authorization = yield* AuthorizationService
  const database = yield* Database
  const reaching = reachingWarehouses(authorization)
  const authorized = scopedCommand(authorization)

  /** The inspections of the warehouses the caller reaches. */
  const visible = Effect.fnUntraced(function* (scope: ObjectScope) {
    const { within } = yield* reaching(ScopeInput, QualityCapabilities.inspectionRead)(scope)

    return and(
      eq(inspections.tenantId, scope.tenantId),
      within({ id: inspections.warehouseId, legalEntityId: inspections.legalEntityId }),
    )
  })

  const readInspections = Effect.fnUntraced(function* (
    scope: ObjectScope,
    limit: number,
    ...conditions: ReadonlyArray<SQL | undefined>
  ) {
    const reached = yield* visible(scope)

    return yield* database.query(
      (db) =>
        db
          .select()
          .from(inspections)
          .where(and(reached, ...conditions))
          .orderBy(desc(inspections.createdAt), desc(inspections.id))
          .limit(limit),
      "quality.inspection.objects",
    )
  })

  const inspectionSource: ObjectSource = {
    type: INSPECTION_TYPE,
    find: (scope, ids) =>
      readInspections(scope, ids.length, inArray(inspections.id, [...ids])).pipe(
        Effect.map((rows) => rows.map(inspectionEntry)),
      ),
    search: ({ legalEntityId, ...scope }, { text, limit }) =>
      readInspections(
        scope,
        limit,
        eq(inspections.legalEntityId, legalEntityId),
        wordsMatch(inspectionSearchText(inspections), text),
      ).pipe(Effect.map((rows) => rows.map(inspectionEntry))),
    about: (scope, { documentIds, limit }) =>
      readInspections(scope, limit, inArray(inspections.sourceId, [...documentIds])).pipe(
        Effect.map((rows) =>
          rows.flatMap((row) =>
            row.sourceId === null ? [] : [{ ...inspectionEntry(row), documentId: row.sourceId }],
          ),
        ),
      ),
  }

  /** What an approval of a release is about: the decision, shown as its inspection. */
  const releaseSource: ObjectSource = {
    type: InspectionReleaseSubject.subjectType,
    find: Effect.fnUntraced(function* (scope, ids) {
      const reached = yield* visible(scope)

      const rows = yield* database.query(
        (db) =>
          db
            .select({ decisionId: inspectionDecisions.id, inspection: inspections })
            .from(inspectionDecisions)
            .innerJoin(
              inspections,
              and(
                eq(inspections.tenantId, inspectionDecisions.tenantId),
                eq(inspections.id, inspectionDecisions.inspectionId),
              ),
            )
            .where(and(reached, inArray(inspectionDecisions.id, [...ids]))),
        "quality.inspection_release.objects",
      )

      return rows.map(({ decisionId, inspection }) => ({
        ...inspectionEntry(inspection),
        id: decisionId,
      }))
    }),
  }

  const readRecalls = Effect.fnUntraced(function* (
    scope: ObjectScope,
    limit: number,
    ...conditions: ReadonlyArray<SQL | undefined>
  ) {
    yield* authorized(ScopeInput, QualityCapabilities.recallRead)(scope)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(recalls)
          .where(and(eq(recalls.tenantId, scope.tenantId), ...conditions))
          .orderBy(desc(recalls.openedAt), desc(recalls.id))
          .limit(limit),
      "quality.recall.objects",
    )

    return rows.map((row): ObjectEntry => ({
      id: row.id,
      number: row.number,
      name: row.reason,
      state: row.closedAt === null ? "open" : "closed",
      legalEntityId: row.legalEntityId,
      partyId: null,
      date: row.openedAt.toISOString().slice(0, 10),
    }))
  })

  const recallSource: ObjectSource = {
    type: "quality.recall",
    find: (scope, ids) => readRecalls(scope, ids.length, inArray(recalls.id, [...ids])),
    search: ({ legalEntityId, ...scope }, { text, limit }) =>
      readRecalls(
        scope,
        limit,
        eq(recalls.legalEntityId, legalEntityId),
        wordsMatch(recallSearchText(recalls), text),
      ),
  }

  return [inspectionSource, releaseSource, recallSource]
})

/** Shows inspections beside the receipts they are about, and both kinds in the search (ADR-0314). */
export const QualityObjectsLive = contributeObjects(makeQualityObjects)
