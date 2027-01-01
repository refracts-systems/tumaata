import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { Sql } from "postgres"

import { ApprovalResolversLive } from "../../erp/runtime/adapters/approval-resolvers.ts"
import { IdentityMembershipAccessLive } from "../../erp/runtime/adapters/identity-membership-access.ts"
import { Database, uuidv7 } from "../../framework/foundation/mod.ts"
import {
  ApprovalAlreadyDecided,
  ApprovalCapabilities,
  ApprovalDraftNotFound,
  ApprovalPolicyInvalid,
  ApprovalService,
  ApprovalRequestNotFound,
  ApprovalSimulationRequired,
  ApprovalsLive,
  ApprovalWithdrawalForbidden,
  ApproverNotDesignated,
  ApproversAlreadyResolved,
  SelfApprovalForbidden,
} from "../../framework/modules/approvals/mod.ts"
import {
  AuthorizationDenied,
  AuthorizationService,
  type CapabilityType,
} from "../../framework/modules/authorization/mod.ts"
import {
  IdentityAuthorizationDenied,
  IdentityCapabilities,
  ManagedMemberNotFound,
  ManagerNotActiveMember,
  MembershipManagerService,
  MembershipManagersLive,
  SelfManagerForbidden,
} from "../../framework/modules/identity/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const subjectType = "procurement.purchase_order"
const approve = "procurement.purchase_order.approve" satisfies CapabilityType
const confirm = "procurement.purchase_order.confirm" satisfies CapabilityType
const byManager = { above: "100.00", approverCapability: approve, resolver: "direct_manager" }

/** An administrator, a buyer whose manager is `boss`, and an orphan without one. */
const setup = Effect.fnUntraced(function* (client: Sql) {
  const { database, authorization, tenantId, people, allow, as } = yield* accessFixture(client, [
    "admin",
    "buyer",
    "boss",
    "other",
    "deputy",
    "orphan",
  ])

  yield* allow(people.admin, [
    ApprovalCapabilities.policyRead,
    ApprovalCapabilities.policyConfigure,
    ApprovalCapabilities.requestRead,
    IdentityCapabilities.membershipManagerSet,
    IdentityCapabilities.directoryRead,
  ])
  yield* allow(people.boss, [approve])
  yield* allow(people.other, [approve])

  const platform = Layer.merge(
    Layer.succeed(Database, database),
    Layer.succeed(AuthorizationService, authorization),
  )

  const managersLayer = MembershipManagersLive.pipe(
    Layer.provide(IdentityMembershipAccessLive),
    Layer.provide(platform),
  )

  const approvalsLayer = ApprovalsLive.pipe(
    Layer.provide(ApprovalResolversLive),
    Layer.provide(Layer.merge(platform, managersLayer)),
  )

  const { approvals, managers } = yield* Effect.all({
    approvals: ApprovalService,
    managers: MembershipManagerService,
  }).pipe(Effect.provide(Layer.merge(approvalsLayer, managersLayer)))

  const admin = as(people.admin)

  const setManager = (userAccountId: string, managerId: string | null) =>
    managers.set({ ...admin, userAccountId, managerId })

  const submit = (requester: string, amount = "500.00") =>
    approvals.submit({
      ...as(requester),
      subjectType,
      subjectId: uuidv7(),
      legalEntityId: null,
      amount,
      currency: null,
      reason: "order",
    })

  const decide = (who: string, requestId: string, decision: "approve" | "reject" = "approve") =>
    approvals.decide({ ...as(who), requestId, decision, reason: "checked" })

  /** Puts these steps into use, through the draft and its simulation. */
  const usePolicy = Effect.fnUntraced(function* (steps: ReadonlyArray<typeof byManager>) {
    const { draft } = yield* approvals.configurePolicy({
      reason: "Agreed with finance",
      ...admin,
      subjectType,
      steps,
    })

    yield* approvals.simulatePolicy({ ...admin, draftId: draft!.id })
    yield* approvals.activatePolicy({ ...admin, draftId: draft!.id })
  })

  yield* setManager(people.buyer, people.boss)

  return {
    approvals,
    managers,
    authorization,
    tenantId,
    people,
    as,
    admin,
    setManager,
    submit,
    decide,
    usePolicy,
  }
})

it.effect.skipIf(databaseUrl === undefined)(
  "keeps one manager per membership, who is another active member",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { managers, authorization, tenantId, people, as, admin, setManager } =
          yield* setup(client)

        // ---- The manager fact.
        assert.strictEqual(
          yield* managers.managerOf({ tenantId, userAccountId: people.buyer }),
          people.boss,
        )
        assert.isNull(yield* managers.managerOf({ tenantId, userAccountId: "background" }))
        assert.instanceOf(
          yield* Effect.flip(setManager(people.buyer, people.buyer)),
          SelfManagerForbidden,
        )
        assert.instanceOf(
          yield* Effect.flip(setManager(people.buyer, uuidv7())),
          ManagerNotActiveMember,
        )
        assert.instanceOf(
          yield* Effect.flip(setManager(uuidv7(), people.boss)),
          ManagedMemberNotFound,
        )
        assert.instanceOf(
          yield* Effect.flip(
            managers.set({ ...as(people.boss), userAccountId: people.buyer, managerId: null }),
          ),
          IdentityAuthorizationDenied,
        )
        assert.instanceOf(
          yield* Effect.flip(managers.list(as(people.boss))),
          IdentityAuthorizationDenied,
        )

        // ---- Removing a manager's membership clears the fact.
        yield* authorization.removeMember({ tenantId, userAccountId: people.boss })
        assert.deepStrictEqual(yield* managers.list(admin), [])
        assert.isNull(yield* setManager(people.buyer, null))
      }),
    ),
  { timeout: 120_000 },
)

// ADR-0174: a policy that names a resolver is simulated before it is used.
it.effect.skipIf(databaseUrl === undefined)(
  "keeps a policy with a resolver as a draft until it was simulated",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { approvals, people, as, admin, submit } = yield* setup(client)

        // ---- Without a resolver a policy is used at once; with one it waits as a draft.
        const plain = yield* approvals.configurePolicy({
          reason: "Agreed with finance",
          ...admin,
          subjectType,
          steps: [{ above: "1000.00", approverCapability: approve }],
        })

        assert.deepStrictEqual([plain.steps[0]?.resolver, plain.draft], [null, null])
        assert.instanceOf(
          yield* Effect.flip(
            approvals.configurePolicy({
              reason: "Agreed with finance",
              ...admin,
              subjectType,
              steps: [{ ...byManager, resolver: "cost_centre_owner" }],
            }),
          ),
          ApprovalPolicyInvalid,
        )

        const past = yield* submit(people.buyer, "2000.00")
        yield* submit(people.orphan, "2000.00")
        assert.deepStrictEqual([past.steps[0]?.approvers, past.steps[0]?.noApprover], [null, false])

        const configure = approvals.configurePolicy({
          reason: "Agreed with finance",
          ...admin,
          subjectType,
          steps: [byManager],
        })

        const replaced = (yield* configure).draft!
        const policy = yield* configure
        const draft = { ...admin, draftId: policy.draft!.id }
        assert.deepStrictEqual(policy.steps, plain.steps)

        const required = approvals.isRequired({
          ...as(people.buyer),
          subjectType,
          amount: "500.00",
          legalEntityId: null,
          currency: null,
        })

        assert.isFalse(yield* required)
        assert.deepStrictEqual((yield* submit(people.buyer)).steps, [])

        // ---- Activation needs a simulation of that same draft.
        assert.instanceOf(
          yield* Effect.flip(approvals.simulatePolicy({ ...admin, draftId: replaced.id })),
          ApprovalDraftNotFound,
        )
        assert.instanceOf(
          yield* Effect.flip(approvals.activatePolicy(draft)),
          ApprovalSimulationRequired,
        )

        const simulation = yield* approvals.simulatePolicy(draft)
        assert.strictEqual(simulation.requests, 3)
        assert.deepStrictEqual(simulation.steps, [
          {
            stepNumber: 1,
            requests: 3,
            withoutApprover: 1,
            approvers: [{ userAccountId: people.boss, requests: 2 }],
          },
        ])
        assert.deepStrictEqual(
          (yield* approvals.listPolicies(admin))[0]?.draft?.simulation,
          simulation,
        )

        const active = yield* approvals.activatePolicy(draft)
        assert.deepStrictEqual([active.steps[0]?.resolver, active.draft], ["direct_manager", null])
        assert.isTrue(yield* required)
        assert.instanceOf(
          yield* Effect.flip(approvals.activatePolicy(draft)),
          ApprovalDraftNotFound,
        )

        // ---- One manager cannot decide two steps, and the simulation says so.
        const twice = yield* approvals.configurePolicy({
          reason: "Agreed with finance",
          ...admin,
          subjectType,
          steps: [byManager, { ...byManager, above: "400.00" }],
        })

        const doubled = yield* approvals.simulatePolicy({ ...admin, draftId: twice.draft!.id })
        assert.deepStrictEqual(
          doubled.steps.map((step) => step.requests - step.withoutApprover),
          [2, 0],
        )

        // Steps without a resolver count every holder.
        const open = yield* approvals.configurePolicy({
          reason: "Agreed with finance",
          ...admin,
          subjectType,
          steps: [byManager, { above: "0.00", approverCapability: confirm }],
        })

        const mixed = yield* approvals.simulatePolicy({ ...admin, draftId: open.draft!.id })
        assert.strictEqual(mixed.steps[1]?.withoutApprover, mixed.requests)
      }),
    ),
  { timeout: 120_000 },
)

// ADR-0174: a resolver narrows who decides a step, and an empty answer fails closed.
it.effect.skipIf(databaseUrl === undefined)(
  "sends a step to the requester's manager, frozen, and stops when nobody qualifies",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const {
          approvals,
          authorization,
          tenantId,
          people,
          as,
          admin,
          setManager,
          submit,
          decide,
        } = yield* setup(client)

        const { draft } = yield* approvals.configurePolicy({
          reason: "Agreed with finance",
          ...admin,
          subjectType,
          steps: [byManager],
        })

        yield* approvals.simulatePolicy({ ...admin, draftId: draft!.id })
        yield* approvals.activatePolicy({ ...admin, draftId: draft!.id })

        // ---- Only the manager decides, also after the requester gets another one.
        const first = yield* submit(people.buyer)
        assert.deepStrictEqual(first.steps[0]?.approvers, [people.boss])
        yield* setManager(people.buyer, people.other)
        assert.instanceOf(yield* Effect.flip(decide(people.other, first.id)), ApproverNotDesignated)
        assert.instanceOf(
          yield* Effect.flip(approvals.resolveApprovers({ ...admin, requestId: first.id })),
          ApproversAlreadyResolved,
        )
        assert.strictEqual((yield* decide(people.boss, first.id)).status, "approved")
        assert.instanceOf(
          yield* Effect.flip(approvals.resolveApprovers({ ...admin, requestId: first.id })),
          ApprovalAlreadyDecided,
        )

        // ---- A delegate of the manager decides for them; a delegate of someone else does not.
        const delegate = (from: string, to: string) =>
          approvals.createDelegation({
            ...as(from),
            delegate: to,
            capability: approve,
            validFrom: "1970-01-01",
            validTo: "1970-01-31",
            reason: "leave",
          })

        const second = yield* submit(people.buyer)
        yield* delegate(people.boss, people.deputy)
        assert.instanceOf(yield* Effect.flip(decide(people.deputy, second.id)), AuthorizationDenied)
        // The former manager holds the capability too, and here acts for the present one.
        yield* delegate(people.other, people.boss)
        const decided = yield* decide(people.boss, second.id)
        assert.deepStrictEqual(
          [decided.steps[0]?.decidedBy, decided.steps[0]?.onBehalfOf],
          [people.boss, people.other],
        )

        // A delegation lends only what its giver still holds (ADR-0128 decision 4, ADR-0174).
        const lent = yield* submit(people.buyer)
        yield* Effect.promise(
          async () =>
            await client`delete from "authorization".memberships
              where user_account_id = ${people.other} and capability = ${approve}`,
        )
        assert.instanceOf(yield* Effect.flip(decide(people.boss, lent.id)), ApproverNotDesignated)
        yield* authorization.grant({
          userAccountId: people.other,
          tenantId,
          capability: approve,
        })
        assert.strictEqual((yield* decide(people.boss, lent.id)).status, "approved")

        // ---- Nobody qualifies: no manager, one without the capability, or a suspended one.
        const stuck = yield* submit(people.orphan)
        assert.deepStrictEqual([stuck.status, stuck.steps[0]?.noApprover], ["pending", true])
        assert.instanceOf(yield* Effect.flip(decide(people.boss, stuck.id)), ApproverNotDesignated)

        const waiting = yield* approvals.listWaiting({
          ...admin,
          dueBefore: "2020-01-01T00:00:00.000Z",
        })

        assert.deepStrictEqual(
          waiting.map((item) => [item.requestId, item.noApprover]),
          [[stuck.id, true]],
        )

        const again = approvals.resolveApprovers({ ...admin, requestId: stuck.id })
        assert.instanceOf(
          yield* Effect.flip(
            approvals.resolveApprovers({ ...as(people.boss), requestId: stuck.id }),
          ),
          AuthorizationDenied,
        )
        yield* setManager(people.orphan, people.deputy)
        assert.deepStrictEqual(
          (yield* again).steps.map((step) => [step.approvers, step.noApprover]),
          [[[people.deputy], true]],
        )
        yield* setManager(people.orphan, people.other)
        assert.isFalse((yield* again).steps[0]?.noApprover)

        yield* authorization.suspendMember({ tenantId, userAccountId: people.other })
        const [held] = yield* approvals.list({ ...admin, status: "pending", limit: 1 })
        assert.deepStrictEqual([held?.id, held?.steps[0]?.noApprover], [stuck.id, true])
        yield* authorization.activateMember({ tenantId, userAccountId: people.other })
        assert.strictEqual((yield* decide(people.other, stuck.id)).status, "approved")

        const runs = yield* Effect.promise(
          async () =>
            await client`select members, resolved_by from approvals.approval_step_resolutions
              where request_id = ${stuck.id} order by created_at`,
        )

        assert.deepStrictEqual(
          runs.map((run) => [run["members"], run["resolved_by"]]),
          [
            [[], people.orphan],
            [[people.deputy], people.admin],
            [[people.other], people.admin],
          ],
        )
      }),
    ),
  { timeout: 120_000 },
)

// ADR-0174 decision 5: the requester withdraws, and the subject is submitted again.
it.effect.skipIf(databaseUrl === undefined)(
  "lets the requester withdraw a request nobody can decide, and submit the subject again",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const {
          approvals,
          authorization,
          tenantId,
          people,
          as,
          admin,
          setManager,
          decide,
          usePolicy,
        } = yield* setup(client)

        yield* usePolicy([byManager])

        const subject = { subjectType, subjectId: uuidv7(), legalEntityId: null }

        const ask = (who: string, amount: string) =>
          approvals.submit({ ...as(who), ...subject, amount, currency: null, reason: "order" })

        const withdraw = (who: string, requestId: string) =>
          approvals.withdraw({ ...as(who), requestId })

        const stuck = yield* ask(people.orphan, "500.00")
        assert.isTrue(stuck.steps[0]?.noApprover)

        // ---- Only the requester, while a member, and only a request that exists.
        assert.instanceOf(
          yield* Effect.flip(withdraw(people.buyer, stuck.id)),
          ApprovalWithdrawalForbidden,
        )
        assert.instanceOf(
          yield* Effect.flip(withdraw(people.orphan, uuidv7())),
          ApprovalRequestNotFound,
        )
        yield* authorization.suspendMember({ tenantId, userAccountId: people.orphan })
        assert.instanceOf(
          yield* Effect.flip(withdraw(people.orphan, stuck.id)),
          ApprovalWithdrawalForbidden,
        )
        yield* authorization.activateMember({ tenantId, userAccountId: people.orphan })

        const withdrawn = yield* withdraw(people.orphan, stuck.id)
        assert.deepStrictEqual(
          [
            withdrawn.status,
            withdrawn.decidedBy,
            withdrawn.withdrawnAt === null,
            withdrawn.steps.map((step) => [step.status, step.noApprover]),
          ],
          ["withdrawn", null, false, [["withdrawn", false]]],
        )

        // ---- It no longer counts or waits, and nobody decides or withdraws it.
        assert.isNull(yield* approvals.getForSubject({ ...admin, ...subject }))
        assert.deepStrictEqual(
          yield* approvals.listWaiting({ ...admin, dueBefore: "2100-01-01T00:00:00.000Z" }),
          [],
        )
        assert.instanceOf(
          yield* Effect.flip(withdraw(people.orphan, stuck.id)),
          ApprovalAlreadyDecided,
        )
        assert.instanceOf(
          yield* Effect.flip(approvals.resolveApprovers({ ...admin, requestId: stuck.id })),
          ApprovalAlreadyDecided,
        )

        // ---- The next one has the amount and the manager of this moment.
        yield* setManager(people.orphan, people.boss)
        const again = yield* ask(people.orphan, "650.00")
        assert.notStrictEqual(again.id, stuck.id)
        assert.deepStrictEqual(
          [again.amount, again.steps[0]?.approvers, again.steps[0]?.noApprover],
          ["650.00", [people.boss], false],
        )
        assert.strictEqual((yield* ask(people.orphan, "650.00")).id, again.id)

        const history = yield* approvals.list(admin)
        assert.deepStrictEqual(
          history.map((request) => [request.id, request.status]),
          [
            [again.id, "pending"],
            [stuck.id, "withdrawn"],
          ],
        )

        // ---- The simulation counts the subject once.
        const { draft } = yield* approvals.configurePolicy({
          reason: "Agreed with finance",
          ...admin,
          subjectType,
          steps: [byManager],
        })

        const simulation = yield* approvals.simulatePolicy({ ...admin, draftId: draft!.id })
        assert.strictEqual(simulation.requests, 1)

        // ---- Two people cannot swap roles: who asked first does not decide the second request.
        yield* withdraw(people.orphan, again.id)
        yield* authorization.grant({ userAccountId: people.orphan, tenantId, capability: approve })
        yield* setManager(people.buyer, people.orphan)
        const swapped = yield* ask(people.buyer, "650.00")
        assert.deepStrictEqual(
          [swapped.steps[0]?.approvers, swapped.steps[0]?.noApprover],
          [[people.orphan], true],
        )
        assert.instanceOf(
          yield* Effect.flip(decide(people.orphan, swapped.id)),
          SelfApprovalForbidden,
        )
      }),
    ),
  { timeout: 120_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "withdraws a partly approved request or one without steps, but no decided one",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { approvals, people, as, admin, submit, decide } = yield* setup(client)

        const withdraw = (requestId: string) =>
          approvals.withdraw({ ...as(people.buyer), requestId })

        // No policy covers it, so it has no step.
        const bare = yield* submit(people.buyer)
        assert.deepStrictEqual(bare.steps, [])
        assert.strictEqual((yield* withdraw(bare.id)).status, "withdrawn")

        yield* approvals.configurePolicy({
          reason: "Agreed with finance",
          ...admin,
          subjectType,
          steps: [
            { above: "100.00", approverCapability: approve },
            { above: "400.00", approverCapability: approve },
          ],
        })

        const half = yield* submit(people.buyer)
        yield* decide(people.boss, half.id)
        assert.deepStrictEqual(
          (yield* withdraw(half.id)).steps.map((step) => [step.status, step.decidedBy]),
          [
            ["approved", people.boss],
            ["withdrawn", null],
          ],
        )

        // Asked again, the subject starts at the first step.
        const { subjectId } = half

        const again = yield* approvals.submit({
          ...as(people.buyer),
          subjectType,
          subjectId,
          legalEntityId: null,
          amount: "500.00",
          currency: null,
          reason: "order",
        })

        assert.deepStrictEqual(
          again.steps.map((step) => step.status),
          ["pending", "pending"],
        )

        yield* decide(people.boss, again.id)
        const approved = yield* decide(people.other, again.id)
        const rejected = yield* decide(people.boss, (yield* submit(people.buyer)).id, "reject")
        assert.deepStrictEqual([approved.status, rejected.status], ["approved", "rejected"])

        for (const { id } of [approved, rejected]) {
          assert.instanceOf(yield* Effect.flip(withdraw(id)), ApprovalAlreadyDecided)
        }
      }),
    ),
  { timeout: 120_000 },
)

// ADR-0161: one person's day; what waits agrees with what deciding would accept.
it.effect.skipIf(databaseUrl === undefined)(
  "recaps what a person decided on a date and what waits for them",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { approvals, authorization, tenantId, people, as, admin, submit, decide } =
          yield* setup(client)

        for (const userAccountId of [people.boss, people.deputy, people.other]) {
          yield* authorization.grant({
            tenantId,
            userAccountId,
            capability: ApprovalCapabilities.requestRead,
          })
        }

        yield* approvals.configurePolicy({
          reason: "Agreed with finance",
          ...admin,
          subjectType,
          steps: [
            { above: "100.00", approverCapability: approve },
            { above: "400.00", approverCapability: approve },
          ],
        })

        const dayOf = (who: string, date = "2027-01-11", timeZone = "Asia/Jakarta") =>
          approvals.personDay({ ...as(who), date, timeZone })

        const waitingFor = (who: string) =>
          Effect.map(dayOf(who), (day) => day.waiting.map((request) => request.id))

        assert.instanceOf(yield* Effect.flip(dayOf(people.buyer)), AuthorizationDenied)

        const small = yield* submit(people.buyer, "200.00")
        const large = yield* submit(people.buyer, "500.00")
        const own = yield* submit(people.boss, "200.00")

        // ---- Not one's own; a delegate sees what they may decide for someone else.
        assert.deepStrictEqual(yield* waitingFor(people.boss), [small.id, large.id])
        assert.deepStrictEqual(yield* waitingFor(people.other), [small.id, large.id, own.id])
        assert.deepStrictEqual(yield* waitingFor(people.deputy), [])

        yield* approvals.createDelegation({
          ...as(people.boss),
          delegate: people.deputy,
          capability: approve,
          validFrom: "1970-01-01",
          validTo: "1970-01-31",
          reason: "leave",
        })

        // Not the request of the person they act for.
        assert.deepStrictEqual(yield* waitingFor(people.deputy), [small.id, large.id])
        assert.instanceOf(yield* Effect.flip(decide(people.deputy, own.id)), SelfApprovalForbidden)

        // ---- A decided request is gone, and so is the second step for who decided the first.
        yield* decide(people.boss, small.id)
        yield* decide(people.boss, large.id)
        assert.deepStrictEqual(yield* waitingFor(people.boss), [])
        assert.deepStrictEqual(yield* waitingFor(people.deputy), [])
        assert.deepStrictEqual(yield* waitingFor(people.other), [large.id, own.id])

        // ---- The date is the tenant's: 18:00 UTC is already the next day in Jakarta.
        const decidedAt = (requestId: string, at: string) =>
          Effect.promise(
            async () =>
              await client`update approvals.approval_request_steps set decided_at = ${at}
                where request_id = ${requestId} and decided_by is not null`,
          )

        yield* decidedAt(small.id, "2027-01-10T16:59:59.000Z")
        yield* decidedAt(large.id, "2027-01-10T17:00:00.000Z")

        const decidedOn = (date: string, timeZone?: string) =>
          Effect.map(dayOf(people.boss, date, timeZone), (day) =>
            day.decided.map((item) => [item.request.id, item.stepNumber, item.request.status]),
          )

        assert.deepStrictEqual(yield* decidedOn("2027-01-11"), [[large.id, 1, "pending"]])
        assert.deepStrictEqual(yield* decidedOn("2027-01-10"), [[small.id, 1, "approved"]])
        assert.deepStrictEqual(yield* decidedOn("2027-01-10", "UTC"), [
          [large.id, 1, "pending"],
          [small.id, 1, "approved"],
        ])
        assert.deepStrictEqual((yield* dayOf(people.other)).decided, [])
        assert.isFalse((yield* dayOf(people.other)).moreWaiting)
      }),
    ),
  { timeout: 120_000 },
)
