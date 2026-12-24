import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import type { Sql } from "postgres"

import { Database, uuidv7 } from "../../../../framework/foundation/mod.ts"
import { makePostgresDatabase, runMigrations } from "../../../../framework/platform/mod.ts"
import { bindCustomerToLegalEntity } from "../../../../tests/support/erp-fixture.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import {
  AccountingCapabilities,
  AccountingService,
  makeAccountingService,
} from "../../accounting/mod.ts"
import {
  AuthorizationDenied,
  AuthorizationService,
  makeAuthorizationTestLayer,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  makeInventoryService,
} from "../../inventory/mod.ts"
import {
  EventEnvelope,
  makeMessagingService,
  MessagingService,
} from "../../../../framework/modules/messaging/mod.ts"
import { makePartyService, PartyCapabilities } from "../../party/mod.ts"
import { makeSalesService, SalesCapabilities, SalesService } from "../../sales/mod.ts"
import {
  makeProcessService,
  OrderConfirmationCompletedEventPayload,
  OrderConfirmationPayload,
  OrderConfirmationResult,
  ProcessCapabilities,
  ProcessJob,
  ProcessLifecycleJobPriority,
  ProcessOrderConfirmationCompletedEvent,
  ProcessPostCommitJobPayload,
  ProcessPostCommitJobTypes,
  ProcessWorkflowTypes,
  WorkflowManualRecoveryRequired,
  WorkflowResultCorrupt,
  WorkflowRun,
} from "../mod.ts"
import type {
  OutboxEventRow,
  ProcessJobRow,
  WorkflowRunRow,
} from "../../../../tests/support/sql-row.ts"
import { postgresCode, postgresConstraint } from "../../../../tests/support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]

const postgresFailure = <A>(effect: () => Promise<A>) =>
  Effect.tryPromise({ try: effect, catch: (cause) => cause }).pipe(Effect.flip)

const principal = { userAccountId: "order-confirmation", sessionId: "session" }

const capabilities = [
  PartyCapabilities.partyCreate,
  PartyCapabilities.legalEntityCreate,
  PartyCapabilities.branchCreate,
  SalesCapabilities.customerCreate,
  SalesCapabilities.orderCreate,
  SalesCapabilities.orderConfirm,
  SalesCapabilities.orderRead,
  InventoryCapabilities.warehouseCreate,
  InventoryCapabilities.itemCreate,
  InventoryCapabilities.stockReceive,
  InventoryCapabilities.stockReserve,
  AccountingCapabilities.legalEntityConfigure,
  AccountingCapabilities.accountCreate,
  AccountingCapabilities.revenueConfigure,
  AccountingCapabilities.periodOpen,
  AccountingCapabilities.revenuePost,
  ProcessCapabilities.orderConfirmationRecover,
  ProcessCapabilities.orderConfirmationManualRecovery,
] as const

const readCounts = (client: Sql, tenantId: string) =>
  client<{ workflow_runs: string; events: string; jobs: string }[]>`
    select
      (select count(*)::text from process.workflow_runs where tenant_id = ${tenantId}) as workflow_runs,
      (select count(*)::text from messaging.event_outbox where tenant_id = ${tenantId}) as events,
      (select count(*)::text from process.jobs where tenant_id = ${tenantId}) as jobs
  `

it.effect.skipIf(databaseUrl === undefined)(
  "rejects contradictory workflow state metadata in PostgreSQL",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)

        const [tenant] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into auth.tenants (slug) values (${uuidv7()}) returning id
          `,
        )

        const aggregateId = uuidv7()

        const nonRunningWorkflow = yield* postgresFailure(
          () =>
            client`
            insert into process.workflow_runs
              (tenant_id, workflow_type, idempotency_key, aggregate_id, status, payload,
               result, completed_at)
            values
              (${tenant!.id}, 'sales.order.confirmation', 'invalid-initial-workflow',
               ${aggregateId}, 'succeeded', '{}'::jsonb, '{}'::jsonb, now())
          `,
        )

        const nonPendingJob = yield* postgresFailure(
          () =>
            client`
            insert into process.jobs
              (tenant_id, job_type, idempotency_key, status, lease_until, lease_owner,
               lease_token, payload, correlation_id)
            values
              (${tenant!.id}, 'process.order_confirmation.post_commit', 'invalid-initial-job',
               'leased', now() + interval '1 minute', 'initial-worker', ${uuidv7()},
               '{}'::jsonb, 'initial-correlation')
          `,
        )

        const unknownWorkflowType = yield* postgresFailure(
          () =>
            client`
            insert into process.workflow_runs
              (tenant_id, workflow_type, idempotency_key, aggregate_id, status, payload)
            values
              (${tenant!.id}, 'sales.order.unknown', 'invalid-workflow-type',
               ${aggregateId}, 'running', '{}'::jsonb)
          `,
        )

        const emptyWorkflowIdempotency = yield* postgresFailure(
          () =>
            client`
            insert into process.workflow_runs
              (tenant_id, workflow_type, idempotency_key, aggregate_id, status, payload)
            values
              (${tenant!.id}, 'sales.order.confirmation', '   ', ${aggregateId}, 'running',
               '{}'::jsonb)
          `,
        )

        const unknownJobType = yield* postgresFailure(
          () =>
            client`
            insert into process.jobs
              (tenant_id, job_type, idempotency_key, payload, correlation_id)
            values
              (${tenant!.id}, 'process.unknown.post_commit', 'invalid-job-type', '{}'::jsonb,
               'invalid-job-type')
          `,
        )

        const emptyJobIdempotency = yield* postgresFailure(
          () =>
            client`
            insert into process.jobs
              (tenant_id, job_type, idempotency_key, payload, correlation_id)
            values
              (${tenant!.id}, 'process.order_confirmation.post_commit', '   ', '{}'::jsonb,
               'correlation')
          `,
        )

        const emptyJobCorrelation = yield* postgresFailure(
          () =>
            client`
            insert into process.jobs
              (tenant_id, job_type, idempotency_key, payload, correlation_id)
            values
              (${tenant!.id}, 'process.order_confirmation.post_commit',
               'empty-job-correlation', '{}'::jsonb, '   ')
          `,
        )

        const invalidJobLease = yield* postgresFailure(
          () =>
            client`
            insert into process.jobs
              (tenant_id, job_type, idempotency_key, status, lease_until, payload, correlation_id)
            values
              (${tenant!.id}, 'process.order_confirmation.post_commit', 'invalid-job-lease',
               'pending', now(), '{}'::jsonb, 'correlation')
          `,
        )

        const invalidJobCompletion = yield* postgresFailure(
          () =>
            client`
            insert into process.jobs
              (tenant_id, job_type, idempotency_key, status, completed_at, payload, correlation_id)
            values
              (${tenant!.id}, 'process.order_confirmation.post_commit', 'invalid-job-completion',
               'pending', now(), '{}'::jsonb, 'correlation')
          `,
        )

        const runningRecovery = yield* postgresFailure(
          () =>
            client`
            insert into process.workflow_runs
              (tenant_id, workflow_type, idempotency_key, aggregate_id, status, payload,
               recovery_reason)
            values
              (${tenant!.id}, 'sales.order.confirmation', 'invalid-running-recovery',
               ${aggregateId}, 'running', '{}'::jsonb, 'unexpected')
          `,
        )

        const succeededRecovery = yield* postgresFailure(
          () =>
            client`
            insert into process.workflow_runs
              (tenant_id, workflow_type, idempotency_key, aggregate_id, status, payload,
               result, recovery_reason, completed_at)
            values
              (${tenant!.id}, 'sales.order.confirmation', 'invalid-succeeded-recovery',
               ${aggregateId}, 'succeeded', '{}'::jsonb, '{}'::jsonb, 'unexpected', now())
          `,
        )

        const completedRecovery = yield* postgresFailure(
          () =>
            client`
            insert into process.workflow_runs
              (tenant_id, workflow_type, idempotency_key, aggregate_id, status, payload,
               recovery_reason, completed_at)
            values
              (${tenant!.id}, 'sales.order.confirmation', 'invalid-completed-recovery',
               ${aggregateId}, 'manual_recovery', '{}'::jsonb,
               'operator review required', now())
          `,
        )

        assert.strictEqual(postgresCode(nonRunningWorkflow), "23514")
        assert.strictEqual(
          postgresConstraint(nonRunningWorkflow),
          "workflow_runs_state_transition_check",
        )
        assert.strictEqual(postgresCode(nonPendingJob), "23514")
        assert.strictEqual(postgresConstraint(nonPendingJob), "process_jobs_state_transition_check")
        assert.strictEqual(postgresCode(unknownWorkflowType), "23514")
        assert.strictEqual(postgresConstraint(unknownWorkflowType), "workflow_runs_type_check")
        assert.strictEqual(postgresCode(emptyWorkflowIdempotency), "23514")
        assert.strictEqual(
          postgresConstraint(emptyWorkflowIdempotency),
          "workflow_runs_idempotency_key_check",
        )
        assert.strictEqual(postgresCode(unknownJobType), "23514")
        assert.strictEqual(postgresConstraint(unknownJobType), "process_jobs_type_check")
        assert.strictEqual(postgresCode(emptyJobIdempotency), "23514")
        assert.strictEqual(
          postgresConstraint(emptyJobIdempotency),
          "process_jobs_idempotency_key_check",
        )
        assert.strictEqual(postgresCode(emptyJobCorrelation), "23514")
        assert.strictEqual(
          postgresConstraint(emptyJobCorrelation),
          "process_jobs_correlation_id_check",
        )
        assert.strictEqual(postgresCode(invalidJobLease), "23514")
        assert.strictEqual(postgresConstraint(invalidJobLease), "process_jobs_lease_state_check")
        assert.strictEqual(postgresCode(invalidJobCompletion), "23514")
        assert.strictEqual(postgresConstraint(invalidJobCompletion), "process_jobs_state_check")
        assert.strictEqual(postgresCode(runningRecovery), "23514")
        assert.strictEqual(postgresConstraint(runningRecovery), "workflow_runs_state_check")

        for (const failure of [succeededRecovery, completedRecovery]) {
          assert.strictEqual(postgresCode(failure), "23514")
          assert.strictEqual(postgresConstraint(failure), "workflow_runs_state_transition_check")
        }
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "enforces Process workflow and job state transitions in PostgreSQL",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)

        const [tenant] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into auth.tenants (slug) values (${uuidv7()}) returning id
          `,
        )

        const aggregateId = uuidv7()

        const [workflow] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into process.workflow_runs
              (tenant_id, workflow_type, idempotency_key, aggregate_id, payload)
            values
              (${tenant!.id}, 'sales.order.confirmation', 'transition-workflow',
               ${aggregateId}, '{}'::jsonb)
            returning id
          `,
        )

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set status = 'succeeded', result = '{}'::jsonb, completed_at = now()
            where id = ${workflow!.id}
          `,
        )

        const workflowTerminalFailure = yield* postgresFailure(
          () =>
            client`
            update process.workflow_runs
            set status = 'running', result = null, completed_at = null
            where id = ${workflow!.id}
          `,
        )

        assert.strictEqual(postgresCode(workflowTerminalFailure), "23514")
        assert.strictEqual(
          postgresConstraint(workflowTerminalFailure),
          "workflow_runs_state_transition_check",
        )

        const [job] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into process.jobs
              (tenant_id, job_type, idempotency_key, payload, correlation_id)
            values
              (${tenant!.id}, 'process.order_confirmation.post_commit',
               'transition-job', '{}'::jsonb, 'transition-correlation')
            returning id
          `,
        )

        const leaseToken = uuidv7()
        yield* Effect.promise(
          () =>
            client`
            update process.jobs
            set status = 'leased', lease_until = now() + interval '1 minute',
                lease_owner = 'transition-worker', lease_token = ${leaseToken}
            where id = ${job!.id}
          `,
        )
        yield* Effect.promise(
          () =>
            client`
            update process.jobs
            set status = 'pending', scheduled_at = now(), lease_until = null,
                lease_owner = null, lease_token = null
            where id = ${job!.id}
          `,
        )

        const invalidJobTransition = yield* postgresFailure(
          () =>
            client`
            update process.jobs set status = 'completed' where id = ${job!.id}
          `,
        )

        assert.strictEqual(postgresCode(invalidJobTransition), "23514")
        assert.strictEqual(
          postgresConstraint(invalidJobTransition),
          "process_jobs_state_transition_check",
        )
        yield* Effect.promise(
          () =>
            client`
            update process.jobs
            set status = 'leased', lease_until = now() + interval '1 minute',
                lease_owner = 'transition-worker', lease_token = ${leaseToken}
            where id = ${job!.id}
          `,
        )
        yield* Effect.promise(
          () =>
            client`
            update process.jobs
            set status = 'completed', lease_until = null, lease_owner = null,
                lease_token = null, completed_at = now()
            where id = ${job!.id}
          `,
        )

        const jobTerminalFailure = yield* postgresFailure(
          () =>
            client`
            update process.jobs
            set status = 'pending', completed_at = null
            where id = ${job!.id}
          `,
        )

        assert.strictEqual(postgresCode(jobTerminalFailure), "23514")
        assert.strictEqual(
          postgresConstraint(jobTerminalFailure),
          "process_jobs_state_transition_check",
        )
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "commits order confirmation, event, job, and idempotent retries atomically",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const database = makePostgresDatabase(client)

        const [tenant] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into auth.tenants (slug) values (${uuidv7()}) returning id
          `,
        )

        const authorizationLayer = makeAuthorizationTestLayer(
          capabilities.map((capability) => ({
            userAccountId: principal.userAccountId,
            tenantId: tenant!.id,
            capability,
          })),
        )

        yield* Effect.gen(function* () {
          const authorization = yield* AuthorizationService

          const requirements = Layer.merge(
            Layer.succeed(Database, database),
            Layer.succeed(AuthorizationService, authorization),
          )

          const party = yield* Effect.provide(makePartyService, requirements)

          const messaging = yield* makeMessagingService.pipe(
            Effect.provideService(Database, database),
          )

          const sales = yield* Effect.provide(
            makeSalesService,
            Layer.merge(requirements, Layer.succeed(MessagingService, messaging)),
          )

          const inventory = yield* Effect.provide(
            makeInventoryService,
            Layer.merge(requirements, Layer.succeed(MessagingService, messaging)),
          )

          const accounting = yield* Effect.provide(
            makeAccountingService,
            Layer.mergeAll(
              requirements,
              Layer.succeed(MessagingService, messaging),
              Layer.succeed(SalesService, sales),
            ),
          )

          const process = yield* Effect.provide(
            makeProcessService,
            Layer.mergeAll(
              Layer.succeed(Database, database),
              Layer.succeed(AuthorizationService, authorization),
              Layer.succeed(SalesService, sales),
              Layer.succeed(InventoryService, inventory),
              Layer.succeed(AccountingService, accounting),
              Layer.succeed(MessagingService, messaging),
            ),
          )

          const organization = yield* party.create({
            principal,
            tenantId: tenant!.id,
            kind: "organization",
            name: "Order Confirmation Organization",
          })

          const legalEntity = yield* party.createLegalEntity({
            principal,
            tenantId: tenant!.id,
            organizationId: organization.id,
          })

          const warehouse = yield* inventory.createWarehouse({
            principal,
            tenantId: tenant!.id,
            legalEntityId: legalEntity.id,
            name: "Main Warehouse",
          })

          const widget = yield* inventory.createItem({
            principal,
            tenantId: tenant!.id,
            sku: "ORDER-WIDGET",
            name: "Order Widget",
          })

          const cable = yield* inventory.createItem({
            principal,
            tenantId: tenant!.id,
            sku: "ORDER-CABLE",
            name: "Order Cable",
          })

          yield* Effect.forEach([widget, cable], (item) =>
            inventory.receiveStock({
              principal,
              tenantId: tenant!.id,
              warehouseId: warehouse.id,
              itemId: item.id,
              quantity: "10",
            }),
          )

          const receivable = yield* accounting.createAccount({
            principal,
            tenantId: tenant!.id,
            code: "1000",
            name: "Accounts Receivable",
            type: "asset",
          })

          const revenue = yield* accounting.createAccount({
            principal,
            tenantId: tenant!.id,
            code: "4000",
            name: "Revenue",
            type: "revenue",
          })

          yield* accounting.configureLegalEntity({
            principal,
            tenantId: tenant!.id,
            legalEntityId: legalEntity.id,
            baseCurrency: "USD",
            precision: 2,
            fiscalYearStartMonth: 1,
            postingEnabled: true,
          })
          yield* accounting.configureRevenuePosting({
            principal,
            tenantId: tenant!.id,
            legalEntityId: legalEntity.id,
            receivableAccountId: receivable.id,
            revenueAccountId: revenue.id,
          })
          yield* accounting.openPeriod({
            principal,
            tenantId: tenant!.id,
            legalEntityId: legalEntity.id,
            startsOn: "1900-01-01",
            endsOn: "2099-12-31",
          })

          const customer = yield* sales.createCustomer({
            principal,
            tenantId: tenant!.id,
            name: "Order Customer",
            email: "order-confirmation@example.test",
          })

          yield* bindCustomerToLegalEntity(client, {
            tenantId: tenant!.id,
            customerId: customer.id,
            legalEntityId: legalEntity.id,
          })

          const order = yield* sales.createOrder({
            currency: "IDR",
            principal,
            tenantId: tenant!.id,
            customerId: customer.id,
            lines: [
              { itemId: widget.id, quantity: "2", unitPrice: "50.00" },
              { itemId: cable.id, quantity: "1", unitPrice: "25.00" },
            ],
          })

          const input = {
            principal,
            tenantId: tenant!.id,
            orderId: order.id,
            warehouseId: warehouse.id,
            legalEntityId: legalEntity.id,
            commandId: "command-order-confirmation-1",
            correlationId: "correlation-order-confirmation-1",
            causationId: "causation-order-confirmation-1",
            idempotencyKey: "order-confirmation-1",
          }

          const result = yield* process.confirmOrder(input)
          const repeated = yield* process.confirmOrder(input)
          yield* authorization.suspendMember({
            userAccountId: principal.userAccountId,
            tenantId: tenant!.id,
          })
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), AuthorizationDenied)
          yield* authorization.activateMember({
            userAccountId: principal.userAccountId,
            tenantId: tenant!.id,
          })

          const [storedWorkflow] = yield* Effect.promise(
            () =>
              client<WorkflowRunRow[]>`
              select
                id, tenant_id as "tenantId", workflow_type as "workflowType",
                idempotency_key as "idempotencyKey", aggregate_id as "aggregateId", status,
                payload, result,
                recovery_reason as "recoveryReason", to_json(completed_at) as "completedAt"
              from process.workflow_runs
              where id = ${result.workflowRunId}
            `,
          )

          const decodedWorkflow = yield* Schema.decodeUnknownEffect(WorkflowRun)(storedWorkflow)
          assert.strictEqual(decodedWorkflow.id, result.workflowRunId)
          assert.strictEqual(decodedWorkflow.workflowType, ProcessWorkflowTypes.confirmation)
          assert.deepStrictEqual(
            yield* Schema.decodeUnknownEffect(OrderConfirmationPayload)(storedWorkflow?.payload),
            {
              orderId: input.orderId,
              warehouseId: input.warehouseId,
              legalEntityId: input.legalEntityId,
              commandId: input.commandId,
              correlationId: input.correlationId,
              causationId: input.causationId,
              idempotencyKey: input.idempotencyKey,
            },
          )
          assert.deepStrictEqual(
            yield* Schema.decodeUnknownEffect(OrderConfirmationResult)(storedWorkflow?.result),
            result,
          )
          const counts = (yield* Effect.promise(() => readCounts(client, tenant!.id)))[0]!
          assert.strictEqual(result.workflowRunId, repeated.workflowRunId)
          assert.deepStrictEqual(
            result.reservations.map(({ id }) => id),
            repeated.reservations.map(({ id }) => id),
          )
          assert.strictEqual(result.reservations.length, 2)
          assert.strictEqual(result.journal.id, repeated.journal.id)
          assert.strictEqual(result.order.status, "confirmed")
          assert.strictEqual(result.order.total, "125.00")
          assert.strictEqual(result.journal.lines[0]?.debit, "125.00")
          assert.strictEqual(counts.workflow_runs, "1")
          assert.strictEqual(counts.events, "3")
          assert.strictEqual(counts.jobs, "1")

          const [event] = yield* Effect.promise(
            () =>
              client<
                {
                  command_id: string
                  correlation_id: string
                  causation_id: string | null
                  idempotency_key: string
                  payload: unknown
                }[]
              >`
              select command_id, correlation_id, causation_id, idempotency_key, payload
              from messaging.event_outbox
              where id = ${result.eventId}
            `,
          )

          const eventPayload = yield* Schema.decodeUnknownEffect(
            OrderConfirmationCompletedEventPayload,
          )(event?.payload)

          const [storedEvent] = yield* Effect.promise(
            () =>
              client<OutboxEventRow[]>`
              select
                id as "eventId", event_type as "eventType", event_version as "eventVersion",
                tenant_id as "tenantId", aggregate_type as "aggregateType",
                aggregate_id as "aggregateId", command_id as "commandId",
                correlation_id as "correlationId", causation_id as "causationId",
                idempotency_key as "idempotencyKey", actor_principal_id as "actorPrincipalId",
                to_json(occurred_at) as "occurredAt", payload,
                to_json(published_at) as "publishedAt", attempts
              from messaging.event_outbox
              where id = ${result.eventId}
            `,
          )

          const decodedEvent = yield* Schema.decodeUnknownEffect(EventEnvelope)(storedEvent)
          assert.strictEqual(decodedEvent.eventType, ProcessOrderConfirmationCompletedEvent.id)
          assert.strictEqual(
            decodedEvent.eventVersion,
            ProcessOrderConfirmationCompletedEvent.version,
          )
          assert.deepStrictEqual(
            {
              eventId: decodedEvent.eventId,
              tenantId: decodedEvent.tenantId,
              aggregateType: decodedEvent.aggregateType,
              aggregateId: decodedEvent.aggregateId,
              commandId: decodedEvent.commandId,
              correlationId: decodedEvent.correlationId,
              causationId: decodedEvent.causationId,
              idempotencyKey: decodedEvent.idempotencyKey,
              actorPrincipalId: decodedEvent.actorPrincipalId,
              published: decodedEvent.publishedAt !== null,
              attempts: decodedEvent.attempts,
            },
            {
              eventId: result.eventId,
              tenantId: input.tenantId,
              aggregateType: ProcessOrderConfirmationCompletedEvent.aggregateType,
              aggregateId: input.orderId,
              commandId: input.commandId,
              correlationId: input.correlationId,
              causationId: input.causationId,
              idempotencyKey: input.idempotencyKey,
              actorPrincipalId: input.principal.userAccountId,
              published: true,
              attempts: 0,
            },
          )
          assert.deepStrictEqual(
            eventPayload.reservationIds,
            result.reservations.map(({ id }) => id),
          )
          assert.strictEqual(eventPayload.journalId, result.journal.id)
          assert.deepStrictEqual(
            [event?.command_id, event?.correlation_id, event?.causation_id, event?.idempotency_key],
            [input.commandId, input.correlationId, input.causationId, input.idempotencyKey],
          )
          assert.strictEqual(
            new Set([
              event?.command_id,
              event?.correlation_id,
              event?.causation_id,
              event?.idempotency_key,
            ]).size,
            4,
          )

          const [job] = yield* Effect.promise(
            () =>
              client<
                {
                  correlation_id: string
                  idempotency_key: string
                  payload: {
                    eventId: string
                    workflowRunId: string
                    commandId: string
                    correlationId: string
                    causationId: string | null
                    idempotencyKey: string
                  }
                }[]
              >`
              select correlation_id, idempotency_key, payload
              from process.jobs
              where id = ${result.jobId}
            `,
          )

          yield* Schema.decodeUnknownEffect(ProcessPostCommitJobPayload)(job?.payload)

          const [storedJob] = yield* Effect.promise(
            () =>
              client<ProcessJobRow[]>`
              select
                id as "jobId", tenant_id as "tenantId", fence_scope as "fenceScope",
                lease_generation as "leaseGeneration", job_type as "jobType",
                idempotency_key as "idempotencyKey", priority, status,
                to_json(scheduled_at) as "scheduledAt", to_json(lease_until) as "leaseUntil",
                attempts, payload, correlation_id as "correlationId"
              from process.jobs
              where id = ${result.jobId}
            `,
          )

          const decodedJob = yield* Schema.decodeUnknownEffect(ProcessJob)(storedJob)
          assert.deepStrictEqual(
            {
              jobId: decodedJob.jobId,
              tenantId: decodedJob.tenantId,
              fenceScope: decodedJob.fenceScope,
              leaseGeneration: decodedJob.leaseGeneration,
              jobType: decodedJob.jobType,
              idempotencyKey: decodedJob.idempotencyKey,
              priority: decodedJob.priority,
              status: decodedJob.status,
              leaseUntil: decodedJob.leaseUntil,
              attempts: decodedJob.attempts,
              correlationId: decodedJob.correlationId,
            },
            {
              jobId: result.jobId,
              tenantId: input.tenantId,
              fenceScope: decodedJob.fenceScope,
              leaseGeneration: "0",
              jobType: ProcessPostCommitJobTypes.confirmation,
              idempotencyKey: input.idempotencyKey,
              priority: ProcessLifecycleJobPriority,
              status: "pending",
              leaseUntil: null,
              attempts: 0,
              correlationId: input.correlationId,
            },
          )
          assert.deepStrictEqual(job, {
            correlation_id: input.correlationId,
            idempotency_key: input.idempotencyKey,
            payload: {
              eventId: result.eventId,
              workflowRunId: result.workflowRunId,
              commandId: input.commandId,
              correlationId: input.correlationId,
              causationId: input.causationId,
              idempotencyKey: input.idempotencyKey,
            },
          })

          const balances = yield* Effect.promise(
            () =>
              client<{ item_id: string; on_hand: string; reserved: string }[]>`
              select item_id, on_hand::text, reserved::text
              from inventory.stock_balances
              where tenant_id = ${tenant!.id}
                and warehouse_id = ${warehouse.id}
              order by item_id
            `,
          )

          assert.deepStrictEqual(
            balances,
            [
              { item_id: widget.id, on_hand: "10", reserved: "2" },
              { item_id: cable.id, on_hand: "10", reserved: "1" },
            ].toSorted((a, b) => a.item_id.localeCompare(b.item_id)),
          )
          const crossLinkedJobResult = { ...result, jobId: uuidv7() }
          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(crossLinkedJobResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)
          yield* Effect.promise(
            () =>
              client`
              update process.jobs
              set priority = 999
              where id = ${result.jobId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)
          yield* Effect.promise(
            () =>
              client`
              update process.jobs
              set priority = ${ProcessLifecycleJobPriority}
              where id = ${result.jobId}
            `,
          )
          const mismatchedActorPrincipalId = uuidv7()
          yield* Effect.promise(
            () =>
              client`
              update messaging.event_outbox
              set actor_principal_id = ${mismatchedActorPrincipalId}
              where id = ${result.eventId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)
          yield* Effect.promise(
            () =>
              client`
              update messaging.event_outbox
              set actor_principal_id = ${input.principal.userAccountId}
              where id = ${result.eventId}
            `,
          )

          const mismatchedConfirmationJobPayload = {
            ...job!.payload,
            commandId: "mismatched-job-command",
          }

          yield* Effect.promise(
            () =>
              client`
              update process.jobs
              set payload = ${JSON.stringify(mismatchedConfirmationJobPayload)}::jsonb
              where id = ${result.jobId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)
          yield* Effect.promise(
            () =>
              client`
              update process.jobs
              set payload = ${JSON.stringify(job!.payload)}::jsonb
              where id = ${result.jobId}
            `,
          )

          const mismatchedConfirmationEventPayload = {
            workflowRunId: result.workflowRunId,
            orderId: input.orderId,
            reservationIds: result.reservations.map(({ id }) => id),
            journalId: uuidv7(),
          }

          yield* Effect.promise(
            () =>
              client`
              update messaging.event_outbox
              set payload = ${JSON.stringify(mismatchedConfirmationEventPayload)}::jsonb
              where id = ${result.eventId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)
          const crossLinkedEventResult = { ...result, eventId: uuidv7() }
          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(crossLinkedEventResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)

          const inactiveReservationResult = {
            ...result,
            reservations: result.reservations.map((reservation, index) =>
              index === 0 ? { ...reservation, status: "fulfilled" as const } : reservation,
            ),
          }

          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(inactiveReservationResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)

          const corruptJournalResult = {
            ...result,
            journal: {
              ...result.journal,
              status: "reversed" as const,
              reversesEntryId: uuidv7(),
            },
          }

          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(corruptJournalResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)

          const cancelledOrderResult = {
            ...result,
            order: { ...result.order, status: "cancelled" as const },
          }

          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(cancelledOrderResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)

          const duplicateReservationIdResult = {
            ...result,
            reservations: result.reservations.map((reservation, index) =>
              index === 1 ? { ...reservation, id: result.reservations[0]!.id } : reservation,
            ),
          }

          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(duplicateReservationIdResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)

          const missingConfirmationTimestampResult = {
            ...result,
            order: { ...result.order, confirmedAt: null },
          }

          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(missingConfirmationTimestampResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)

          const mismatchedReservationIdempotencyResult = {
            ...result,
            reservations: result.reservations.map((reservation, index) =>
              index === 0
                ? { ...reservation, idempotencyKey: `${input.idempotencyKey}:line:99` }
                : reservation,
            ),
          }

          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(mismatchedReservationIdempotencyResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)

          const mismatchedJournalLinesResult = {
            ...result,
            journal: {
              ...result.journal,
              lines: result.journal.lines.map((line, index) =>
                index === 0 ? { ...line, debit: "124.00" } : line,
              ),
            },
          }

          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(mismatchedJournalLinesResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)

          const mismatchedOrderLinePriceResult = {
            ...result,
            order: {
              ...result.order,
              lines: result.order.lines.map((line, index) =>
                index === 0 ? { ...line, unitPrice: "1.00" } : line,
              ),
            },
          }

          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(mismatchedOrderLinePriceResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)

          const invalidJournalLineResult = {
            ...result,
            journal: {
              ...result.journal,
              lines: [
                { ...result.journal.lines[0]!, credit: result.journal.lines[0]!.debit },
                { ...result.journal.lines[1]!, debit: "0.00", credit: "0.00" },
              ],
            },
          }

          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(invalidJournalLineResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)

          const detachedOrderResult = {
            ...result,
            order: { ...result.order, id: uuidv7() },
          }

          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(detachedOrderResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)
          const crossLinkedResult = { ...result, workflowRunId: uuidv7() }
          yield* Effect.promise(
            () =>
              client`
              update process.workflow_runs
              set result = ${JSON.stringify(crossLinkedResult)}::jsonb
              where id = ${result.workflowRunId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(process.confirmOrder(input)), WorkflowResultCorrupt)
          yield* authorization.removeMember({
            userAccountId: principal.userAccountId,
            tenantId: tenant!.id,
          })
          yield* authorization.addMember({
            userAccountId: principal.userAccountId,
            tenantId: tenant!.id,
          })
          yield* authorization.grant({
            userAccountId: principal.userAccountId,
            tenantId: tenant!.id,
            capability: SalesCapabilities.orderConfirm,
          })
          yield* authorization.grant({
            userAccountId: principal.userAccountId,
            tenantId: tenant!.id,
            capability: SalesCapabilities.orderRead,
          })
          const authorizationFailure = yield* Effect.flip(process.confirmOrder(input))
          assert.instanceOf(authorizationFailure, AuthorizationDenied)
          assert.strictEqual(authorizationFailure.capability, InventoryCapabilities.stockReserve)
          yield* authorization.grant({
            userAccountId: principal.userAccountId,
            tenantId: tenant!.id,
            capability: InventoryCapabilities.stockReserve,
          })
          const accountingAuthorizationFailure = yield* Effect.flip(process.confirmOrder(input))
          assert.instanceOf(accountingAuthorizationFailure, AuthorizationDenied)
          assert.strictEqual(
            accountingAuthorizationFailure.capability,
            AccountingCapabilities.revenuePost,
          )
        }).pipe(Effect.provide(authorizationLayer))
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "rolls back order, reservation, journal, event, and job on stock failure",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const database = makePostgresDatabase(client)

        const [tenant] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into auth.tenants (slug) values (${uuidv7()}) returning id
          `,
        )

        const authorizationLayer = makeAuthorizationTestLayer(
          capabilities.map((capability) => ({
            userAccountId: principal.userAccountId,
            tenantId: tenant!.id,
            capability,
          })),
        )

        yield* Effect.gen(function* () {
          const authorization = yield* AuthorizationService

          const requirements = Layer.merge(
            Layer.succeed(Database, database),
            Layer.succeed(AuthorizationService, authorization),
          )

          const party = yield* Effect.provide(makePartyService, requirements)

          const messaging = yield* makeMessagingService.pipe(
            Effect.provideService(Database, database),
          )

          const sales = yield* Effect.provide(
            makeSalesService,
            Layer.merge(requirements, Layer.succeed(MessagingService, messaging)),
          )

          const inventory = yield* Effect.provide(
            makeInventoryService,
            Layer.merge(requirements, Layer.succeed(MessagingService, messaging)),
          )

          const accounting = yield* Effect.provide(
            makeAccountingService,
            Layer.mergeAll(
              requirements,
              Layer.succeed(MessagingService, messaging),
              Layer.succeed(SalesService, sales),
            ),
          )

          const process = yield* Effect.provide(
            makeProcessService,
            Layer.mergeAll(
              Layer.succeed(Database, database),
              Layer.succeed(AuthorizationService, authorization),
              Layer.succeed(SalesService, sales),
              Layer.succeed(InventoryService, inventory),
              Layer.succeed(AccountingService, accounting),
              Layer.succeed(MessagingService, messaging),
            ),
          )

          const organization = yield* party.create({
            principal,
            tenantId: tenant!.id,
            kind: "organization",
            name: "Rollback Organization",
          })

          const legalEntity = yield* party.createLegalEntity({
            principal,
            tenantId: tenant!.id,
            organizationId: organization.id,
          })

          const warehouse = yield* inventory.createWarehouse({
            principal,
            tenantId: tenant!.id,
            legalEntityId: legalEntity.id,
            name: "Rollback Warehouse",
          })

          const item = yield* inventory.createItem({
            principal,
            tenantId: tenant!.id,
            sku: "ROLLBACK-WIDGET",
            name: "Rollback Widget",
          })

          yield* inventory.receiveStock({
            principal,
            tenantId: tenant!.id,
            warehouseId: warehouse.id,
            itemId: item.id,
            quantity: "1",
          })

          const customer = yield* sales.createCustomer({
            principal,
            tenantId: tenant!.id,
            name: "Rollback Customer",
            email: "rollback@example.test",
          })

          yield* bindCustomerToLegalEntity(client, {
            tenantId: tenant!.id,
            customerId: customer.id,
            legalEntityId: legalEntity.id,
          })

          const order = yield* sales.createOrder({
            currency: "IDR",
            principal,
            tenantId: tenant!.id,
            customerId: customer.id,
            lines: [{ itemId: item.id, quantity: "2", unitPrice: "100.00" }],
          })

          const error = yield* Effect.flip(
            process.confirmOrder({
              principal,
              tenantId: tenant!.id,
              orderId: order.id,
              warehouseId: warehouse.id,
              legalEntityId: legalEntity.id,
              commandId: "command-rollback-confirmation-1",
              correlationId: "correlation-rollback-confirmation-1",
              idempotencyKey: "rollback-confirmation-1",
            }),
          )

          assert.strictEqual(error._tag, "StockUnavailable")

          const [storedOrder] = yield* Effect.promise(
            () =>
              client<{ status: string }[]>`
              select status from sales.orders where id = ${order.id}
            `,
          )

          assert.strictEqual(storedOrder?.status, "draft")
          const counts = (yield* Effect.promise(() => readCounts(client, tenant!.id)))[0]!
          assert.deepStrictEqual(counts, { workflow_runs: "0", events: "0", jobs: "0" })

          const otherOrganization = yield* party.create({
            principal,
            tenantId: tenant!.id,
            kind: "organization",
            name: "Other Organization",
          })

          const otherEntity = yield* party.createLegalEntity({
            principal,
            tenantId: tenant!.id,
            organizationId: otherOrganization.id,
          })

          const otherWarehouse = yield* inventory.createWarehouse({
            principal,
            tenantId: tenant!.id,
            legalEntityId: otherEntity.id,
            name: "Other Warehouse",
          })

          const confirmIn = (legalEntityId: string, warehouseId: string) =>
            Effect.flip(
              process.confirmOrder({
                principal,
                tenantId: tenant!.id,
                orderId: order.id,
                warehouseId,
                legalEntityId,
                commandId: "command-legal-entity-mismatch-1",
                correlationId: "correlation-legal-entity-mismatch-1",
                idempotencyKey: "legal-entity-mismatch-1",
              }),
            )

          // The entity named is not the order's, although the warehouse is of that entity.
          assert.strictEqual(
            (yield* confirmIn(otherEntity.id, otherWarehouse.id))._tag,
            "SalesOrderLegalEntityMismatch",
          )

          // The entity named is the order's, but the warehouse is of another one.
          assert.strictEqual(
            (yield* confirmIn(legalEntity.id, otherWarehouse.id))._tag,
            "StockReservationLegalEntityMismatch",
          )

          const [mismatchedOrder] = yield* Effect.promise(
            () =>
              client<{ status: string }[]>`
              select status from sales.orders where id = ${order.id}
            `,
          )

          assert.strictEqual(mismatchedOrder?.status, "draft")
          assert.deepStrictEqual((yield* Effect.promise(() => readCounts(client, tenant!.id)))[0], {
            workflow_runs: "0",
            events: "0",
            jobs: "0",
          })
        }).pipe(Effect.provide(authorizationLayer))
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "supports concurrent retries and explicit manual recovery state",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const database = makePostgresDatabase(client)

        const [tenant] = yield* Effect.promise(
          () =>
            client<{ id: string }[]>`
            insert into auth.tenants (slug) values (${uuidv7()}) returning id
          `,
        )

        const authorizationLayer = makeAuthorizationTestLayer(
          capabilities.map((capability) => ({
            userAccountId: principal.userAccountId,
            tenantId: tenant!.id,
            capability,
          })),
        )

        yield* Effect.gen(function* () {
          const authorization = yield* AuthorizationService

          const requirements = Layer.merge(
            Layer.succeed(Database, database),
            Layer.succeed(AuthorizationService, authorization),
          )

          const party = yield* Effect.provide(makePartyService, requirements)

          const messaging = yield* makeMessagingService.pipe(
            Effect.provideService(Database, database),
          )

          const sales = yield* Effect.provide(
            makeSalesService,
            Layer.merge(requirements, Layer.succeed(MessagingService, messaging)),
          )

          const inventory = yield* Effect.provide(
            makeInventoryService,
            Layer.merge(requirements, Layer.succeed(MessagingService, messaging)),
          )

          const accounting = yield* Effect.provide(
            makeAccountingService,
            Layer.mergeAll(
              requirements,
              Layer.succeed(MessagingService, messaging),
              Layer.succeed(SalesService, sales),
            ),
          )

          const process = yield* Effect.provide(
            makeProcessService,
            Layer.mergeAll(
              Layer.succeed(Database, database),
              Layer.succeed(AuthorizationService, authorization),
              Layer.succeed(SalesService, sales),
              Layer.succeed(InventoryService, inventory),
              Layer.succeed(AccountingService, accounting),
              Layer.succeed(MessagingService, messaging),
            ),
          )

          const organization = yield* party.create({
            principal,
            tenantId: tenant!.id,
            kind: "organization",
            name: "Concurrency Organization",
          })

          const legalEntity = yield* party.createLegalEntity({
            principal,
            tenantId: tenant!.id,
            organizationId: organization.id,
          })

          const warehouse = yield* inventory.createWarehouse({
            principal,
            tenantId: tenant!.id,
            legalEntityId: legalEntity.id,
            name: "Concurrency Warehouse",
          })

          const item = yield* inventory.createItem({
            principal,
            tenantId: tenant!.id,
            sku: "CONCURRENCY-WIDGET",
            name: "Concurrency Widget",
          })

          yield* inventory.receiveStock({
            principal,
            tenantId: tenant!.id,
            warehouseId: warehouse.id,
            itemId: item.id,
            quantity: "5",
          })

          const receivable = yield* accounting.createAccount({
            principal,
            tenantId: tenant!.id,
            code: "1002",
            name: "Concurrency Receivable",
            type: "asset",
          })

          const revenue = yield* accounting.createAccount({
            principal,
            tenantId: tenant!.id,
            code: "4002",
            name: "Concurrency Revenue",
            type: "revenue",
          })

          yield* accounting.configureLegalEntity({
            principal,
            tenantId: tenant!.id,
            legalEntityId: legalEntity.id,
            baseCurrency: "USD",
            precision: 2,
            fiscalYearStartMonth: 1,
            postingEnabled: true,
          })
          yield* accounting.configureRevenuePosting({
            principal,
            tenantId: tenant!.id,
            legalEntityId: legalEntity.id,
            receivableAccountId: receivable.id,
            revenueAccountId: revenue.id,
          })
          yield* accounting.openPeriod({
            principal,
            tenantId: tenant!.id,
            legalEntityId: legalEntity.id,
            startsOn: "1900-01-01",
            endsOn: "2099-12-31",
          })

          const customer = yield* sales.createCustomer({
            principal,
            tenantId: tenant!.id,
            name: "Concurrency Customer",
            email: "concurrency@example.test",
          })

          yield* bindCustomerToLegalEntity(client, {
            tenantId: tenant!.id,
            customerId: customer.id,
            legalEntityId: legalEntity.id,
          })

          const order = yield* sales.createOrder({
            currency: "IDR",
            principal,
            tenantId: tenant!.id,
            customerId: customer.id,
            lines: [{ itemId: item.id, quantity: "1", unitPrice: "50.00" }],
          })

          const input = {
            principal,
            tenantId: tenant!.id,
            orderId: order.id,
            warehouseId: warehouse.id,
            legalEntityId: legalEntity.id,
            commandId: "command-concurrent-confirmation-1",
            correlationId: "correlation-concurrent-confirmation-1",
            causationId: null,
            idempotencyKey: "concurrent-confirmation-1",
          }

          const results = yield* Effect.all(
            [process.confirmOrder(input), process.confirmOrder(input)],
            { concurrency: "unbounded" },
          )

          assert.strictEqual(results[0].workflowRunId, results[1].workflowRunId)

          yield* Effect.promise(
            () =>
              client`
              insert into process.workflow_runs
                (tenant_id, workflow_type, idempotency_key, aggregate_id, status, payload)
              values
                (${tenant!.id}, 'sales.order.confirmation', 'manual-confirmation-1', ${order.id},
                 'running', ${JSON.stringify({
                   orderId: order.id,
                   warehouseId: warehouse.id,
                   legalEntityId: legalEntity.id,
                   commandId: "command-manual-confirmation-1",
                   correlationId: "correlation-manual-confirmation-1",
                   causationId: null,
                   idempotencyKey: "manual-confirmation-1",
                 })}::jsonb)
            `,
          )

          const manual = yield* process.markManualRecovery({
            principal,
            tenantId: tenant!.id,
            idempotencyKey: "manual-confirmation-1",
            reason: "operator review required",
          })

          assert.strictEqual(manual.status, "manual_recovery")

          const recovery = yield* Effect.flip(
            process.recoverOrder({
              principal,
              tenantId: tenant!.id,
              orderId: order.id,
              warehouseId: warehouse.id,
              legalEntityId: legalEntity.id,
              commandId: "command-manual-confirmation-1",
              correlationId: "correlation-manual-confirmation-1",
              causationId: null,
              idempotencyKey: "manual-confirmation-1",
            }),
          )

          assert.instanceOf(recovery, WorkflowManualRecoveryRequired)
        }).pipe(Effect.provide(authorizationLayer))
      }),
    ),
)
