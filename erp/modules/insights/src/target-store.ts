import { and, desc, eq, inArray, max } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { kpiTargets } from "../../../../db/schema/insights.ts"
import {
  Database,
  isDatabaseConstraint,
  omitUndefined,
} from "../../../../framework/foundation/mod.ts"
import { AuthorizationService } from "../../../../framework/modules/authorization/mod.ts"
import { OrgUnitService } from "../../party/mod.ts"
import { InsightsCapabilities } from "./capabilities.ts"
import {
  type KpiName,
  KpiNames,
  type Kpis,
  type KpiTarget,
  type KpiTargets,
  ListKpiTargetsInput,
  SetKpiTargetInput,
} from "./contract.ts"
import { KpiTargetVersionConflict } from "./errors.ts"
import { statusOfTarget, targetFor } from "./targets.ts"

/** Whose figures a target is for: one legal entity, or a unit as a figure of its own. */
export type TargetSubject =
  | { readonly tenantId: string; readonly legalEntityId: string }
  | { readonly tenantId: string; readonly unitId: string }

const subjectIs = (subject: TargetSubject) =>
  and(
    eq(kpiTargets.tenantId, subject.tenantId),
    "unitId" in subject
      ? eq(kpiTargets.unitId, subject.unitId)
      : eq(kpiTargets.legalEntityId, subject.legalEntityId),
  )

/** KPI targets in versions that are never edited (ADR-0201). */
export const makeTargets = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const units = yield* OrgUnitService

  /** Every version of these figures, the latest first. */
  const versions = (subject: TargetSubject, kpis: ReadonlyArray<KpiName>) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(kpiTargets)
            .where(and(subjectIs(subject), inArray(kpiTargets.kpi, [...kpis])))
            .orderBy(desc(kpiTargets.version)),
        "insights.kpi_targets.list",
      )
      .pipe(
        Effect.map((rows) =>
          rows.map((row): KpiTarget => ({
            id: row.id,
            // SAFETY: only `set` writes the column, from a decoded KpiName.
            kpi: row.kpi as KpiName,
            version: row.version,
            fromPeriod: row.fromPeriod,
            toPeriod: row.toPeriod,
            amount: row.amount,
            currency: row.currency,
            direction: row.direction,
            tolerancePercent: row.tolerancePercent,
            reason: row.reason,
            setBy: row.setBy,
            setAt: row.createdAt.toISOString(),
            // Set after the month it starts with was over: what was shown for that month changed.
            corrects: row.createdAt.toISOString().slice(0, 7) > row.fromPeriod,
          })),
        ),
      )

  /** The figures of one month beside their targets; one without a target says so with null. */
  const statuses = Effect.fnUntraced(function* (
    subject: TargetSubject,
    month: { readonly period: string; readonly to: string; readonly currency: string | null },
    valueOf: (kpi: KpiName) => string | null | undefined,
  ) {
    const found = Map.groupBy(yield* versions(subject, KpiNames), (target) => target.kpi)
    const today = new Date(yield* Clock.currentTimeMillis).toISOString().slice(0, 10)

    // SAFETY: the entries are built from every KpiName.
    return Object.fromEntries(
      KpiNames.map((kpi) => {
        const value = valueOf(kpi)

        const target =
          value === undefined ? undefined : targetFor(found.get(kpi) ?? [], month.period)

        return [
          kpi,
          statusOfTarget(
            target,
            { value: value ?? null, currency: month.currency },
            month.to < today,
          ),
        ]
      }),
    ) as KpiTargets
  })

  /** A unit can span legal entities, so its targets need a grant for the whole tenant. */
  const allow = Effect.fnUntraced(function* (input: typeof ListKpiTargetsInput.Type) {
    const { principal, tenantId, legalEntityId, unitId } = input

    yield* authorization.authorize({
      principal,
      tenantId,
      capability: InsightsCapabilities.kpiTargetSet,
      ...omitUndefined({ legalEntityId }),
    })

    if (unitId === undefined) return { tenantId, legalEntityId: legalEntityId! }

    yield* units.resolve({ principal, tenantId, unitId })

    return { tenantId, unitId }
  })

  const setKpiTarget = Effect.fn("InsightsService.setKpiTarget")(function* (
    input: Schema.Codec.Encoded<typeof SetKpiTargetInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(SetKpiTargetInput)(input)
    const subject = yield* allow(decoded)
    const { kpi, expectedVersion } = decoded

    const conflict = new KpiTargetVersionConflict({
      tenantId: decoded.tenantId,
      kpi,
      expectedVersion,
    })

    const now = new Date(yield* Clock.currentTimeMillis)

    yield* database
      .withTransaction(
        Effect.gen(function* () {
          const [latest] = yield* database.query(
            (db) =>
              db
                .select({ version: max(kpiTargets.version) })
                .from(kpiTargets)
                .where(and(subjectIs(subject), eq(kpiTargets.kpi, kpi))),
            "insights.kpi_target.latest",
          )

          if ((latest?.version ?? 0) !== expectedVersion) return yield* Effect.fail(conflict)

          yield* database.query(
            (db) =>
              db.insert(kpiTargets).values({
                ...subject,
                kpi,
                version: expectedVersion + 1,
                fromPeriod: decoded.fromPeriod,
                toPeriod: decoded.toPeriod,
                amount: decoded.amount,
                currency: decoded.currency,
                direction: decoded.direction,
                tolerancePercent: decoded.tolerancePercent,
                reason: decoded.reason,
                setBy: decoded.principal.userAccountId,
                createdAt: now,
              }),
            "insights.kpi_target.set",
          )
        }),
        "insights.kpi_target.atomic",
      )
      .pipe(
        // Two people who set the same next version at once: the second has to look again.
        Effect.catchTag("DatabaseFailure", (failure) =>
          Effect.fail(
            isDatabaseConstraint(failure, "kpi_targets_version_key") ? conflict : failure,
          ),
        ),
      )

    return (yield* versions(subject, [kpi]))[0]!
  })

  const listKpiTargets = Effect.fn("InsightsService.listKpiTargets")(function* (
    input: Schema.Codec.Encoded<typeof ListKpiTargetsInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ListKpiTargetsInput)(input)

    return yield* versions(yield* allow(decoded), KpiNames)
  })

  return { versions, statuses, setKpiTarget, listKpiTargets }
})

export type Targets = Effect.Success<typeof makeTargets>

/** The value a target is compared with. Undefined hides the target of a figure the caller may not read. */
export const valueOfFigure = (kpis: Omit<Kpis, "targets">) => (kpi: KpiName) =>
  kpis[kpi].status === "denied" ? undefined : kpis[kpi].value
