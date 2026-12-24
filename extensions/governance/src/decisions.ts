import { and, desc, eq, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { decisionRecords } from "../db/schema.ts"
import { type DatabaseService, uuidv7 } from "../../../framework/foundation/mod.ts"
import {
  type AuthorizationService,
  scopedCommand,
} from "../../../framework/modules/authorization/mod.ts"
import type { NumberingServiceContract } from "../../../framework/modules/numbering/mod.ts"
import { GovernanceCapabilities } from "./capabilities.ts"
import {
  DecideInput,
  DecisionInput,
  type DecisionRecord,
  type DecisionSummary,
  ListDecisionsInput,
  RequestDecisionInput,
} from "./contract.ts"
import { DecisionNotSupersedable, DecisionRecordClosed, DecisionRecordNotFound } from "./errors.ts"
import type { ReadLog } from "./read-log.ts"

type DecisionRow = typeof decisionRecords.$inferSelect

const toSummary = (row: DecisionRow): DecisionSummary => ({
  id: row.id,
  tenantId: row.tenantId,
  legalEntityId: row.legalEntityId,
  number: row.number,
  title: row.title,
  status: row.status,
  requestedBy: row.requestedBy,
  requestedAt: row.requestedAt.toISOString(),
  closedBy: row.closedBy,
  closedAt: row.closedAt?.toISOString() ?? null,
  supersedesId: row.supersedesId,
})

/** What the directors are asked and answer (ADR-0134 decision 2). */
export const makeDecisions = (
  database: DatabaseService,
  authorization: AuthorizationService,
  numbering: NumberingServiceContract,
  reads: ReadLog,
) => {
  const authorized = scopedCommand(authorization)

  const databaseNow = database
    .query((db) => db.execute(sql`select now()::text as now`), "governance.clock")
    .pipe(Effect.map((rows) => new Date(String(rows[0]?.["now"]))))

  const find = (tenantId: string, decisionId: string, lock: boolean) =>
    database
      .query((db) => {
        const base = db
          .select()
          .from(decisionRecords)
          .where(and(eq(decisionRecords.tenantId, tenantId), eq(decisionRecords.id, decisionId)))

        return lock ? base.for("update") : base
      }, "governance.decision.get")
      .pipe(Effect.map((rows) => rows[0]))

  const requestDecision = Effect.fn("GovernanceService.requestDecision")(function* (
    input: Schema.Codec.Encoded<typeof RequestDecisionInput>,
  ) {
    const { principal, tenantId, legalEntityId, supersedesId, ...text } = yield* authorized(
      RequestDecisionInput,
      GovernanceCapabilities.decisionRequest,
    )(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        if (supersedesId !== undefined) {
          const earlier = yield* find(tenantId, supersedesId, false)

          const decided = earlier?.status === "approved" || earlier?.status === "rejected"

          if (!decided || earlier.legalEntityId !== legalEntityId) {
            return yield* Effect.fail(new DecisionNotSupersedable({ tenantId, supersedesId }))
          }
        }

        const id = uuidv7()
        const requestedAt = yield* databaseNow

        const { number } = yield* numbering
          .allocate({
            tenantId,
            scopeId: legalEntityId,
            documentType: "governance.decision",
            documentId: id,
            documentDate: requestedAt.toISOString().slice(0, 10),
            prefix: "KEP/",
          })
          .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error)))

        const [row] = yield* database.query(
          (db) =>
            db
              .insert(decisionRecords)
              .values({
                id,
                tenantId,
                legalEntityId,
                number,
                ...text,
                requestedBy: principal.userAccountId,
                requestedAt,
                supersedesId: supersedesId ?? null,
              })
              .returning(),
          "governance.decision.request",
        )

        return toSummary(row!)
      }),
      "governance.decision.request.atomic",
    )
  })

  /** Ends an open request; the database refuses any later change. */
  const close = (
    { principal, tenantId, decisionId }: Schema.Schema.Type<typeof DecisionInput>,
    status: "approved" | "rejected" | "withdrawn",
    permitted: (row: DecisionRow) => boolean,
  ) =>
    database.withTransaction(
      Effect.gen(function* () {
        const row = yield* find(tenantId, decisionId, true)

        if (row === undefined || !permitted(row)) {
          return yield* Effect.fail(new DecisionRecordNotFound({ tenantId, decisionId }))
        }

        if (row.status !== "requested") {
          return yield* Effect.fail(
            new DecisionRecordClosed({ tenantId, decisionId, status: row.status }),
          )
        }

        const closedAt = yield* databaseNow

        const [updated] = yield* database.query(
          (db) =>
            db
              .update(decisionRecords)
              .set({ status, closedBy: principal.userAccountId, closedAt })
              .where(eq(decisionRecords.id, decisionId))
              .returning(),
          "governance.decision.close",
        )

        return toSummary(updated!)
      }),
      "governance.decision.close.atomic",
    )

  const decide = Effect.fn("GovernanceService.decide")(function* (
    input: Schema.Codec.Encoded<typeof DecideInput>,
  ) {
    const { decision, ...decoded } = yield* authorized(
      DecideInput,
      GovernanceCapabilities.decisionDecide,
    )(input)

    return yield* close(decoded, decision === "approve" ? "approved" : "rejected", () => true)
  })

  const withdrawDecision = Effect.fn("GovernanceService.withdrawDecision")(function* (
    input: Schema.Codec.Encoded<typeof DecisionInput>,
  ) {
    const decoded = yield* authorized(DecisionInput, GovernanceCapabilities.decisionRequest)(input)

    return yield* close(
      decoded,
      "withdrawn",
      (row) => row.requestedBy === decoded.principal.userAccountId,
    )
  })

  const readDecision = Effect.fn("GovernanceService.readDecision")(function* (
    input: Schema.Codec.Encoded<typeof DecisionInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(DecisionInput)(input)
    const { principal, tenantId, decisionId } = decoded

    const denied = yield* authorization
      .authorize({ principal, tenantId, capability: GovernanceCapabilities.decisionRead })
      .pipe(
        Effect.as(null),
        Effect.catchTag("AuthorizationDenied", (refusal) => Effect.succeed(refusal)),
      )

    const row = yield* database.withTransaction(
      Effect.gen(function* () {
        const found = yield* find(tenantId, decisionId, false)

        if (found !== undefined) {
          yield* reads.record({
            tenantId,
            reader: principal.userAccountId,
            target: "decision",
            targetId: decisionId,
            outcome: denied === null ? "read" : "denied",
          })
        }

        return found
      }),
      "governance.decision.read.atomic",
    )

    // Refused after the transaction, so the refusal stays in the log.
    if (denied !== null) return yield* Effect.fail(denied)

    if (row === undefined) {
      return yield* Effect.fail(new DecisionRecordNotFound({ tenantId, decisionId }))
    }

    const { request, reason, ifApproved, ifRejected } = row

    return {
      ...toSummary(row),
      request,
      reason,
      ifApproved,
      ifRejected,
    } satisfies DecisionRecord
  })

  const listDecisions = Effect.fn("GovernanceService.listDecisions")(function* (
    input: Schema.Codec.Encoded<typeof ListDecisionsInput>,
  ) {
    const { tenantId, status, limit } = yield* authorized(
      ListDecisionsInput,
      GovernanceCapabilities.decisionRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(decisionRecords)
          .where(
            and(
              eq(decisionRecords.tenantId, tenantId),
              status === undefined ? undefined : eq(decisionRecords.status, status),
            ),
          )
          .orderBy(desc(decisionRecords.requestedAt), desc(decisionRecords.id))
          .limit(limit ?? 50),
      "governance.decision.list",
    )

    return rows.map(toSummary)
  })

  return { requestDecision, decide, withdrawDecision, readDecision, listDecisions }
}
