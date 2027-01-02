import { and, desc, eq, inArray, isNotNull, isNull, or, type SQL } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { reports, reportSearchText } from "../../../../db/schema/application_reports.ts"
import { Database, wordsMatch } from "../../../../framework/foundation/mod.ts"
import {
  type ApplicationReporter,
  ApplicationReporters,
  ApplicationReportRules,
  AuthorizationService,
  type CapabilityType,
} from "../../../../framework/modules/authorization/mod.ts"
import { contributeObjects, type ObjectScope, type ObjectSource } from "../../documents/mod.ts"
import {
  BusinessFlows,
  contributeSituations,
  type Finding,
  type SituationSource,
} from "../../situations/mod.ts"
import { ApplicationReportsCapabilities } from "./capabilities.ts"
import type { Attention } from "./contract.ts"
import { linkOn } from "./links.ts"

const ReportType = "application_reports.report"

const makeReading = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const reporters = yield* ApplicationReporters
  const rules = yield* ApplicationReportRules

  const typesByRead = Map.groupBy(rules.about.keys(), (type) => rules.about.get(type)!)

  /** A report says something about a thing, so only who may read that thing in its legal entity sees it. */
  const visible = Effect.fnUntraced(function* ({ principal, tenantId }: ObjectScope) {
    const reachOf = (capability: CapabilityType) =>
      authorization.legalEntityReach({ principal, tenantId, capability })

    const within = (reach: "tenant" | ReadonlyArray<string>) =>
      reach === "tenant" ? undefined : inArray(reports.legalEntityId, [...reach])

    const own = within(yield* reachOf(ApplicationReportsCapabilities.reportRead))

    const readable = yield* Effect.forEach(typesByRead, ([capability, types]) =>
      reachOf(capability).pipe(
        Effect.map((reach) => [and(inArray(reports.aboutType, types), within(reach))]),
        Effect.catchTag("AuthorizationDenied", () => Effect.succeed([])),
      ),
    )

    const things = readable.flat()

    // Without this, no condition would stand for everything instead of nothing.
    return things.length === 0 ? null : and(own, or(...things))
  })

  /** What these applications last said, of the kinds that their manifests still declare. */
  const read = Effect.fnUntraced(function* (
    scope: ObjectScope,
    applications: ReadonlyArray<ApplicationReporter>,
    limit: number | undefined,
    ...conditions: ReadonlyArray<SQL | undefined>
  ) {
    if (applications.length === 0) return []

    const seen = yield* visible(scope)

    if (seen === null) return []

    const rows = yield* database.query((db) => {
      const found = db
        .select()
        .from(reports)
        .where(
          and(
            eq(reports.tenantId, scope.tenantId),
            isNull(reports.withdrawnAt),
            or(
              ...applications.map((application) =>
                and(
                  eq(reports.applicationId, application.id),
                  inArray(
                    reports.kind,
                    application.reports.map(({ kind }) => kind),
                  ),
                ),
              ),
            ),
            seen,
            ...conditions,
          ),
        )
        .orderBy(desc(reports.asOf), desc(reports.id))

      return limit === undefined ? found : found.limit(limit)
    }, "application_reports.report.list")

    return rows.map((row) => {
      const application = applications.find(({ id }) => id === row.applicationId)!

      return {
        row,
        application,
        kind: application.reports.find(({ kind }) => kind === row.kind)!,
      }
    })
  })

  return {
    readAll: (scope: ObjectScope, limit: number, ...conditions: ReadonlyArray<SQL | undefined>) =>
      Effect.flatMap(reporters.list(scope.tenantId), (all) =>
        read(scope, all, limit, ...conditions),
      ),
    /** What a removed application asked for, nobody can answer any more. */
    readAsking: (scope: ObjectScope, legalEntityId: string) =>
      Effect.flatMap(reporters.list(scope.tenantId), (all) =>
        read(
          scope,
          all.filter(({ removed }) => !removed),
          undefined,
          eq(reports.legalEntityId, legalEntityId),
          isNotNull(reports.attention),
        ),
      ),
  }
})

type Entry = Effect.Success<ReturnType<Effect.Success<typeof makeReading>["readAll"]>>[number]

const entryOf = ({ row, application, kind }: Entry) => ({
  id: row.id,
  number: row.number,
  name: row.title,
  state: row.state,
  legalEntityId: row.legalEntityId,
  partyId: null,
  date: row.asOf.toISOString().slice(0, 10),
  origin: {
    application: application.name,
    kind: kind.words,
    // An administrator can approve another server later, and then an older link leads nowhere.
    link: application.removed ? null : (linkOn(application.opensAt, row.link) ?? null),
    removed: application.removed,
  },
  documentId: row.aboutId,
})

/** Shows reports beside what they are about, in the search, and by reference (ADR-0314, ADR-0315). */
export const ReportObjectsLive = contributeObjects(
  Effect.map(makeReading, ({ readAll }): ReadonlyArray<ObjectSource> => [
    {
      type: ReportType,
      find: (scope, ids) =>
        Effect.map(readAll(scope, ids.length, inArray(reports.id, [...ids])), (found) =>
          found.map(entryOf),
        ),
      search: ({ legalEntityId, ...scope }, { text, limit }) =>
        Effect.map(
          readAll(
            scope,
            limit,
            eq(reports.legalEntityId, legalEntityId),
            wordsMatch(reportSearchText(reports), text),
          ),
          (found) => found.map(entryOf),
        ),
      about: (scope, { documentIds, limit }) =>
        Effect.map(readAll(scope, limit, inArray(reports.aboutId, [...documentIds])), (found) =>
          found.map(entryOf),
        ),
    },
  ]),
)

/** Every report that asks for somebody is a situation, until it stops asking (ADR-0315). */
export const ReportSituationSourceLive = contributeSituations(
  Effect.map(makeReading, ({ readAsking }): ReadonlyArray<SituationSource> => [
    {
      type: "application_report",
      read: ({ principal, tenantId, legalEntityId }) =>
        Effect.map(
          readAsking({ principal, tenantId }, legalEntityId),
          (found) =>
            new Map(
              found.map(({ row, kind }): [string, Finding] => [
                row.id,
                {
                  subjectType: ReportType,
                  // SAFETY: the query leaves out reports without one, and only an Attention is stored.
                  severity: row.attention as Attention,
                  flow: BusinessFlows.find((flow) => flow === kind.flow) ?? "service",
                },
              ]),
            ),
        ),
    },
  ]),
)
