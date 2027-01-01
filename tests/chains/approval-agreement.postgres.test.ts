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
  type CapabilityType,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const subjectType = "sales.quotation"
const approverCapability = "sales.quotation.decide" satisfies CapabilityType

const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, {
    onSuccess: () => null,
    onFailure: (error) => ("reason" in error ? error.reason : error._tag),
  })

// ADR-0195 decisions 4 to 6.
it.effect.skipIf(databaseUrl === undefined)(
  "waits until everyone in a committee agrees, and refuses who took part",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { database, authorization, teams, tenantId, people, allow, as } =
          yield* accessFixture(client, [
            "admin",
            "seller",
            "drafter",
            "ani",
            "budi",
            "citra",
            "deputy",
          ])

        yield* allow(people.admin, [
          ...Object.values(ApprovalCapabilities),
          ...Object.values(AuthorizationCapabilities),
        ])

        const committee = ["ani", "budi", "citra"] as const

        for (const name of [...committee, "seller", "drafter"] as const) {
          yield* allow(people[name], [approverCapability])
        }

        const approvals = yield* ApprovalService.pipe(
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

        const admin = as(people.admin)
        const team = yield* teams.create({ ...admin, name: "Komite", owner: people.admin })

        const member = (userAccountId: string) => ({ ...admin, teamId: team.id, userAccountId })

        // The seller and the drafter belong to it too, and still decide nothing of their own.
        for (const name of [...committee, "seller", "drafter"] as const) {
          yield* teams.addMember(member(people[name]))
        }

        // ---- Everyone needs a list of people, and the team has to exist.
        const policyOf = (step: { resolver?: string; agreement?: "one" | "all" }) =>
          approvals.configurePolicy({
            reason: "Agreed with finance",
            ...admin,
            subjectType,
            steps: [{ approverCapability, ...step }],
          })

        const resolver = `team:${team.id}`
        assert.deepStrictEqual(
          [
            yield* refusal(policyOf({ agreement: "all" })),
            yield* refusal(policyOf({ agreement: "all", resolver: `team:${uuidv7()}` })),
          ],
          ["a step where everyone must agree needs a resolver that names them", "unknown team"],
        )

        const draftId = (yield* policyOf({ agreement: "all", resolver })).draft!.id
        yield* approvals.simulatePolicy({ ...admin, draftId })
        yield* approvals.activatePolicy({ ...admin, draftId })

        const submit = Effect.suspend(() =>
          approvals
            .submit({
              ...as(people.seller),
              subjectType,
              subjectId: uuidv7(),
              legalEntityId: null,
              amount: "500.00",
              currency: null,
              contributors: [people.drafter],
              reason: "Diskon besar",
            })
            .pipe(Effect.map(({ id }) => id)),
        )

        const decide = (
          who: string,
          requestId: string,
          decision: "approve" | "reject" = "approve",
          reason: string = "Setuju",
        ) => approvals.decide({ ...as(who), requestId, decision, reason })

        const now = (requestId: string) =>
          Effect.map(approvals.list(admin), (requests) => {
            const { status, steps } = requests.find(({ id }) => id === requestId)!
            const { awaiting, agreements, noApprover } = steps[0]!

            return {
              status,
              awaiting: awaiting?.toSorted() ?? null,
              agreed: agreements.map((agreement) => agreement.member),
              noApprover,
            }
          })

        // ---- Two agreements are not enough; the third passes it.
        const { ani, budi, citra, deputy } = people
        const first = yield* submit
        assert.deepStrictEqual(yield* now(first), {
          status: "pending",
          awaiting: [ani, budi, citra].toSorted(),
          agreed: [],
          noApprover: false,
        })
        assert.deepStrictEqual(
          [
            yield* refusal(decide(people.seller, first)),
            yield* refusal(decide(people.drafter, first)),
          ],
          // The list never names who asks, so there they are not on it at all.
          ["ApproverNotDesignated", "SelfApprovalForbidden"],
        )

        yield* decide(ani, first)
        assert.strictEqual(yield* refusal(decide(ani, first)), "DistinctApproverRequired")

        // A delegate agrees for one person, not for two.
        for (const delegator of [budi, citra]) {
          yield* approvals.createDelegation({
            ...as(delegator),
            delegate: deputy,
            capability: approverCapability,
            validFrom: "1970-01-01",
            validTo: "1970-01-31",
            reason: "Cuti",
          })
        }

        yield* decide(deputy, first)
        assert.strictEqual(yield* refusal(decide(deputy, first)), "DistinctApproverRequired")
        assert.deepStrictEqual(yield* now(first), {
          status: "pending",
          awaiting: [citra],
          agreed: [ani, budi],
          noApprover: false,
        })
        assert.strictEqual((yield* decide(citra, first)).status, "approved")

        // ---- Two at once are both counted, and exactly one of them passes the request.
        const together = yield* submit
        yield* Effect.all(
          [ani, budi, citra].map((who) => decide(who, together)),
          { concurrency: "unbounded" },
        )
        assert.strictEqual((yield* now(together)).status, "approved")

        // ---- One rejection ends it, and says why.
        const refused = yield* submit
        yield* decide(ani, refused)
        assert.strictEqual(
          yield* refusal(approvals.decide({ ...as(budi), requestId: refused, decision: "reject" })),
          "ApprovalReasonRequired",
        )
        assert.strictEqual(
          (yield* decide(budi, refused, "reject", "Margin habis")).status,
          "rejected",
        )
        assert.strictEqual(yield* refusal(decide(citra, refused)), "ApprovalAlreadyDecided")

        // ---- Someone who leaves holds it up, and naming the committee again completes it.
        const stuck = yield* submit
        yield* decide(ani, stuck)
        yield* decide(budi, stuck)
        const resolve = approvals.resolveApprovers({ ...admin, requestId: stuck })
        assert.strictEqual(yield* refusal(resolve), "ApproversAlreadyResolved")
        yield* teams.removeMember(member(citra))
        yield* authorization.suspendMember({ tenantId, userAccountId: citra })
        assert.isTrue((yield* now(stuck)).noApprover)

        const completed = yield* resolve
        assert.deepStrictEqual([completed.status, completed.decidedBy], ["approved", budi])

        // ---- The day of a person shows each agreement once, also one that did not pass a step.
        const { decided } = yield* approvals.personDay({
          ...admin,
          principal: as(people.admin).principal,
          date: "2026-01-01",
          timeZone: "UTC",
        })

        assert.deepStrictEqual(decided, [])
        yield* allow(ani, [ApprovalCapabilities.requestRead])
        const today = new Date().toISOString().slice(0, 10)
        const day = yield* approvals.personDay({ ...as(ani), date: today, timeZone: "UTC" })
        assert.deepStrictEqual(
          day.decided.map(({ request }) => request.id).toSorted(),
          [first, together, refused, stuck].toSorted(),
        )

        // ---- The database keeps the rule too.
        const own = yield* Effect.promise(() =>
          client`update approvals.approval_requests set decided_by = ${people.drafter}
            where id = ${first}`.then(
            () => "changed",
            () => "refused",
          ),
        )

        assert.strictEqual(own, "refused")
      }),
    ),
  { timeout: 120_000 },
)
