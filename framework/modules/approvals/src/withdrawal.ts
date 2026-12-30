import { and, eq, isNull } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { approvalRequests, approvalRequestSteps } from "../../../../db/schema/approvals.ts"
import type { DatabaseService } from "../../../foundation/mod.ts"
import type { AuthorizationServiceContract } from "../../authorization/mod.ts"
import { SubjectInput, WithdrawApprovalInput } from "./contract.ts"
import {
  ApprovalAlreadyDecided,
  ApprovalRequestNotFound,
  ApprovalWithdrawalForbidden,
} from "./errors.ts"
import type { Questions } from "./questions.ts"
import { useDecision } from "./take-back.ts"

/** Closes a locked pending request and the steps that still wait. */
const close = Effect.fnUntraced(function* (
  database: DatabaseService,
  questions: Questions,
  { tenantId, id }: typeof approvalRequests.$inferSelect,
) {
  const now = new Date((yield* Clock.Clock).currentTimeMillisUnsafe())

  yield* database.query(
    (db) =>
      db
        .update(approvalRequestSteps)
        .set({ status: "withdrawn" })
        .where(
          and(
            eq(approvalRequestSteps.tenantId, tenantId),
            eq(approvalRequestSteps.requestId, id),
            eq(approvalRequestSteps.status, "pending"),
          ),
        ),
    "approvals.request.withdraw.steps",
  )

  yield* questions.close(tenantId, id, "withdrawn")

  const [withdrawn] = yield* database.query(
    (db) =>
      db
        .update(approvalRequests)
        .set({ status: "withdrawn", withdrawnAt: now })
        .where(and(eq(approvalRequests.tenantId, tenantId), eq(approvalRequests.id, id)))
        .returning(),
    "approvals.request.withdraw",
  )

  return withdrawn!
})

/**
 * Closes what still waits about a document because its question is gone, such as goods that arrived. The
 * module that owns the document calls this in its own transaction. A decided request keeps its decision, and
 * nobody takes that back afterwards, or it would ask again about nothing.
 */
export const makeSubjectClosing = (database: DatabaseService, questions: Questions) =>
  Effect.fn("ApprovalService.closeForSubject")(function* (
    input: Schema.Codec.Encoded<typeof SubjectInput>,
  ) {
    const { tenantId, subjectType, subjectId } =
      yield* Schema.decodeUnknownEffect(SubjectInput)(input)

    yield* database.withTransaction(
      Effect.gen(function* () {
        const counted = yield* database.query(
          (db) =>
            db
              .select()
              .from(approvalRequests)
              .where(
                and(
                  eq(approvalRequests.tenantId, tenantId),
                  eq(approvalRequests.subjectType, subjectType),
                  eq(approvalRequests.subjectId, subjectId),
                  isNull(approvalRequests.withdrawnAt),
                ),
              )
              .for("update"),
          "approvals.request.close.lock",
        )

        yield* Effect.forEach(
          counted,
          (row) =>
            row.status === "pending"
              ? close(database, questions, row).pipe(Effect.asVoid)
              : useDecision(database, row.tenantId, row.id).pipe(Effect.asVoid),
          { discard: true },
        )
      }),
      "approvals.request.close.atomic",
    )
  })

/** Closes a pending request for its requester; the row stays, and no longer counts for its subject. */
export const makeWithdrawal = (
  database: DatabaseService,
  authorization: AuthorizationServiceContract,
  questions: Questions,
) =>
  Effect.fn("ApprovalService.withdraw")(function* (
    input: Schema.Codec.Encoded<typeof WithdrawApprovalInput>,
  ) {
    const { principal, tenantId, requestId } =
      yield* Schema.decodeUnknownEffect(WithdrawApprovalInput)(input)

    const requester = principal.userAccountId

    // No owner module stands in front of this command, so membership is checked here.
    const members = yield* authorization.listMembers({
      tenantId,
      status: "active",
      userAccountIds: [requester],
    })

    if (members.length === 0) {
      return yield* Effect.fail(new ApprovalWithdrawalForbidden({ tenantId, requestId }))
    }

    const isRequest = and(
      eq(approvalRequests.tenantId, tenantId),
      eq(approvalRequests.id, requestId),
    )

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* database.query(
          (db) => db.select().from(approvalRequests).where(isRequest).for("update"),
          "approvals.request.withdraw.lock",
        )

        if (row === undefined) {
          return yield* Effect.fail(new ApprovalRequestNotFound({ tenantId, requestId }))
        }

        if (row.requestedBy !== requester) {
          return yield* Effect.fail(new ApprovalWithdrawalForbidden({ tenantId, requestId }))
        }

        if (row.status !== "pending") {
          return yield* Effect.fail(
            new ApprovalAlreadyDecided({ tenantId, requestId, status: row.status }),
          )
        }

        return yield* close(database, questions, row)
      }),
      "approvals.request.withdraw.atomic",
    )
  })
