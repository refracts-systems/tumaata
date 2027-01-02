import { and, count, eq, isNotNull, isNull, lte, ne, or } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { reports } from "../../../../db/schema/application_reports.ts"
import { Database, uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  type ApplicationReporter,
  ApplicationReporters,
  AuthorizationDenied,
  AuthorizationService,
  isApplication,
} from "../../../../framework/modules/authorization/mod.ts"
import { DocumentsService } from "../../documents/mod.ts"
import { ApplicationReportsCapabilities } from "./capabilities.ts"
import {
  ApplicationReportService,
  type Attention,
  RecordReportInput,
  type Report,
  WithdrawReportInput,
} from "./contract.ts"
import { ReportAboutNotFound, ReportNotFound, ReportRefused } from "./errors.ts"
import { linkOn } from "./links.ts"

/** Two clocks are never quite the same. */
const clockDifference = 5 * 60_000

/** The reports of one application that ask for somebody at the same time; each opens a situation. */
export const maxAsking = 500

type Row = typeof reports.$inferSelect

const reportOf = (row: Row): Report => ({
  id: row.id,
  kind: row.kind,
  number: row.number,
  about: { type: row.aboutType, id: row.aboutId },
  legalEntityId: row.legalEntityId,
  asOf: row.asOf.toISOString(),
  state: row.state,
  title: row.title,
  link: row.link,
  // SAFETY: only `record` writes the column, from a decoded Attention.
  attention: row.attention as Attention | null,
  withdrawn: row.withdrawnAt !== null,
})

/** Why the approved manifest does not cover this report, if it does not. */
const undeclaredBy = (
  { reports: kinds }: ApplicationReporter,
  { kind, about }: typeof RecordReportInput.Type,
): ReportRefused["reason"] | undefined => {
  const declared = kinds.find((one) => one.kind === kind)

  if (declared === undefined) return "ReportKindNotDeclared"

  return declared.about.includes(about.type) ? undefined : "ReportAboutNotDeclared"
}

const make = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const reporters = yield* ApplicationReporters
  const documents = yield* DocumentsService

  /** The application that calls, and the legal entities in which it may report. */
  const callerOf = Effect.fnUntraced(function* ({
    principal,
    tenantId,
  }: Pick<typeof RecordReportInput.Type, "principal" | "tenantId">) {
    const capability = ApplicationReportsCapabilities.reportRecord
    const reach = yield* authorization.legalEntityReach({ principal, tenantId, capability })

    const application = isApplication(principal)
      ? (yield* reporters.list(tenantId)).find(
          ({ id, removed }) => !removed && id === principal.userAccountId,
        )
      : undefined

    return application === undefined
      ? yield* Effect.fail(new AuthorizationDenied({ tenantId, capability }))
      : { application, reach }
  })

  const requirePast = Effect.fnUntraced(function* (tenantId: string, asOf: string) {
    if (Date.parse(asOf) > (yield* Clock.currentTimeMillis) + clockDifference) {
      return yield* Effect.fail(new ReportRefused({ tenantId, reason: "ReportAsOfInFuture" }))
    }

    return new Date(asOf)
  })

  const thisOne = (key: Pick<Row, "tenantId" | "applicationId" | "kind" | "number">) =>
    and(
      eq(reports.tenantId, key.tenantId),
      eq(reports.applicationId, key.applicationId),
      eq(reports.kind, key.kind),
      eq(reports.number, key.number),
    )

  const stored = (key: Parameters<typeof thisOne>[0]) =>
    database
      .query(
        (db) => db.select().from(reports).where(thisOne(key)),
        "application_reports.report.read",
      )
      .pipe(Effect.map(([row]) => row))

  const requireRoom = Effect.fnUntraced(function* (key: Parameters<typeof thisOne>[0]) {
    const [asking] = yield* database.query(
      (db) =>
        db
          .select({ others: count() })
          .from(reports)
          .where(
            and(
              eq(reports.tenantId, key.tenantId),
              eq(reports.applicationId, key.applicationId),
              isNotNull(reports.attention),
              isNull(reports.withdrawnAt),
              or(ne(reports.kind, key.kind), ne(reports.number, key.number)),
            ),
          ),
      "application_reports.report.asking",
    )

    if ((asking?.others ?? 0) >= maxAsking) {
      return yield* Effect.fail(
        new ReportRefused({ tenantId: key.tenantId, reason: "ReportsAskTooMuch" }),
      )
    }
  })

  /** The legal entity of what is reported about; its owner says whether this application may read it. */
  const placeOf = Effect.fnUntraced(function* (
    { principal, tenantId, about }: typeof RecordReportInput.Type,
    reach: "tenant" | ReadonlyArray<string>,
  ) {
    const [found] = yield* documents.references({ principal, tenantId, references: [about] })

    if (found === undefined || found.document === null) {
      return yield* Effect.fail(new ReportAboutNotFound({ tenantId, ...about }))
    }

    const { legalEntityId } = found.document

    if (legalEntityId === null) {
      return yield* Effect.fail(
        new ReportRefused({ tenantId, reason: "ReportAboutWithoutLegalEntity" }),
      )
    }

    if (reach !== "tenant" && !reach.includes(legalEntityId)) {
      return yield* Effect.fail(
        new AuthorizationDenied({
          tenantId,
          capability: ApplicationReportsCapabilities.reportRecord,
        }),
      )
    }

    return legalEntityId
  })

  const record = Effect.fn("ApplicationReportService.record")(function* (
    input: Schema.Codec.Encoded<typeof RecordReportInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(RecordReportInput)(input)
    const { tenantId, about, attention = null, title = null } = decoded
    const { application, reach } = yield* callerOf(decoded)

    const refuse = (reason: ReportRefused["reason"]) =>
      Effect.fail(new ReportRefused({ tenantId, reason }))

    const undeclared = undeclaredBy(application, decoded)

    if (undeclared !== undefined) return yield* refuse(undeclared)

    const asOf = yield* requirePast(tenantId, decoded.asOf)
    const link = linkOn(application.opensAt, decoded.link ?? null)

    if (link === undefined) return yield* refuse("ReportLinkElsewhere")

    const legalEntityId = yield* placeOf(decoded, reach)

    const key = {
      tenantId,
      applicationId: application.id,
      kind: decoded.kind,
      number: decoded.number,
    }

    if (attention !== null) yield* requireRoom(key)

    const now = {
      legalEntityId,
      asOf,
      state: decoded.state,
      title,
      link,
      attention,
      withdrawnAt: null,
    }

    const [written] = yield* database.query(
      (db) =>
        db
          .insert(reports)
          .values({ id: uuidv7(), ...key, ...now, aboutType: about.type, aboutId: about.id })
          .onConflictDoUpdate({
            target: [reports.tenantId, reports.applicationId, reports.kind, reports.number],
            set: now,
            setWhere: and(
              eq(reports.aboutType, about.type),
              eq(reports.aboutId, about.id),
              lte(reports.asOf, asOf),
            ),
          })
          .returning(),
      "application_reports.report.record",
    )

    const row = written ?? (yield* stored(key))

    return row === undefined || row.aboutType !== about.type || row.aboutId !== about.id
      ? yield* refuse("ReportAboutAnother")
      : reportOf(row)
  })

  const withdraw = Effect.fn("ApplicationReportService.withdraw")(function* (
    input: Schema.Codec.Encoded<typeof WithdrawReportInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(WithdrawReportInput)(input)
    const { tenantId, kind, number } = decoded
    const { application, reach } = yield* callerOf(decoded)
    const asOf = yield* requirePast(tenantId, decoded.asOf)
    const key = { tenantId, applicationId: application.id, kind, number }
    const before = yield* stored(key)

    if (before === undefined || (reach !== "tenant" && !reach.includes(before.legalEntityId))) {
      return yield* Effect.fail(new ReportNotFound({ tenantId, kind, number }))
    }

    const [written] = yield* database.query(
      (db) =>
        db
          .update(reports)
          .set({ asOf, withdrawnAt: asOf })
          .where(and(thisOne(key), lte(reports.asOf, asOf)))
          .returning(),
      "application_reports.report.withdraw",
    )

    return reportOf(written ?? before)
  })

  return { record, withdraw } satisfies ApplicationReportService
})

export const ApplicationReportsLive = Layer.effect(ApplicationReportService, make)
