import { and, asc, eq, isNull } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { applications } from "../../../../db/schema/authorization.ts"
import { Database, DatabaseFailure } from "../../../foundation/mod.ts"
import { ApplicationManifest, type ApplicationReportKind } from "./application-contract.ts"
import type { Capability } from "./contract.ts"

/** What the installed product lets a manifest say about reports (ADR-0315). */
export const ApplicationReportRules = Context.Service<{
  /** The capability that records a report. */
  readonly record: Capability
  /** The things that a report can be about, and who may read each. */
  readonly about: ReadonlyMap<string, Capability>
  /** The flows whose owner answers for what a report asks. */
  readonly flows: ReadonlyArray<string>
}>("tumaata/ApplicationReportRules")

/** An installed application, and the kinds of reports that its approved manifest declares. */
export interface ApplicationReporter {
  readonly id: string
  readonly name: string
  readonly opensAt: string | undefined
  readonly reports: ReadonlyArray<ApplicationReportKind>
}

const operation = "authorization.application.reporters"

/** The applications that are installed now; what a removed one reported is not shown any more. */
export const ApplicationReporters = Context.Service<{
  readonly list: (
    tenantId: string,
  ) => Effect.Effect<ReadonlyArray<ApplicationReporter>, DatabaseFailure>
}>("tumaata/ApplicationReporters")

export const ApplicationReportersLive = Layer.effect(
  ApplicationReporters,
  Effect.gen(function* () {
    const database = yield* Database

    const list = Effect.fn("ApplicationReporters.list")(function* (tenantId: string) {
      const rows = yield* database.query(
        (db) =>
          db
            .select({ id: applications.id, manifest: applications.manifest })
            .from(applications)
            .where(and(eq(applications.tenantId, tenantId), isNull(applications.removedAt)))
            .orderBy(asc(applications.id)),
        operation,
      )

      const found = yield* Effect.forEach(rows, ({ id, manifest }) =>
        Schema.decodeUnknownEffect(ApplicationManifest)(manifest).pipe(
          Effect.map(({ name, opensAt, reports = [] }) => ({ id, name, opensAt, reports })),
          Effect.mapError((cause) => new DatabaseFailure({ operation, cause })),
        ),
      )

      return found.filter(({ reports }) => reports.length > 0)
    })

    return { list }
  }),
)
