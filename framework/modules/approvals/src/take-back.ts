import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  approvalRequests,
  approvalRequestSteps,
  approvalStepAgreements,
  approvalTakenBackDecisions,
} from "../../../../db/schema/approvals.ts"
import type { DatabaseService } from "../../../foundation/mod.ts"
import type { AuthorizationServiceContract } from "../../authorization/mod.ts"
import type { StepRow } from "./approvers.ts"
import {
  type ApprovalService,
  type SubjectApproval,
  type TakenBackDecision,
  TakeBackDecisionInput,
  type UseDecisionInput,
} from "./contract.ts"
import { ApprovalDecisionUsed, ApprovalTakeBackForbidden } from "./errors.ts"
import type { Questions } from "./questions.ts"

type RequestRow = typeof approvalRequests.$inferSelect

type TakenBackRow = typeof approvalTakenBackDecisions.$inferSelect

type UseDecision = Schema.Codec.Encoded<typeof UseDecisionInput>

const now = Clock.Clock.pipe(Effect.map((clock) => new Date(clock.currentTimeMillisUnsafe())))

/**
 * Marks that the document went on because of a decision. Whoever takes the decision back locks the same row,
 * so only one of the two succeeds; false when the request is not approved, or not decided, any more.
 */
export const useDecision = (
  database: DatabaseService,
  tenantId: string,
  requestId: string,
  statuses: ReadonlyArray<"approved" | "rejected"> = ["approved", "rejected"],
) =>
  Effect.gen(function* () {
    const actedOnAt = yield* now

    const used = yield* database.query(
      (db) =>
        db
          .update(approvalRequests)
          .set({
            actedOnAt: sql`coalesce(${approvalRequests.actedOnAt}, ${actedOnAt.toISOString()})`,
          })
          .where(
            and(
              eq(approvalRequests.tenantId, tenantId),
              eq(approvalRequests.id, requestId),
              inArray(approvalRequests.status, [...statuses]),
            ),
          )
          .returning({ id: approvalRequests.id }),
      "approvals.request.use",
    )

    return used.length > 0
  })

/**
 * Uses the approval a document needs, for its owner: undefined when it stands, else the status that refuses the
 * document, or null when nobody asked.
 */
export const useApproval = (
  approvals: Pick<ApprovalService, "useDecision">,
  { principal, tenantId }: Pick<UseDecision, "principal" | "tenantId">,
  request: SubjectApproval | null,
) =>
  request?.status === "approved"
    ? approvals
        .useDecision({ principal, tenantId, requestId: request.id })
        .pipe(Effect.map((stands) => (stands ? undefined : ("pending" as const))))
    : Effect.succeed(request === null ? null : request.status)

export const toTakenBack = (row: TakenBackRow): TakenBackDecision => ({
  stepNumber: row.stepNumber,
  decision: row.decision,
  decidedBy: row.decidedBy,
  onBehalfOf: row.onBehalfOf,
  decidedAt: row.decidedAt.toISOString(),
  decisionReason: row.decisionReason,
  takenBackAt: row.createdAt.toISOString(),
})

const isTouched = (step: StepRow) => step.decidedBy !== null || step.agreements.length > 0

/** The step this person decided, and whether they may still take that back. One person decides one step. */
export const ownDecision = (row: RequestRow, steps: ReadonlyArray<StepRow>, person: string) => {
  const step = steps.find(
    ({ decidedBy, agreements }) =>
      decidedBy === person || agreements.some((agreement) => agreement.decidedBy === person),
  )

  if (step === undefined) return undefined

  const used =
    row.actedOnAt !== null ||
    row.status === "withdrawn" ||
    steps.some((later) => later.stepNumber > step.stepNumber && isTouched(later))

  return { step, used }
}

/** What the person decided in this step: their agreement, or the decision of the whole step. */
const decisionOf = (step: StepRow, person: string) => {
  const own = step.agreements.find(({ decidedBy }) => decidedBy === person)

  return own === undefined
    ? {
        decision: step.status === "rejected" ? ("rejected" as const) : ("approved" as const),
        onBehalfOf: step.onBehalfOf,
        decidedAt: step.decidedAt!,
        decisionReason: step.decisionReason,
      }
    : {
        decision: "approved" as const,
        onBehalfOf: own.member === person ? null : own.member,
        decidedAt: own.createdAt,
        decisionReason: own.reason,
      }
}

/** Lets an approver undo a slip until something used the decision (ADR-0276). */
export const makeTakeBack = (
  database: DatabaseService,
  authorization: AuthorizationServiceContract,
  questions: Questions,
) => {
  /** Every decision that was taken back in these requests, the oldest first. */
  const of = (tenantId: string, requestIds: ReadonlyArray<string>) =>
    database.query(
      (db) =>
        db
          .select()
          .from(approvalTakenBackDecisions)
          .where(
            and(
              eq(approvalTakenBackDecisions.tenantId, tenantId),
              inArray(approvalTakenBackDecisions.requestId, [...requestIds]),
            ),
          )
          .orderBy(asc(approvalTakenBackDecisions.createdAt), asc(approvalTakenBackDecisions.id)),
      "approvals.decision.taken_back",
    )

  /** Lets a decided step wait again, and the steps after it for their turn. */
  const reopen = Effect.fnUntraced(function* (row: RequestRow, { stepNumber }: StepRow) {
    const { tenantId, id: requestId } = row

    const inRequest = and(
      eq(approvalRequestSteps.tenantId, tenantId),
      eq(approvalRequestSteps.requestId, requestId),
    )

    yield* database.query(
      (db) =>
        db
          .update(approvalRequestSteps)
          .set({
            status: "pending",
            decidedBy: null,
            onBehalfOf: null,
            decidedAt: null,
            decisionReason: null,
          })
          .where(and(inRequest, eq(approvalRequestSteps.stepNumber, stepNumber))),
      "approvals.request.step.reopen",
    )

    // Their clock starts again when their turn comes back; the reopened step keeps its own.
    yield* database.query(
      (db) =>
        db
          .update(approvalRequestSteps)
          .set({ dueAt: null })
          .where(and(inRequest, gt(approvalRequestSteps.stepNumber, stepNumber))),
      "approvals.request.step.stop",
    )

    // Only the step whose turn it was can have an open question.
    yield* questions.close(tenantId, requestId, "reopened")

    const [reopened] = yield* database.query(
      (db) =>
        db
          .update(approvalRequests)
          .set({ status: "pending", decidedBy: null, decidedAt: null })
          .where(
            and(
              eq(approvalRequests.tenantId, tenantId),
              eq(approvalRequests.id, requestId),
              isNull(approvalRequests.actedOnAt),
            ),
          )
          .returning(),
      "approvals.request.reopen",
    )

    return reopened!
  })

  const takeBack = <Failure>(
    lockRequest: (
      input: Schema.Schema.Type<typeof TakeBackDecisionInput>,
    ) => Effect.Effect<
      { readonly row: RequestRow; readonly steps: ReadonlyArray<StepRow> },
      Failure
    >,
  ) =>
    Effect.fn("ApprovalService.takeBackDecision")(function* (
      input: Schema.Codec.Encoded<typeof TakeBackDecisionInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(TakeBackDecisionInput)(input)
      const { principal, tenantId, requestId } = decoded
      const person = principal.userAccountId

      const forbidden = Effect.fail(new ApprovalTakeBackForbidden({ tenantId, requestId }))

      // Someone who lost the capability may still undo their own slip, so only membership is checked.
      const members = yield* authorization.listMembers({
        tenantId,
        status: "active",
        userAccountIds: [person],
      })

      if (members.length === 0) return yield* forbidden

      return yield* database.withTransaction(
        Effect.gen(function* () {
          const { row, steps } = yield* lockRequest(decoded)
          const own = ownDecision(row, steps, person)

          if (own === undefined) return yield* forbidden

          if (own.used) {
            return yield* Effect.fail(new ApprovalDecisionUsed({ tenantId, requestId }))
          }

          const { step } = own
          const { stepNumber } = step
          const createdAt = yield* now

          yield* database.query(
            (db) =>
              db.insert(approvalTakenBackDecisions).values({
                tenantId,
                requestId,
                stepNumber,
                decidedBy: person,
                ...decisionOf(step, person),
                createdAt,
              }),
            "approvals.decision.take_back",
          )

          yield* database.query(
            (db) =>
              db
                .delete(approvalStepAgreements)
                .where(
                  and(
                    eq(approvalStepAgreements.tenantId, tenantId),
                    eq(approvalStepAgreements.requestId, requestId),
                    eq(approvalStepAgreements.stepNumber, stepNumber),
                    eq(approvalStepAgreements.decidedBy, person),
                  ),
                ),
            "approvals.decision.take_back.agreement",
          )

          return step.status === "pending" ? row : yield* reopen(row, step)
        }),
        "approvals.decision.take_back.atomic",
      )
    })

  return { of, takeBack }
}
