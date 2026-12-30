import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { approvalQuestions, approvalRequests } from "../../../../db/schema/approvals.ts"
import type { DatabaseService } from "../../../foundation/mod.ts"
import type { AuthorizationServiceContract } from "../../authorization/mod.ts"
import {
  AnswerApprovalQuestionInput,
  type ApprovalQuestion,
  TakeBackApprovalQuestionInput,
} from "./contract.ts"
import {
  ApprovalQuestionClosed,
  ApprovalQuestionForbidden,
  ApprovalQuestionNotFound,
  ApprovalQuestionOpen,
} from "./errors.ts"

type QuestionRow = typeof approvalQuestions.$inferSelect

export const isOpen = ({ answeredAt, closedAt }: QuestionRow) =>
  answeredAt === null && closedAt === null

const stillOpen = and(isNull(approvalQuestions.answeredAt), isNull(approvalQuestions.closedAt))

export const toQuestion = (row: QuestionRow): ApprovalQuestion => ({
  id: row.id,
  stepNumber: row.stepNumber,
  askedBy: row.askedBy,
  askedAt: row.createdAt.toISOString(),
  question: row.question,
  answer: row.answer,
  answeredAt: row.answeredAt?.toISOString() ?? null,
  closedAs: row.closedAs,
  closedAt: row.closedAt?.toISOString() ?? null,
})

const now = Clock.Clock.pipe(Effect.map((clock) => new Date(clock.currentTimeMillisUnsafe())))

/**
 * Questions to the person who asked for an approval (ADR-0257). A question decides nothing: the request
 * stays pending, and its deadline goes on.
 */
export const makeQuestions = (
  database: DatabaseService,
  authorization: AuthorizationServiceContract,
) => {
  /** Every question of these requests, the oldest first. */
  const of = (tenantId: string, requestIds: ReadonlyArray<string>) =>
    requestIds.length === 0
      ? Effect.succeed<ReadonlyArray<QuestionRow>>([])
      : database.query(
          (db) =>
            db
              .select()
              .from(approvalQuestions)
              .where(
                and(
                  eq(approvalQuestions.tenantId, tenantId),
                  inArray(approvalQuestions.requestId, [...requestIds]),
                ),
              )
              .orderBy(asc(approvalQuestions.createdAt), asc(approvalQuestions.id)),
          "approvals.question.of",
        )

  const openOf = (tenantId: string, requestId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(approvalQuestions)
            .where(
              and(
                eq(approvalQuestions.tenantId, tenantId),
                eq(approvalQuestions.requestId, requestId),
                stillOpen,
              ),
            ),
        "approvals.question.open",
      )
      .pipe(Effect.map((rows) => rows[0]))

  /** The caller has locked the request and found that this person can decide the step. */
  const ask = Effect.fnUntraced(function* (
    step: { readonly tenantId: string; readonly requestId: string; readonly stepNumber: number },
    askedBy: string,
    question: string,
  ) {
    const { tenantId, requestId, stepNumber } = step
    const open = yield* openOf(tenantId, requestId)

    if (open !== undefined) {
      return yield* Effect.fail(
        new ApprovalQuestionOpen({ tenantId, requestId, askedBy: open.askedBy }),
      )
    }

    const createdAt = yield* now

    yield* database.query(
      (db) =>
        db
          .insert(approvalQuestions)
          .values({ tenantId, requestId, stepNumber, askedBy, question, createdAt }),
      "approvals.question.ask",
    )
  })

  /** Whoever waits for an answer takes the question back before deciding without it. */
  const requireNoneBy = Effect.fnUntraced(function* (
    tenantId: string,
    requestId: string,
    person: string,
  ) {
    const open = yield* openOf(tenantId, requestId)

    if (open?.askedBy === person) {
      return yield* Effect.fail(new ApprovalQuestionOpen({ tenantId, requestId, askedBy: person }))
    }
  })

  /** Closes what is still open: the step was decided, the one before it waits again, or the request ended. */
  const close = Effect.fnUntraced(function* (
    tenantId: string,
    requestId: string,
    closedAs: "decided" | "withdrawn" | "reopened",
  ) {
    const closedAt = yield* now

    yield* database.query(
      (db) =>
        db
          .update(approvalQuestions)
          .set({ closedAs, closedAt })
          .where(
            and(
              eq(approvalQuestions.tenantId, tenantId),
              eq(approvalQuestions.requestId, requestId),
              stillOpen,
            ),
          ),
      "approvals.question.close",
    )
  })

  /** Ends an open question for the one person who may; gives the request it belongs to. */
  const end = (
    { principal, tenantId, questionId }: Schema.Schema.Type<typeof TakeBackApprovalQuestionInput>,
    whoMay: (question: QuestionRow, request: typeof approvalRequests.$inferSelect) => string,
    ending: (at: Date) => Partial<typeof approvalQuestions.$inferInsert>,
  ) =>
    database.withTransaction(
      Effect.gen(function* () {
        const person = principal.userAccountId

        const isQuestion = and(
          eq(approvalQuestions.tenantId, tenantId),
          eq(approvalQuestions.id, questionId),
        )

        const found = yield* database.query(
          (db) =>
            db
              .select({ request: approvalRequests })
              .from(approvalQuestions)
              .innerJoin(
                approvalRequests,
                and(
                  eq(approvalRequests.tenantId, approvalQuestions.tenantId),
                  eq(approvalRequests.id, approvalQuestions.requestId),
                ),
              )
              .where(isQuestion)
              // A decision takes the same lock, so it and an answer wait for each other.
              .for("update", { of: approvalRequests }),
          "approvals.question.lock",
        )

        const [question] = yield* database.query(
          (db) => db.select().from(approvalQuestions).where(isQuestion),
          "approvals.question.get",
        )

        const request = found[0]?.request

        if (request === undefined || question === undefined) {
          return yield* Effect.fail(new ApprovalQuestionNotFound({ tenantId, questionId }))
        }

        // No owner module stands in front of this command, so membership is checked here.
        const members = yield* authorization.listMembers({
          tenantId,
          status: "active",
          userAccountIds: [person],
        })

        if (members.length === 0 || whoMay(question, request) !== person) {
          return yield* Effect.fail(new ApprovalQuestionForbidden({ tenantId, questionId }))
        }

        if (!isOpen(question)) {
          return yield* Effect.fail(new ApprovalQuestionClosed({ tenantId, questionId }))
        }

        const ended = ending(yield* now)

        yield* database.query(
          (db) => db.update(approvalQuestions).set(ended).where(isQuestion),
          "approvals.question.end",
        )

        return request
      }),
      "approvals.question.end.atomic",
    )

  const answer = Effect.fn("ApprovalService.answerQuestion")(function* (
    input: Schema.Codec.Encoded<typeof AnswerApprovalQuestionInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(AnswerApprovalQuestionInput)(input)

    return yield* end(
      decoded,
      (_, request) => request.requestedBy,
      (answeredAt) => ({ answer: decoded.answer, answeredAt }),
    )
  })

  const takeBack = Effect.fn("ApprovalService.takeBackQuestion")(function* (
    input: Schema.Codec.Encoded<typeof TakeBackApprovalQuestionInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(TakeBackApprovalQuestionInput)(input)

    return yield* end(
      decoded,
      (question) => question.askedBy,
      (closedAt) => ({ closedAs: "taken_back", closedAt }),
    )
  })

  /** The pending requests of this person that wait for their answer, the longest waiting first. */
  const toAnswer = (tenantId: string, person: string) =>
    database
      .query(
        (db) =>
          db
            .select({ request: approvalRequests })
            .from(approvalQuestions)
            .innerJoin(
              approvalRequests,
              and(
                eq(approvalRequests.tenantId, approvalQuestions.tenantId),
                eq(approvalRequests.id, approvalQuestions.requestId),
              ),
            )
            .where(
              and(
                eq(approvalQuestions.tenantId, tenantId),
                eq(approvalRequests.requestedBy, person),
                stillOpen,
              ),
            )
            .orderBy(asc(approvalQuestions.createdAt), asc(approvalQuestions.id))
            .limit(100),
        "approvals.question.to_answer",
      )
      .pipe(Effect.map((rows) => rows.map(({ request }) => request)))

  return { of, ask, requireNoneBy, close, answer, takeBack, toAnswer }
}

export type Questions = ReturnType<typeof makeQuestions>
