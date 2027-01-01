import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as TestClock from "effect/testing/TestClock"

import { Database, uuidv7 } from "../../framework/foundation/mod.ts"
import {
  ApprovalCapabilities,
  ApprovalService,
  type ApprovalRequestType,
  ApprovalsLive,
} from "../../framework/modules/approvals/mod.ts"
import { AuthorizationService } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const subjectType = "procurement.purchase_order"
const capability = "procurement.purchase_order.approve"
const day = "2026-10-01"
const names = ["clerk", "buyer", "lead", "deputy"] as const

type Name = (typeof names)[number]

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

const idsOf = (requests: ReadonlyArray<ApprovalRequestType>) => requests.map(({ id }) => id)

// ADR-0257
it.effect.skipIf(databaseUrl === undefined)(
  "asks the requester for an explanation, and decides after the answer or without it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const {
          database,
          authorization,
          people,
          allow,
          as: asPerson,
        } = yield* accessFixture(client, names)

        const as = (name: Name) => asPerson(people[name])

        // The buyer may approve too, so only their own request stops them. The clerk reads nothing.
        for (const name of ["lead", "deputy", "buyer"] as const) {
          yield* allow(people[name], [
            capability,
            ApprovalCapabilities.requestRead,
            ApprovalCapabilities.policyConfigure,
          ])
        }

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService
          yield* TestClock.setTime(Date.parse(`${day}T03:00:00.000Z`))
          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...as("lead"),
            subjectType,
            threshold: "0.00",
            approverCapability: capability,
          })

          const submit = (name: Name) =>
            approvals.submit({
              ...as(name),
              subjectType,
              subjectId: uuidv7(),
              legalEntityId: null,
              amount: "100.00",
              currency: null,
              reason: "order",
            })

          const ask = (name: Name, requestId: string, question = "Kenapa harganya naik?") =>
            approvals.askQuestion({ ...as(name), requestId, question })

          const decide = (name: Name, requestId: string) =>
            approvals.decide({ ...as(name), requestId, decision: "approve" })

          const dayOf = (name: Name) =>
            approvals
              .personDay({ ...as(name), date: day, timeZone: "UTC" })
              .pipe(
                Effect.map(({ waiting, waitingForAnswer }) => [
                  idsOf(waiting),
                  idsOf(waitingForAnswer),
                ]),
              )

          const owed = (name: Name) => approvals.questionsToAnswer(as(name)).pipe(Effect.map(idsOf))

          const { id } = yield* submit("clerk")
          const { id: own } = yield* submit("buyer")

          // ---- Whoever can decide can ask, and nobody else.
          assert.strictEqual(yield* refusal(ask("clerk", id)), "AuthorizationDenied")
          assert.strictEqual(yield* refusal(ask("buyer", own)), "SelfApprovalForbidden")
          assert.strictEqual(yield* refusal(ask("lead", id, "  ")), "SchemaError")

          const asked = yield* ask("lead", id)
          const [question] = asked.questions
          assert.strictEqual(asked.status, "pending")
          assert.deepInclude(question, {
            stepNumber: 1,
            askedBy: people.lead,
            question: "Kenapa harganya naik?",
            answer: null,
            closedAs: null,
          })
          assert.strictEqual(yield* refusal(ask("deputy", id)), "ApprovalQuestionOpen")

          // ---- It leaves the asker's work and enters the requester's; others can still decide.
          assert.deepStrictEqual(yield* dayOf("lead"), [[own], [id]])
          assert.deepStrictEqual(yield* dayOf("deputy"), [[id, own], []])
          assert.deepStrictEqual(yield* owed("clerk"), [id])
          assert.deepStrictEqual(yield* owed("buyer"), [])
          assert.strictEqual(yield* refusal(decide("lead", id)), "ApprovalQuestionOpen")

          // ---- No clock stops, and the late list names whom the step waits for.
          const [late] = yield* approvals.listWaiting({
            ...as("lead"),
            // The database dates the request, so this lies after any day the test runs on.
            dueBefore: "2099-12-31T00:00:00.000Z",
          })

          assert.deepInclude(late, {
            requestId: id,
            requestedBy: people.clerk,
            waitsForAnswer: true,
          })

          // ---- Only the requester answers, once.
          const answer = (name: Name, questionId = question!.id) =>
            approvals.answerQuestion({ ...as(name), questionId, answer: "Harga baja naik." })

          assert.strictEqual(yield* refusal(answer("deputy")), "ApprovalQuestionForbidden")
          assert.strictEqual(yield* refusal(answer("clerk", uuidv7())), "ApprovalQuestionNotFound")
          assert.strictEqual((yield* answer("clerk")).questions[0]!.answer, "Harga baja naik.")
          assert.strictEqual(yield* refusal(answer("clerk")), "ApprovalQuestionClosed")
          assert.deepStrictEqual(yield* dayOf("lead"), [[id, own], []])
          assert.deepStrictEqual(yield* owed("clerk"), [])

          // ---- A question is taken back by who asked it, and then decided without an answer.
          const takeBack = (name: Name, questionId: string) =>
            approvals.takeBackQuestion({ ...as(name), questionId })

          const second = (yield* ask("lead", id, "Sampai kapan?")).questions[1]!
          assert.strictEqual(
            yield* refusal(takeBack("clerk", second.id)),
            "ApprovalQuestionForbidden",
          )
          assert.strictEqual(
            (yield* takeBack("lead", second.id)).questions[1]!.closedAs,
            "taken_back",
          )
          const approved = yield* decide("lead", id)
          assert.strictEqual(approved.status, "approved")
          assert.lengthOf(approved.questions, 2)
          assert.strictEqual(yield* refusal(ask("lead", id)), "ApprovalAlreadyDecided")

          // ---- A decision of somebody else closes it, and so does a withdrawal.
          yield* ask("lead", own)
          assert.strictEqual((yield* decide("deputy", own)).questions[0]!.closedAs, "decided")

          const { id: third } = yield* submit("clerk")
          yield* ask("lead", third)
          const withdrawn = yield* approvals.withdraw({ ...as("clerk"), requestId: third })
          assert.strictEqual(withdrawn.questions[0]!.closedAs, "withdrawn")
          assert.deepStrictEqual(yield* owed("clerk"), [])

          // ---- What was asked and answered stays as it was written.
          const rewritten = yield* Effect.flip(
            Effect.tryPromise({
              try: () => client`update approvals.approval_questions set answer = 'lain'`,
              catch: (error) => error,
            }),
          )

          assert.strictEqual(postgresConstraint(rewritten), "approvals_approval_question_immutable")
        }).pipe(
          Effect.provide(
            ApprovalsLive.pipe(
              Layer.provide(
                Layer.merge(
                  Layer.succeed(Database, database),
                  Layer.succeed(AuthorizationService, authorization),
                ),
              ),
            ),
          ),
        )
      }),
    ),
  { timeout: 60_000 },
)
