import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { Database, uuidv7 } from "../../framework/foundation/mod.ts"
import {
  ApprovalCapabilities,
  ApprovalService,
  ApprovalsLive,
} from "../../framework/modules/approvals/mod.ts"
import {
  AuthorizationCapabilities,
  AuthorizationService,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const single = "procurement.purchase_order"
const twoSteps = "sales.quotation"
const committee = "sales.customer_return"
const first = "procurement.purchase_order.approve"
const second = "sales.quotation.decide"
const names = ["admin", "clerk", "lead", "head", "deputy"] as const

type Name = (typeof names)[number]

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// ADR-0276
it.live.skipIf(databaseUrl === undefined)(
  "lets an approver take back an own decision until something used it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const {
          database,
          authorization,
          people,
          teams,
          tenantId,
          allow,
          as: asPerson,
        } = yield* accessFixture(client, names)

        const as = (name: Name) => asPerson(people[name])

        yield* allow(people.lead, [first, ApprovalCapabilities.requestRead])
        yield* allow(people.admin, [
          ...Object.values(ApprovalCapabilities),
          ...Object.values(AuthorizationCapabilities),
        ])
        yield* allow(people.head, [second, first, ApprovalCapabilities.requestRead])

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService
          const admin = as("admin")

          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...admin,
            subjectType: single,
            steps: [{ approverCapability: first }],
          })
          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...admin,
            subjectType: twoSteps,
            steps: [{ approverCapability: first }, { approverCapability: second }],
          })

          const submit = (subjectType: string, subjectId = uuidv7()) =>
            approvals.submit({
              ...as("clerk"),
              subjectType,
              subjectId,
              legalEntityId: null,
              amount: "100.00",
              currency: null,
              reason: "order",
            })

          const decide = (
            name: Name,
            requestId: string,
            decision: "approve" | "reject" = "approve",
          ) => approvals.decide({ ...as(name), requestId, decision, reason: "Sudah dicek" })

          const takeBack = (name: Name, requestId: string) =>
            approvals.takeBackDecision({ ...as(name), requestId })

          const use = (requestId: string) => approvals.useDecision({ ...as("clerk"), requestId })

          const undoable = (name: Name) =>
            approvals
              .personDay({
                ...as(name),
                date: new Date().toISOString().slice(0, 10),
                timeZone: "UTC",
              })
              .pipe(
                Effect.map(
                  ({ decided }) =>
                    new Map(decided.map(({ request, canTakeBack }) => [request.id, canTakeBack])),
                ),
              )

          // ---- A slip is undone by who made it, and the request waits as it did before.
          const { id, steps: before } = yield* submit(single)
          assert.strictEqual(yield* refusal(takeBack("lead", id)), "ApprovalTakeBackForbidden")
          assert.isFalse(yield* use(id))
          yield* decide("lead", id)
          assert.isTrue((yield* undoable("lead")).get(id))
          assert.strictEqual(yield* refusal(takeBack("head", id)), "ApprovalTakeBackForbidden")
          assert.strictEqual(yield* refusal(takeBack("clerk", id)), "ApprovalTakeBackForbidden")
          assert.strictEqual(yield* refusal(takeBack("lead", uuidv7())), "ApprovalRequestNotFound")

          const reopened = yield* takeBack("lead", id)
          assert.deepInclude(reopened, { status: "pending", decidedBy: null, decidedAt: null })
          assert.deepInclude(reopened.steps[0], {
            status: "pending",
            decidedBy: null,
            decisionReason: null,
            dueAt: before[0]!.dueAt,
          })
          assert.lengthOf(reopened.takenBack, 1)
          assert.deepInclude(reopened.takenBack[0], {
            stepNumber: 1,
            decision: "approved",
            decidedBy: people.lead,
            onBehalfOf: null,
            decisionReason: "Sudah dicek",
          })
          assert.isFalse((yield* undoable("lead")).has(id))
          assert.strictEqual(yield* refusal(takeBack("lead", id)), "ApprovalTakeBackForbidden")

          // ---- The same person decides again, also the other way, and a rejection comes back too.
          assert.strictEqual((yield* decide("lead", id, "reject")).status, "rejected")
          assert.strictEqual((yield* takeBack("lead", id)).takenBack[1]!.decision, "rejected")
          assert.strictEqual((yield* decide("lead", id)).status, "approved")

          // ---- Once the document went on, the decision stands.
          assert.isTrue(yield* use(id))
          assert.isTrue(yield* use(id))
          assert.strictEqual(yield* refusal(takeBack("lead", id)), "ApprovalDecisionUsed")
          assert.isFalse((yield* undoable("lead")).get(id))

          // ---- Two people press at once: either the document goes on or the decision comes back.
          const outcomes = yield* Effect.forEach(
            Array.from({ length: 6 }),
            () =>
              Effect.gen(function* () {
                const { id: raced } = yield* submit(single)
                yield* decide("lead", raced)

                const [used, refused] = yield* Effect.all(
                  [use(raced), refusal(takeBack("lead", raced))],
                  { concurrency: 2 },
                )

                return used === (refused === "ApprovalDecisionUsed")
              }),
            { concurrency: 1 },
          )

          assert.deepStrictEqual(
            outcomes,
            Array.from({ length: 6 }, () => true),
          )

          // ---- A question that is gone is not asked again by taking the answer back.
          const settled = uuidv7()
          const { id: gone } = yield* submit(single, settled)
          yield* decide("lead", gone, "reject")
          yield* approvals.closeForSubject({
            ...as("clerk"),
            subjectType: single,
            subjectId: settled,
          })
          assert.strictEqual(yield* refusal(takeBack("lead", gone)), "ApprovalDecisionUsed")

          // ---- The next step waits for its turn again, and its question goes with it.
          const { id: tiered } = yield* submit(twoSteps)
          assert.isNotNull((yield* decide("lead", tiered)).steps[1]!.dueAt)
          yield* approvals.askQuestion({ ...as("head"), requestId: tiered, question: "Kenapa?" })
          const back = yield* takeBack("lead", tiered)
          assert.isNull(back.steps[1]!.dueAt)
          assert.strictEqual(back.questions[0]!.closedAs, "reopened")

          // The next approver has decided on top of it, so only the last decision can come back.
          yield* decide("lead", tiered)
          assert.strictEqual((yield* decide("head", tiered)).status, "approved")
          assert.strictEqual(yield* refusal(takeBack("lead", tiered)), "ApprovalDecisionUsed")
          const last = yield* takeBack("head", tiered)
          assert.deepStrictEqual(
            [last.status, ...last.steps.map(({ status }) => status)],
            ["pending", "approved", "pending"],
          )
          assert.strictEqual((yield* takeBack("lead", tiered)).steps[0]!.status, "pending")

          // ---- A withdrawn request stays closed.
          yield* decide("lead", tiered)
          yield* approvals.withdraw({ ...as("clerk"), requestId: tiered })
          assert.strictEqual(yield* refusal(takeBack("lead", tiered)), "ApprovalDecisionUsed")

          // ---- A delegate takes back what they decided for somebody else.
          const today = new Date()

          const inDays = (days: number) =>
            new Date(today.getTime() + days * 86_400_000).toISOString().slice(0, 10)

          yield* approvals.createDelegation({
            ...as("lead"),
            delegate: people.deputy,
            capability: first,
            validFrom: inDays(-1),
            validTo: inDays(1),
            reason: "Cuti",
          })
          const { id: delegated } = yield* submit(single)
          yield* decide("deputy", delegated)
          assert.strictEqual(
            yield* refusal(takeBack("lead", delegated)),
            "ApprovalTakeBackForbidden",
          )
          assert.strictEqual(
            (yield* takeBack("deputy", delegated)).takenBack[0]!.onBehalfOf,
            people.lead,
          )

          // ---- Where everyone must agree, one person takes back only their own agreement.
          const team = yield* teams.create({ ...admin, name: "Komite", owner: people.admin })

          for (const name of ["lead", "head"] as const) {
            yield* teams.addMember({ ...admin, teamId: team.id, userAccountId: people[name] })
          }

          const policy = yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...admin,
            subjectType: committee,
            steps: [
              { approverCapability: first, resolver: `team:${team.id}`, agreement: "all" as const },
            ],
          })

          const draft = { ...admin, draftId: policy.draft!.id }
          yield* approvals.simulatePolicy(draft)
          yield* approvals.activatePolicy(draft)

          const { id: joint } = yield* submit(committee)
          yield* decide("lead", joint)
          const alone = yield* takeBack("lead", joint)
          assert.lengthOf(alone.steps[0]!.agreements, 0)
          assert.lengthOf(alone.takenBack, 1)

          yield* decide("lead", joint)
          assert.strictEqual((yield* decide("head", joint)).status, "approved")
          const split = yield* takeBack("lead", joint)
          assert.strictEqual(split.status, "pending")
          assert.deepStrictEqual(
            split.steps[0]!.agreements.map(({ member }) => member),
            [people.head],
          )
          assert.deepStrictEqual(split.steps[0]!.awaiting, [people.lead])
          assert.strictEqual((yield* decide("lead", joint)).status, "approved")

          // ---- Somebody who left the tenant changes nothing any more.
          const { id: late } = yield* submit(single)
          yield* decide("head", late)
          yield* authorization.removeMember({ tenantId, userAccountId: people.head })
          assert.strictEqual(yield* refusal(takeBack("head", late)), "ApprovalTakeBackForbidden")

          // ---- What was taken back stays as it was written.
          const rewritten = yield* Effect.flip(
            Effect.tryPromise({
              try: () =>
                client`update approvals.approval_taken_back_decisions set decision = 'rejected'`,
              catch: (error) => error,
            }),
          )

          assert.strictEqual(
            postgresConstraint(rewritten),
            "approvals_taken_back_decision_immutable",
          )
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
