import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { uuidv7 } from "../../../framework/foundation/mod.ts"
import { runMigrations } from "../../../framework/platform/mod.ts"
import { ApprovalCapabilities, ApprovalService } from "../../../framework/modules/approvals/mod.ts"
import { erpChainLayers } from "../../../tests/support/erp-layers.ts"
import { seedErpFixture } from "../../../tests/support/erp-fixture.ts"
import { withTemporaryDatabase } from "../../../tests/support/postgres-database.ts"
import { unusedService } from "../../../tests/support/unused-service.ts"
import { AccountingService, type AccountingServiceContract } from "../../modules/accounting/mod.ts"
import { BillingCapabilities } from "../../modules/billing/mod.ts"
import { ProcessLive } from "../../modules/process/mod.ts"
import { SettlementCapabilities } from "../../modules/settlement/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../modules/situations/mod.ts"
import { runSituationsJobsOnce } from "./situations-jobs.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "sit-worker", sessionId: "sit-worker-session" }

// ADR-0129 decisions 2 and 4: detection jobs reschedule themselves; escalation runs on the job table.
it.effect.skipIf(databaseUrl === undefined)(
  "runs each detector once per window and advances a due escalation run",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...Object.values(ApprovalCapabilities),
          ...Object.values(BillingCapabilities),
          ...Object.values(SettlementCapabilities),
          ...Object.values(SituationsCapabilities),
        ].map((capability) => ({ userAccountId: principal.userAccountId, tenantId, capability }))

        const accounting = Layer.succeed(
          AccountingService,
          unusedService<AccountingServiceContract>("accounting"),
        )

        const chain = erpChainLayers(client, grants)

        const runtime = Layer.mergeAll(
          chain,
          accounting,
          ProcessLive.pipe(Layer.provide(Layer.merge(chain, accounting))),
        )

        const pass = runSituationsJobsOnce({
          tenantId,
          workerId: "situations-test-worker",
          principal,
          legalEntityIds: [legalEntityId],
          windowMs: 3_600_000,
        })

        const rows = <Row extends object>(query: PromiseLike<ReadonlyArray<Row>>) =>
          Effect.promise(async () => await query)

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService

          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            principal,
            tenantId,
            subjectType: "test.waiting",
            threshold: "100.00",
            approverCapability: "procurement.purchase_order.approve",
          })

          yield* approvals.submit({
            principal: { userAccountId: "sit-requester", sessionId: "sit-requester-session" },
            tenantId,
            subjectType: "test.waiting",
            subjectId: uuidv7(),
            legalEntityId: null,
            amount: "300.00",
            currency: null,
            reason: "order",
          })

          yield* rows(
            client`update approvals.approval_request_steps set due_at = now() - interval '28 days' returning request_id`,
          )

          assert.strictEqual((yield* pass).ran, 23)

          const detectors = yield* rows(
            client<{ status: string; count: string }[]>`
              select status::text, count(*)::text as count from process.jobs
              where job_type = 'situations.situation.detect' group by status
            `,
          )

          // One run of each detector, fourteen of the legal entity and nine of the tenant, and each has scheduled its next window.
          assert.deepStrictEqual(detectors.map((row) => `${row.status}:${row.count}`).toSorted(), [
            "completed:23",
            "pending:23",
          ])

          // The screen can say when each detector ran and runs again.
          const situations = yield* SituationsService
          const times = yield* situations.detectionTimes({ principal, tenantId, legalEntityId })
          assert.lengthOf(times, 14)

          for (const { lastRunAt, nextRunAt } of times) {
            assert.isNotNull(lastRunAt)
            assert.isAbove(Date.parse(nextRunAt!), Date.parse(lastRunAt!))
          }

          const elsewhere = yield* situations.detectionTimes({
            principal,
            tenantId,
            legalEntityId: uuidv7(),
          })

          assert.deepStrictEqual(
            elsewhere.flatMap(({ lastRunAt, nextRunAt }) => [lastRunAt, nextRunAt]),
            Array.from({ length: 28 }, () => null),
          )

          const [opened] = yield* rows(
            client<{ id: string; escalation_level: number }[]>`
              select id, escalation_level from situations.situations
            `,
          )

          assert.strictEqual(opened!.escalation_level, 0)

          // Nothing is due yet: a second pass runs no job.
          assert.strictEqual((yield* pass).ran, 0)

          // Bring the run's due time forward, as the passing of working days would.
          yield* rows(client`
            update situations.situations set escalation_due_at = now() - interval '1 minute'
          `)
          yield* rows(client`
            update process.jobs set scheduled_at = now() - interval '1 minute'
            where job_type = 'situations.escalation.advance'
          `)

          assert.strictEqual((yield* pass).ran, 1)

          const [escalated] = yield* rows(
            client<{ escalation_level: number }[]>`
              select escalation_level from situations.situations
            `,
          )

          assert.strictEqual(escalated!.escalation_level, 1)

          // The next step of the run is scheduled for the supervisor.
          const next = yield* rows(
            client<{ level: string }[]>`
              select payload->>'level' as level from process.jobs
              where job_type = 'situations.escalation.advance' and status = 'pending'
            `,
          )

          assert.deepStrictEqual(
            next.map((row) => row.level),
            ["1"],
          )
        }).pipe(Effect.provide(runtime))
      }),
    ),
)
