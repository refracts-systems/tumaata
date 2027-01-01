import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  SituationsCapabilities,
  SituationsService,
  WorkingCalendarLive,
} from "../../erp/modules/situations/mod.ts"
import { ApprovalDeadlinesLive } from "../../erp/runtime/adapters/approval-deadlines.ts"
import { Database, uuidv7 } from "../../framework/foundation/mod.ts"
import {
  ApprovalCapabilities,
  ApprovalDeadlines,
  ApprovalService,
  ApprovalsLive,
} from "../../framework/modules/approvals/mod.ts"
import {
  AuthorizationService,
  type CapabilityType,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const approve = "procurement.purchase_order.approve" satisfies CapabilityType
const release = "quality.inspection.release" satisfies CapabilityType
const subjectType = "sales.test_order"
const hour = 3_600_000

// ADR-0218. A working day is one hour here, so that the due times are exact.
it.effect.skipIf(databaseUrl === undefined)(
  "gives each step its own deadline from the moment its turn comes, and names who can decide it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { database, authorization, tenantId, people, allow, as } = yield* accessFixture(
          client,
          ["admin", "buyer", "first", "second", "deputy", "drafter"],
        )

        const { legalEntityId } = yield* Effect.promise(() =>
          seedLegalEntity(client, tenantId, "PT Tenggat"),
        )

        const admin = as(people.admin)
        yield* allow(people.admin, [
          ApprovalCapabilities.policyConfigure,
          ApprovalCapabilities.requestRead,
        ])
        yield* allow(people.first, [approve])
        yield* allow(people.drafter, [approve])
        yield* allow(people.buyer, [approve])
        yield* allow(people.second, [release])

        const approvals = yield* ApprovalService.pipe(
          Effect.provide(
            ApprovalsLive.pipe(
              Layer.provide(
                Layer.mergeAll(
                  Layer.succeed(Database, database),
                  Layer.succeed(AuthorizationService, authorization),
                  Layer.succeed(ApprovalDeadlines, {
                    dueAfter: ({ from, workingDays }) =>
                      Effect.succeed(new Date(from.getTime() + workingDays * hour)),
                  }),
                ),
              ),
            ),
          ),
        )

        const policy = (withinDays: number) =>
          approvals.configurePolicy({
            reason: "Agreed with finance",
            ...admin,
            subjectType,
            steps: [{ approverCapability: approve }, { approverCapability: release, withinDays }],
          })

        // A step that names no number of days has two.
        assert.deepStrictEqual(
          (yield* policy(5)).steps.map((step) => step.withinDays),
          [2, 5],
        )

        const request = yield* approvals.submit({
          ...as(people.buyer),
          subjectType,
          subjectId: uuidv7(),
          legalEntityId,
          amount: "100.00",
          currency: null,
          contributors: [people.drafter],
          reason: "order",
        })

        const [first, second] = request!.steps
        assert.isNull(second!.dueAt)

        const late = (dueBefore: number) =>
          approvals.listWaiting({ ...admin, dueBefore: new Date(dueBefore).toISOString() })

        const firstDue = Date.parse(first!.dueAt!)
        assert.deepStrictEqual(yield* late(firstDue), [])

        // The requester and who drafted it hold the capability and can decide nothing.
        const waiting = (yield* late(firstDue + 1))[0]!
        assert.deepStrictEqual(
          [waiting.requestId, waiting.stepNumber, waiting.dueAt, waiting.candidates],
          [request!.id, 1, first!.dueAt, [people.first]],
        )
        assert.strictEqual(firstDue - Date.parse(waiting.requestedAt), 2 * hour)

        // A later policy changes no request in flight.
        yield* policy(9)

        const passed = yield* approvals.decide({
          ...as(people.first),
          requestId: request!.id,
          decision: "approve",
        })

        // The first step keeps the time it was due; the second counts from the first decision.
        const next = passed.steps[1]!
        assert.strictEqual(passed.steps[0]!.dueAt, first!.dueAt)
        assert.strictEqual(
          Date.parse(next.dueAt!) - Date.parse(passed.steps[0]!.decidedAt!),
          5 * hour,
        )

        yield* approvals.createDelegation({
          ...as(people.second),
          delegate: people.deputy,
          capability: release,
          validFrom: "1970-01-01",
          validTo: "1970-01-02",
          reason: "Cuti",
        })

        assert.deepStrictEqual(yield* late(Date.parse(next.dueAt!)), [])
        assert.deepStrictEqual(
          (yield* late(Date.parse(next.dueAt!) + 1)).map((item) => [
            item.stepNumber,
            item.candidates.toSorted(),
          ]),
          [[2, [people.second, people.deputy].toSorted()]],
        )

        // The database keeps the limit too.
        const refused = yield* Effect.tryPromise({
          try: () => client`update approvals.approval_policy_steps set within_days = 0`,
          catch: String,
        }).pipe(Effect.flip)

        assert.include(refused, "approval_policy_steps_within_days_check")
      }),
    ),
  { timeout: 120_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "counts a deadline in the working hours of the document's legal entity",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { database, tenantId } = yield* accessFixture(client, ["admin"])

        const { legalEntityId } = yield* Effect.promise(() =>
          seedLegalEntity(client, tenantId, "PT Libur"),
        )

        yield* Effect.promise(
          () => client`
            insert into situations.non_working_days (tenant_id, legal_entity_id, day, name)
            values (${tenantId}, ${legalEntityId}, '2026-10-05', 'Libur')
          `,
        )

        const deadlines = yield* ApprovalDeadlines.pipe(
          Effect.provide(
            ApprovalDeadlinesLive.pipe(
              Layer.provide(WorkingCalendarLive),
              Layer.provide(Layer.succeed(Database, database)),
            ),
          ),
        )

        const friday = new Date("2026-10-02T09:00:00.000Z")

        const due = (entity: string | null) =>
          deadlines
            .dueAfter({ tenantId, legalEntityId: entity, from: friday, workingDays: 1 })
            .pipe(Effect.map((at) => at.toISOString()))

        // Monday is a holiday of this legal entity, so its step has until Tuesday.
        assert.strictEqual(yield* due(legalEntityId), "2026-10-06T09:00:00.000Z")
        assert.strictEqual(yield* due(null), "2026-10-05T09:00:00.000Z")
      }),
    ),
  { timeout: 120_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "tells who can decide a late step, and the followers of the flow of its document",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "buyer",
          "approver",
          "selling",
          "buying",
        ])

        const { legalEntityId } = yield* Effect.promise(() =>
          seedLegalEntity(client, tenantId, "PT Situasi"),
        )

        yield* allow(people.admin, [
          ApprovalCapabilities.policyConfigure,
          ApprovalCapabilities.requestRead,
          SituationsCapabilities.situationDetect,
          SituationsCapabilities.situationRead,
        ])
        yield* allow(people.approver, [approve, SituationsCapabilities.situationRead])
        yield* allow(people.selling, [SituationsCapabilities.situationRead])
        yield* allow(people.buying, [SituationsCapabilities.situationRead])

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService
          const situations = yield* SituationsService

          yield* situations.follow({ ...as(people.selling), flowType: "order_to_cash" })
          yield* situations.follow({ ...as(people.buying), flowType: "procure_to_pay" })

          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...as(people.admin),
            subjectType,
            steps: [{ approverCapability: approve, withinDays: 1 }],
          })

          const request = yield* approvals.submit({
            ...as(people.buyer),
            subjectType,
            subjectId: uuidv7(),
            legalEntityId,
            amount: "100.00",
            currency: null,
            reason: "order",
          })

          const detect = (at: number) =>
            situations.detect({
              ...as(people.admin),
              legalEntityId,
              type: "approval_waiting",
              at: new Date(at).toISOString(),
            })

          const told = (person: string) =>
            situations
              .listInbox(as(person))
              .pipe(Effect.map((items) => items.map((item) => item.subjectId)))

          const due = Date.parse(request!.steps[0]!.dueAt!)
          yield* detect(due)
          assert.deepStrictEqual(yield* told(people.approver), [])

          yield* detect(due + 1)
          assert.deepStrictEqual(yield* told(people.approver), [request!.id])
          assert.deepStrictEqual(yield* told(people.selling), [request!.id])
          assert.deepStrictEqual(yield* told(people.buying), [])

          assert.deepStrictEqual(
            (yield* situations.list(as(people.admin))).map(({ flow }) => flow),
            ["order_to_cash"],
          )
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }),
    ),
  { timeout: 120_000 },
)
