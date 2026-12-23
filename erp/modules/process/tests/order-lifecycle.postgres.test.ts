import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Result from "effect/Result"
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
  StockReservationInvalidState,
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
  OrderCancellationCompletedEventPayload,
  OrderCancellationPayload,
  OrderCancellationResult,
  OrderConfirmationCorrupt,
  OrderConfirmationNotFound,
  OrderFulfillmentCompletedEventPayload,
  OrderFulfillmentPayload,
  OrderFulfillmentResult,
  ProcessJob,
  ProcessLifecycleJobPriority,
  ProcessOrderCancellationCompletedEvent,
  ProcessOrderFulfillmentCompletedEvent,
  ProcessPostCommitJobPayload,
  ProcessPostCommitJobTypes,
  ProcessWorkflowTypes,
  WorkflowIdempotencyConflict,
  WorkflowResultCorrupt,
  WorkflowRun,
} from "../mod.ts"
import type {
  OutboxEventRow,
  ProcessJobRow,
  WorkflowRunRow,
} from "../../../../tests/support/sql-row.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "order-lifecycle", sessionId: "session" }

const capabilities = [
  PartyCapabilities.partyCreate,
  PartyCapabilities.legalEntityCreate,
  PartyCapabilities.branchCreate,
  SalesCapabilities.customerCreate,
  SalesCapabilities.orderCreate,
  SalesCapabilities.orderConfirm,
  SalesCapabilities.orderRead,
  SalesCapabilities.orderCancel,
  InventoryCapabilities.warehouseCreate,
  InventoryCapabilities.itemCreate,
  InventoryCapabilities.stockReceive,
  InventoryCapabilities.stockReserve,
  InventoryCapabilities.stockRelease,
  InventoryCapabilities.stockFulfill,
  AccountingCapabilities.legalEntityConfigure,
  AccountingCapabilities.accountCreate,
  AccountingCapabilities.revenueConfigure,
  AccountingCapabilities.periodOpen,
  AccountingCapabilities.revenuePost,
  AccountingCapabilities.revenueReverse,
] as const

const readCounts = (client: Sql, tenantId: string) =>
  client<
    {
      workflow_runs: string
      events: string
      jobs: string
      journals: string
    }[]
  >`
    select
      (select count(*)::text from process.workflow_runs where tenant_id = ${tenantId}) as workflow_runs,
      (select count(*)::text from messaging.event_outbox where tenant_id = ${tenantId}) as events,
      (select count(*)::text from process.jobs where tenant_id = ${tenantId}) as jobs,
      (select count(*)::text from accounting.journal_entries where tenant_id = ${tenantId}) as journals
  `

const makeFixture = (client: Sql, tenantId: string, label: string) =>
  Effect.gen(function* () {
    const database = makePostgresDatabase(client)
    const authorization = yield* AuthorizationService

    const requirements = Layer.merge(
      Layer.succeed(Database, database),
      Layer.succeed(AuthorizationService, authorization),
    )

    const party = yield* Effect.provide(makePartyService, requirements)
    const messaging = yield* makeMessagingService.pipe(Effect.provideService(Database, database))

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
      Layer.merge(
        Layer.merge(requirements, Layer.succeed(MessagingService, messaging)),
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
      tenantId,
      kind: "organization",
      name: `${label} Organization`,
    })

    const legalEntity = yield* party.createLegalEntity({
      principal,
      tenantId,
      organizationId: organization.id,
    })

    const warehouse = yield* inventory.createWarehouse({
      principal,
      tenantId,
      legalEntityId: legalEntity.id,
      name: `${label} Warehouse`,
    })

    const widget = yield* inventory.createItem({
      principal,
      tenantId,
      sku: `${label}-WIDGET`,
      name: `${label} Widget`,
    })

    const cable = yield* inventory.createItem({
      principal,
      tenantId,
      sku: `${label}-CABLE`,
      name: `${label} Cable`,
    })

    yield* Effect.forEach([widget, cable], (item) =>
      inventory.receiveStock({
        principal,
        tenantId,
        warehouseId: warehouse.id,
        itemId: item.id,
        quantity: "10",
      }),
    )

    const receivable = yield* accounting.createAccount({
      principal,
      tenantId,
      code: "1000",
      name: `${label} Receivable`,
      type: "asset",
    })

    const revenue = yield* accounting.createAccount({
      principal,
      tenantId,
      code: "4000",
      name: `${label} Revenue`,
      type: "revenue",
    })

    yield* accounting.configureLegalEntity({
      principal,
      tenantId,
      legalEntityId: legalEntity.id,
      baseCurrency: "USD",
      precision: 2,
      fiscalYearStartMonth: 1,
      postingEnabled: true,
    })
    yield* accounting.configureRevenuePosting({
      principal,
      tenantId,
      legalEntityId: legalEntity.id,
      receivableAccountId: receivable.id,
      revenueAccountId: revenue.id,
    })
    yield* accounting.openPeriod({
      principal,
      tenantId,
      legalEntityId: legalEntity.id,
      startsOn: "1900-01-01",
      endsOn: "2099-12-31",
    })

    const customer = yield* sales.createCustomer({
      principal,
      tenantId,
      name: `${label} Customer`,
      email: `${label.toLowerCase()}@example.test`,
    })

    yield* bindCustomerToLegalEntity(client, {
      tenantId,
      customerId: customer.id,
      legalEntityId: legalEntity.id,
    })

    const order = yield* sales.createOrder({
      currency: "IDR",
      principal,
      tenantId,
      customerId: customer.id,
      lines: [
        { itemId: widget.id, quantity: "2", unitPrice: "50.00" },
        { itemId: cable.id, quantity: "1", unitPrice: "25.00" },
      ],
    })

    return { authorization, process, order, warehouse, legalEntity, widget, cable }
  })

const prepare = (client: Sql, label: string) =>
  Effect.gen(function* () {
    yield* runMigrations(client)

    const [tenant] = yield* Effect.promise(
      () =>
        client<{ id: string }[]>`
        insert into auth.tenants (slug) values (${uuidv7()}) returning id
      `,
    )

    const tenantId = tenant!.id

    const authorizationLayer = makeAuthorizationTestLayer(
      capabilities.map((capability) => ({
        userAccountId: principal.userAccountId,
        tenantId,
        capability,
      })),
    )

    const fixture = yield* makeFixture(client, tenantId, label).pipe(
      Effect.provide(authorizationLayer),
    )

    return { tenantId, ...fixture }
  })

it.effect.skipIf(databaseUrl === undefined)(
  "cancellation atomic success, replay, conflict, and linked reversal",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, tenantId, process, order, warehouse, legalEntity, widget, cable } =
          yield* prepare(client, "CANCEL")

        const confirmation = yield* process.confirmOrder({
          principal,
          tenantId,
          orderId: order.id,
          warehouseId: warehouse.id,
          legalEntityId: legalEntity.id,
          commandId: "command-confirm-cancel-1",
          correlationId: "correlation-confirm-cancel-1",
          causationId: "causation-confirm-cancel-1",
          idempotencyKey: "confirm-cancel-1",
        })

        const input = {
          principal,
          tenantId,
          orderId: order.id,
          commandId: "command-cancel-1",
          correlationId: "correlation-cancel-1",
          causationId: "causation-cancel-1",
          idempotencyKey: "cancel-1",
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set idempotency_key = 'detached-confirmation-key'
            where id = ${confirmation.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), OrderConfirmationCorrupt)
        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set idempotency_key = ${"confirm-cancel-1"}
            where id = ${confirmation.workflowRunId}
          `,
        )

        const corruptConfirmationResult = {
          ...confirmation,
          reservations: confirmation.reservations.map((reservation, index) =>
            index === 0 ? { ...reservation, status: "fulfilled" as const } : reservation,
          ),
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(corruptConfirmationResult)}::jsonb
            where id = ${confirmation.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), OrderConfirmationCorrupt)
        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(confirmation)}::jsonb
            where id = ${confirmation.workflowRunId}
          `,
        )

        const corruptConfirmationEventPayload = {
          workflowRunId: confirmation.workflowRunId,
          orderId: order.id,
          reservationIds: confirmation.reservations.map(({ id }) => id),
          journalId: uuidv7(),
        }

        yield* Effect.promise(
          () =>
            client`
            update messaging.event_outbox
            set payload = ${JSON.stringify(corruptConfirmationEventPayload)}::jsonb
            where id = ${confirmation.eventId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), OrderConfirmationCorrupt)
        yield* Effect.promise(
          () =>
            client`
            update messaging.event_outbox
            set payload = ${JSON.stringify({
              workflowRunId: confirmation.workflowRunId,
              orderId: order.id,
              reservationIds: confirmation.reservations.map(({ id }) => id),
              journalId: confirmation.journal.id,
            })}::jsonb
            where id = ${confirmation.eventId}
          `,
        )
        const corruptConfirmationJobResult = { ...confirmation, jobId: uuidv7() }
        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(corruptConfirmationJobResult)}::jsonb
            where id = ${confirmation.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), OrderConfirmationCorrupt)
        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(confirmation)}::jsonb
            where id = ${confirmation.workflowRunId}
          `,
        )

        const detachedConfirmationJournalResult = {
          ...confirmation,
          journal: { ...confirmation.journal, tenantId: uuidv7() },
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(detachedConfirmationJournalResult)}::jsonb
            where id = ${confirmation.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), OrderConfirmationCorrupt)
        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(confirmation)}::jsonb
            where id = ${confirmation.workflowRunId}
          `,
        )

        const [concurrentCancellation, concurrentRetry] = yield* Effect.all(
          [process.cancelOrder(input), process.cancelOrder(input)] as const,
          { concurrency: "unbounded" },
        )

        const result = concurrentCancellation
        const repeated = yield* process.cancelOrder(input)
        assert.strictEqual(concurrentRetry.workflowRunId, result.workflowRunId)
        yield* authorization.suspendMember({
          userAccountId: principal.userAccountId,
          tenantId,
        })
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), AuthorizationDenied)
        yield* authorization.activateMember({
          userAccountId: principal.userAccountId,
          tenantId,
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
        assert.strictEqual(decodedWorkflow.workflowType, ProcessWorkflowTypes.cancellation)
        assert.deepStrictEqual(
          yield* Schema.decodeUnknownEffect(OrderCancellationPayload)(storedWorkflow?.payload),
          {
            orderId: input.orderId,
            commandId: input.commandId,
            correlationId: input.correlationId,
            causationId: input.causationId,
            idempotencyKey: input.idempotencyKey,
          },
        )
        assert.deepStrictEqual(
          yield* Schema.decodeUnknownEffect(OrderCancellationResult)(storedWorkflow?.result),
          result,
        )
        assert.strictEqual(repeated.workflowRunId, result.workflowRunId)
        assert.strictEqual(repeated.eventId, result.eventId)
        assert.strictEqual(repeated.jobId, result.jobId)
        assert.strictEqual(repeated.reversalJournal.id, result.reversalJournal.id)
        assert.deepStrictEqual(
          repeated.releasedReservations.map(({ id }) => id),
          result.releasedReservations.map(({ id }) => id),
        )
        assert.instanceOf(
          yield* Effect.flip(process.cancelOrder({ ...input, commandId: "changed-command" })),
          WorkflowIdempotencyConflict,
        )
        assert.strictEqual(result.order.status, "cancelled")
        assert.strictEqual(result.releasedReservations.length, confirmation.reservations.length)
        assert.strictEqual(
          result.releasedReservations.every(({ status }) => status === "released"),
          true,
        )
        assert.strictEqual(result.reversalJournal.status, "reversed")
        assert.strictEqual(result.reversalJournal.reversesEntryId, confirmation.journal.id)

        const balances = yield* Effect.promise(
          () =>
            client<{ item_id: string; on_hand: string; reserved: string }[]>`
            select item_id, on_hand::text, reserved::text
            from inventory.stock_balances
            where tenant_id = ${tenantId} and warehouse_id = ${warehouse.id}
            order by item_id
          `,
        )

        assert.deepStrictEqual(
          balances,
          [
            { item_id: widget.id, on_hand: "10", reserved: "0" },
            { item_id: cable.id, on_hand: "10", reserved: "0" },
          ].toSorted((a, b) => a.item_id.localeCompare(b.item_id)),
        )

        const reservations = yield* Effect.promise(
          () =>
            client<{ id: string; status: string }[]>`
            select id, status
            from inventory.reservations
            where tenant_id = ${tenantId}
            order by id
          `,
        )

        assert.deepStrictEqual(
          reservations,
          confirmation.reservations
            .map(({ id }) => ({ id, status: "released" }))
            .toSorted((a, b) => a.id.localeCompare(b.id)),
        )

        const [reversal] = yield* Effect.promise(
          () =>
            client<{ id: string; reverses_entry_id: string | null; status: string }[]>`
            select id, reverses_entry_id, status
            from accounting.journal_entries
            where id = ${result.reversalJournal.id}
          `,
        )

        assert.deepStrictEqual(reversal, {
          id: result.reversalJournal.id,
          reverses_entry_id: confirmation.journal.id,
          status: "reversed",
        })

        const [event] = yield* Effect.promise(
          () =>
            client<
              {
                event_type: string
                command_id: string
                correlation_id: string
                causation_id: string | null
                idempotency_key: string
                payload: unknown
              }[]
            >`
            select event_type, command_id, correlation_id, causation_id, idempotency_key, payload
            from messaging.event_outbox
            where id = ${result.eventId}
          `,
        )

        yield* Schema.decodeUnknownEffect(OrderCancellationCompletedEventPayload)(event?.payload)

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
        assert.strictEqual(decodedEvent.eventType, ProcessOrderCancellationCompletedEvent.id)
        assert.strictEqual(
          decodedEvent.eventVersion,
          ProcessOrderCancellationCompletedEvent.version,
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
            aggregateType: ProcessOrderCancellationCompletedEvent.aggregateType,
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
        assert.deepStrictEqual(event, {
          event_type: "process.order_cancellation.completed",
          command_id: input.commandId,
          correlation_id: input.correlationId,
          causation_id: input.causationId,
          idempotency_key: input.idempotencyKey,
          payload: {
            workflowRunId: result.workflowRunId,
            confirmationWorkflowRunId: confirmation.workflowRunId,
            orderId: order.id,
            reservationIds: result.releasedReservations.map(({ id }) => id),
            reversalJournalId: result.reversalJournal.id,
          },
        })

        const [job] = yield* Effect.promise(
          () =>
            client<
              {
                job_type: string
                correlation_id: string
                idempotency_key: string
                payload: unknown
              }[]
            >`
            select job_type, correlation_id, idempotency_key, payload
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
            jobType: ProcessPostCommitJobTypes.cancellation,
            idempotencyKey: input.idempotencyKey,
            priority: ProcessLifecycleJobPriority,
            status: "pending",
            leaseUntil: null,
            attempts: 0,
            correlationId: input.correlationId,
          },
        )
        assert.deepStrictEqual(job, {
          job_type: "process.order_cancellation.post_commit",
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
        assert.deepStrictEqual((yield* Effect.promise(() => readCounts(client, tenantId)))[0], {
          workflow_runs: "2",
          events: "4",
          jobs: "2",
          journals: "2",
        })

        const mismatchedCancelledOrderFactsResult = {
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
            set result = ${JSON.stringify(mismatchedCancelledOrderFactsResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)

        const mismatchedCancelledOrderStateResult = {
          ...result,
          order: { ...result.order, status: "confirmed" as const },
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(mismatchedCancelledOrderStateResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)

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
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)

        const detachedReservationResult = {
          ...result,
          releasedReservations: result.releasedReservations.map((reservation, index) =>
            index === 0 ? { ...reservation, tenantId: uuidv7() } : reservation,
          ),
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(detachedReservationResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)

        const mismatchedReservationResult = {
          ...result,
          releasedReservations: result.releasedReservations.map((reservation, index) =>
            index === 0 ? { ...reservation, id: uuidv7() } : reservation,
          ),
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(mismatchedReservationResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)

        const mismatchedReservationDetailsResult = {
          ...result,
          releasedReservations: result.releasedReservations.map((reservation, index) =>
            index === 0 ? { ...reservation, quantity: "999" } : reservation,
          ),
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(mismatchedReservationDetailsResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)

        const selfReversalJournalResult = {
          ...result,
          reversalJournal: { ...result.reversalJournal, id: confirmation.journal.id },
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(selfReversalJournalResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)

        const mismatchedReversalJournalStateResult = {
          ...result,
          reversalJournal: { ...result.reversalJournal, status: "posted" as const },
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(mismatchedReversalJournalStateResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)

        const mismatchedReversalJournalLinesResult = {
          ...result,
          reversalJournal: {
            ...result.reversalJournal,
            lines: result.reversalJournal.lines.map((line, index) =>
              index === 0 ? { ...line, accountId: uuidv7() } : line,
            ),
          },
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(mismatchedReversalJournalLinesResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)
        const crossLinkedCancellationJobResult = { ...result, jobId: uuidv7() }
        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(crossLinkedCancellationJobResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)

        const mismatchedCancellationEventPayload = {
          workflowRunId: result.workflowRunId,
          confirmationWorkflowRunId: confirmation.workflowRunId,
          orderId: order.id,
          reservationIds: result.releasedReservations.map(({ id }) => id),
          reversalJournalId: uuidv7(),
        }

        yield* Effect.promise(
          () =>
            client`
            update messaging.event_outbox
            set payload = ${JSON.stringify(mismatchedCancellationEventPayload)}::jsonb
            where id = ${result.eventId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)
        const crossLinkedCancellationEventResult = { ...result, eventId: uuidv7() }
        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(crossLinkedCancellationEventResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)

        const detachedJournalResult = {
          ...result,
          reversalJournal: { ...result.reversalJournal, tenantId: uuidv7() },
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(detachedJournalResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)

        const mismatchedJournalResult = {
          ...result,
          reversalJournal: {
            ...result.reversalJournal,
            reversesEntryId: uuidv7(),
          },
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(mismatchedJournalResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)
        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = jsonb_set(result, '{workflowRunId}', to_jsonb(${uuidv7()}::text))
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.cancelOrder(input)), WorkflowResultCorrupt)
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "fulfillment rolls back prior reservation changes when a later reservation is invalid",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, process, order, warehouse, legalEntity } = yield* prepare(
          client,
          "FULFILL-ROLLBACK",
        )

        const confirmation = yield* process.confirmOrder({
          principal,
          tenantId,
          orderId: order.id,
          warehouseId: warehouse.id,
          legalEntityId: legalEntity.id,
          commandId: "command-confirm-fulfill-rollback-1",
          correlationId: "correlation-confirm-fulfill-rollback-1",
          causationId: "causation-confirm-fulfill-rollback-1",
          idempotencyKey: "confirm-fulfill-rollback-1",
        })

        const orderedReservations = confirmation.reservations.toSorted((a, b) =>
          a.id.localeCompare(b.id),
        )

        const firstReservation = orderedReservations[0]!
        const invalidReservation = orderedReservations.at(-1)!
        yield* Effect.promise(() =>
          client.begin(async (transaction) => {
            await transaction`
              update inventory.reservations
              set status = 'released'
              where tenant_id = ${tenantId} and id = ${invalidReservation.id}
            `
            await transaction`
              update inventory.stock_balances
              set reserved = reserved - ${invalidReservation.quantity}
              where tenant_id = ${tenantId}
                and warehouse_id = ${invalidReservation.warehouseId}
                and item_id = ${invalidReservation.itemId}
            `
          }),
        )
        const beforeCounts = (yield* Effect.promise(() => readCounts(client, tenantId)))[0]!

        const beforeBalances = yield* Effect.promise(
          () =>
            client<{ item_id: string; on_hand: string; reserved: string }[]>`
            select item_id, on_hand::text, reserved::text
            from inventory.stock_balances
            where tenant_id = ${tenantId} and warehouse_id = ${warehouse.id}
            order by item_id
          `,
        )

        const beforeReservations = yield* Effect.promise(
          () =>
            client<{ id: string; status: string }[]>`
            select id, status
            from inventory.reservations
            where tenant_id = ${tenantId}
            order by id
          `,
        )

        const failure = yield* Effect.flip(
          process.fulfillOrder({
            principal,
            tenantId,
            orderId: order.id,
            commandId: "command-fulfill-rollback-1",
            correlationId: "correlation-fulfill-rollback-1",
            causationId: "causation-fulfill-rollback-1",
            idempotencyKey: "fulfill-rollback-1",
          }),
        )

        assert.instanceOf(failure, StockReservationInvalidState)
        assert.strictEqual(failure.status, "released")

        const afterCounts = (yield* Effect.promise(() => readCounts(client, tenantId)))[0]!

        const afterBalances = yield* Effect.promise(
          () =>
            client<{ item_id: string; on_hand: string; reserved: string }[]>`
            select item_id, on_hand::text, reserved::text
            from inventory.stock_balances
            where tenant_id = ${tenantId} and warehouse_id = ${warehouse.id}
            order by item_id
          `,
        )

        const afterReservations = yield* Effect.promise(
          () =>
            client<{ id: string; status: string }[]>`
            select id, status
            from inventory.reservations
            where tenant_id = ${tenantId}
            order by id
          `,
        )

        assert.deepStrictEqual(afterCounts, beforeCounts)
        assert.deepStrictEqual(afterBalances, beforeBalances)
        assert.deepStrictEqual(afterReservations, beforeReservations)
        assert.strictEqual(
          afterReservations.find(({ id }) => id === firstReservation.id)?.status,
          "active",
        )
        assert.strictEqual(
          afterReservations.find(({ id }) => id === invalidReservation.id)?.status,
          "released",
        )
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "fulfillment success, replay, conflict, and atomic cancellation rejection",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, tenantId, process, order, warehouse, legalEntity, widget, cable } =
          yield* prepare(client, "FULFILL")

        const confirmation = yield* process.confirmOrder({
          principal,
          tenantId,
          orderId: order.id,
          warehouseId: warehouse.id,
          legalEntityId: legalEntity.id,
          commandId: "command-confirm-fulfill-1",
          correlationId: "correlation-confirm-fulfill-1",
          causationId: "causation-confirm-fulfill-1",
          idempotencyKey: "confirm-fulfill-1",
        })

        const input = {
          principal,
          tenantId,
          orderId: order.id,
          commandId: "command-fulfill-1",
          correlationId: "correlation-fulfill-1",
          causationId: "causation-fulfill-1",
          idempotencyKey: "fulfill-1",
        }

        const [concurrentFulfillment, concurrentRetry] = yield* Effect.all(
          [process.fulfillOrder(input), process.fulfillOrder(input)] as const,
          { concurrency: "unbounded" },
        )

        const result = concurrentFulfillment
        const repeated = yield* process.fulfillOrder(input)
        assert.strictEqual(concurrentRetry.workflowRunId, result.workflowRunId)
        yield* authorization.suspendMember({
          userAccountId: principal.userAccountId,
          tenantId,
        })
        assert.instanceOf(yield* Effect.flip(process.fulfillOrder(input)), AuthorizationDenied)
        yield* authorization.activateMember({
          userAccountId: principal.userAccountId,
          tenantId,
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
        assert.strictEqual(decodedWorkflow.workflowType, ProcessWorkflowTypes.fulfillment)
        assert.deepStrictEqual(
          yield* Schema.decodeUnknownEffect(OrderFulfillmentPayload)(storedWorkflow?.payload),
          {
            orderId: input.orderId,
            commandId: input.commandId,
            correlationId: input.correlationId,
            causationId: input.causationId,
            idempotencyKey: input.idempotencyKey,
          },
        )
        assert.deepStrictEqual(
          yield* Schema.decodeUnknownEffect(OrderFulfillmentResult)(storedWorkflow?.result),
          result,
        )
        assert.strictEqual(repeated.workflowRunId, result.workflowRunId)
        assert.strictEqual(repeated.eventId, result.eventId)
        assert.strictEqual(repeated.jobId, result.jobId)
        assert.deepStrictEqual(
          repeated.fulfilledReservations.map(({ id }) => id),
          result.fulfilledReservations.map(({ id }) => id),
        )
        assert.instanceOf(
          yield* Effect.flip(process.fulfillOrder({ ...input, commandId: "changed-command" })),
          WorkflowIdempotencyConflict,
        )
        assert.strictEqual(result.order.status, "confirmed")

        const [event] = yield* Effect.promise(
          () =>
            client<{ payload: unknown }[]>`
            select payload from messaging.event_outbox where id = ${result.eventId}
          `,
        )

        const eventPayload = yield* Schema.decodeUnknownEffect(
          OrderFulfillmentCompletedEventPayload,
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
        assert.strictEqual(decodedEvent.eventType, ProcessOrderFulfillmentCompletedEvent.id)
        assert.strictEqual(decodedEvent.eventVersion, ProcessOrderFulfillmentCompletedEvent.version)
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
            aggregateType: ProcessOrderFulfillmentCompletedEvent.aggregateType,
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
        assert.deepStrictEqual(eventPayload, {
          workflowRunId: result.workflowRunId,
          confirmationWorkflowRunId: confirmation.workflowRunId,
          orderId: order.id,
          reservationIds: result.fulfilledReservations.map(({ id }) => id),
        })

        const [job] = yield* Effect.promise(
          () =>
            client<{ payload: unknown }[]>`
            select payload from process.jobs where id = ${result.jobId}
          `,
        )

        const jobPayload = yield* Schema.decodeUnknownEffect(ProcessPostCommitJobPayload)(
          job?.payload,
        )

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
            jobType: ProcessPostCommitJobTypes.fulfillment,
            idempotencyKey: input.idempotencyKey,
            priority: ProcessLifecycleJobPriority,
            status: "pending",
            leaseUntil: null,
            attempts: 0,
            correlationId: input.correlationId,
          },
        )
        assert.deepStrictEqual(jobPayload, {
          eventId: result.eventId,
          workflowRunId: result.workflowRunId,
          commandId: input.commandId,
          correlationId: input.correlationId,
          causationId: input.causationId,
          idempotencyKey: input.idempotencyKey,
        })
        assert.strictEqual(result.fulfilledReservations.length, confirmation.reservations.length)
        assert.strictEqual(
          result.fulfilledReservations.every(({ status }) => status === "fulfilled"),
          true,
        )

        const balances = yield* Effect.promise(
          () =>
            client<{ item_id: string; on_hand: string; reserved: string }[]>`
            select item_id, on_hand::text, reserved::text
            from inventory.stock_balances
            where tenant_id = ${tenantId} and warehouse_id = ${warehouse.id}
            order by item_id
          `,
        )

        assert.deepStrictEqual(
          balances,
          [
            { item_id: widget.id, on_hand: "8", reserved: "0" },
            { item_id: cable.id, on_hand: "9", reserved: "0" },
          ].toSorted((a, b) => a.item_id.localeCompare(b.item_id)),
        )

        const reservations = yield* Effect.promise(
          () =>
            client<{ id: string; status: string }[]>`
            select id, status
            from inventory.reservations
            where tenant_id = ${tenantId}
            order by id
          `,
        )

        assert.deepStrictEqual(
          reservations,
          confirmation.reservations
            .map(({ id }) => ({ id, status: "fulfilled" }))
            .toSorted((a, b) => a.id.localeCompare(b.id)),
        )
        const beforeCancellation = (yield* Effect.promise(() => readCounts(client, tenantId)))[0]!
        assert.deepStrictEqual(beforeCancellation, {
          workflow_runs: "2",
          events: "4",
          jobs: "2",
          journals: "1",
        })

        const cancellationError = yield* Effect.flip(
          process.cancelOrder({
            principal,
            tenantId,
            orderId: order.id,
            commandId: "command-cancel-fulfilled-1",
            correlationId: "correlation-cancel-fulfilled-1",
            causationId: "causation-cancel-fulfilled-1",
            idempotencyKey: "cancel-fulfilled-1",
          }),
        )

        assert.instanceOf(cancellationError, StockReservationInvalidState)

        const [storedOrder] = yield* Effect.promise(
          () =>
            client<{ status: string }[]>`select status from sales.orders where id = ${order.id}`,
        )

        assert.strictEqual(storedOrder?.status, "confirmed")
        assert.deepStrictEqual(
          (yield* Effect.promise(() => readCounts(client, tenantId)))[0],
          beforeCancellation,
        )

        const [cancelArtifacts] = yield* Effect.promise(
          () =>
            client<{ workflows: string; events: string; jobs: string; reversals: string }[]>`
            select
              (select count(*)::text from process.workflow_runs
                where tenant_id = ${tenantId} and workflow_type = 'sales.order.cancellation') as workflows,
              (select count(*)::text from messaging.event_outbox
                where tenant_id = ${tenantId} and event_type = 'process.order_cancellation.completed') as events,
              (select count(*)::text from process.jobs
                where tenant_id = ${tenantId} and job_type = 'process.order_cancellation.post_commit') as jobs,
              (select count(*)::text from accounting.journal_entries
                where tenant_id = ${tenantId} and reverses_entry_id is not null) as reversals
          `,
        )

        assert.deepStrictEqual(cancelArtifacts, {
          workflows: "0",
          events: "0",
          jobs: "0",
          reversals: "0",
        })

        const mismatchedFulfilledOrderFactsResult = {
          ...result,
          order: {
            ...result.order,
            customerId: uuidv7(),
          },
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(mismatchedFulfilledOrderFactsResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.fulfillOrder(input)), WorkflowResultCorrupt)

        const mismatchedFulfilledOrderStateResult = {
          ...result,
          order: { ...result.order, status: "cancelled" as const },
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(mismatchedFulfilledOrderStateResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.fulfillOrder(input)), WorkflowResultCorrupt)

        const mismatchedFulfilledReservationDetailsResult = {
          ...result,
          fulfilledReservations: result.fulfilledReservations.map((reservation, index) =>
            index === 0 ? { ...reservation, quantity: "999" } : reservation,
          ),
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(mismatchedFulfilledReservationDetailsResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.fulfillOrder(input)), WorkflowResultCorrupt)
        const crossLinkedFulfillmentJobResult = { ...result, jobId: uuidv7() }
        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(crossLinkedFulfillmentJobResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.fulfillOrder(input)), WorkflowResultCorrupt)

        const mismatchedFulfillmentEventPayload = {
          workflowRunId: result.workflowRunId,
          confirmationWorkflowRunId: confirmation.workflowRunId,
          orderId: uuidv7(),
          reservationIds: result.fulfilledReservations.map(({ id }) => id),
        }

        yield* Effect.promise(
          () =>
            client`
            update messaging.event_outbox
            set payload = ${JSON.stringify(mismatchedFulfillmentEventPayload)}::jsonb
            where id = ${result.eventId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.fulfillOrder(input)), WorkflowResultCorrupt)
        const crossLinkedFulfillmentEventResult = { ...result, eventId: uuidv7() }
        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(crossLinkedFulfillmentEventResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.fulfillOrder(input)), WorkflowResultCorrupt)

        const detachedFulfilledReservationResult = {
          ...result,
          fulfilledReservations: result.fulfilledReservations.map((reservation, index) =>
            index === 0 ? { ...reservation, tenantId: uuidv7() } : reservation,
          ),
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(detachedFulfilledReservationResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.fulfillOrder(input)), WorkflowResultCorrupt)

        const mismatchedFulfilledReservationResult = {
          ...result,
          fulfilledReservations: result.fulfilledReservations.map((reservation, index) =>
            index === 0 ? { ...reservation, id: uuidv7() } : reservation,
          ),
        }

        yield* Effect.promise(
          () =>
            client`
            update process.workflow_runs
            set result = ${JSON.stringify(mismatchedFulfilledReservationResult)}::jsonb
            where id = ${result.workflowRunId}
          `,
        )
        assert.instanceOf(yield* Effect.flip(process.fulfillOrder(input)), WorkflowResultCorrupt)
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "cancellation atomic rollback when revenue reversal fails",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, process, order, warehouse, legalEntity } = yield* prepare(
          client,
          "REVERSE-FAIL",
        )

        const confirmation = yield* process.confirmOrder({
          principal,
          tenantId,
          orderId: order.id,
          warehouseId: warehouse.id,
          legalEntityId: legalEntity.id,
          commandId: "command-confirm-reverse-fail-1",
          correlationId: "correlation-confirm-reverse-fail-1",
          idempotencyKey: "confirm-reverse-fail-1",
        })

        yield* Effect.promise(
          () =>
            client`
            update accounting.accounting_periods
            set status = 'closed'
            where tenant_id = ${tenantId} and legal_entity_id = ${legalEntity.id}
          `,
        )
        const before = (yield* Effect.promise(() => readCounts(client, tenantId)))[0]!

        const error = yield* Effect.flip(
          process.cancelOrder({
            principal,
            tenantId,
            orderId: order.id,
            commandId: "command-cancel-reverse-fail-1",
            correlationId: "correlation-cancel-reverse-fail-1",
            idempotencyKey: "cancel-reverse-fail-1",
          }),
        )

        assert.strictEqual(error._tag, "AccountingPeriodNotOpen")

        const [storedOrder] = yield* Effect.promise(
          () =>
            client<{ status: string }[]>`select status from sales.orders where id = ${order.id}`,
        )

        assert.strictEqual(storedOrder?.status, "confirmed")

        const reservations = yield* Effect.promise(
          () =>
            client<{ id: string; status: string }[]>`
            select id, status from inventory.reservations
            where tenant_id = ${tenantId}
            order by id
          `,
        )

        assert.deepStrictEqual(
          reservations,
          confirmation.reservations
            .map(({ id }) => ({ id, status: "active" }))
            .toSorted((a, b) => a.id.localeCompare(b.id)),
        )
        assert.deepStrictEqual(
          (yield* Effect.promise(() => readCounts(client, tenantId)))[0],
          before,
        )
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "cancel and fulfillment require a succeeded confirmation without changing counts",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, process, order } = yield* prepare(client, "MISSING")
        const before = (yield* Effect.promise(() => readCounts(client, tenantId)))[0]!

        const lifecycleInput = {
          principal,
          tenantId,
          orderId: order.id,
          commandId: "command-missing-confirmation-1",
          correlationId: "correlation-missing-confirmation-1",
          causationId: null,
          idempotencyKey: "missing-confirmation-1",
        }

        assert.instanceOf(
          yield* Effect.flip(process.cancelOrder(lifecycleInput)),
          OrderConfirmationNotFound,
        )
        assert.deepStrictEqual(
          (yield* Effect.promise(() => readCounts(client, tenantId)))[0],
          before,
        )
        assert.instanceOf(
          yield* Effect.flip(
            process.fulfillOrder({
              ...lifecycleInput,
              commandId: "command-missing-confirmation-2",
              idempotencyKey: "missing-confirmation-2",
            }),
          ),
          OrderConfirmationNotFound,
        )
        assert.deepStrictEqual(
          (yield* Effect.promise(() => readCounts(client, tenantId)))[0],
          before,
        )
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "rejects a mixed cancellation and fulfillment race with one durable winner",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, process, order, warehouse, legalEntity } = yield* prepare(
          client,
          "MIXED-RACE",
        )

        yield* process.confirmOrder({
          principal,
          tenantId,
          orderId: order.id,
          warehouseId: warehouse.id,
          legalEntityId: legalEntity.id,
          commandId: "command-confirm-mixed-race-1",
          correlationId: "correlation-confirm-mixed-race-1",
          causationId: null,
          idempotencyKey: "confirm-mixed-race-1",
        })

        const cancellationInput = {
          principal,
          tenantId,
          orderId: order.id,
          commandId: "command-cancel-mixed-race-1",
          correlationId: "correlation-cancel-mixed-race-1",
          causationId: null,
          idempotencyKey: "cancel-mixed-race-1",
        }

        const fulfillmentInput = {
          principal,
          tenantId,
          orderId: order.id,
          commandId: "command-fulfill-mixed-race-1",
          correlationId: "correlation-fulfill-mixed-race-1",
          causationId: null,
          idempotencyKey: "fulfill-mixed-race-1",
        }

        const [cancellationOutcome, fulfillmentOutcome] = yield* Effect.all(
          [
            process.cancelOrder(cancellationInput).pipe(Effect.result),
            process.fulfillOrder(fulfillmentInput).pipe(Effect.result),
          ] as const,
          { concurrency: "unbounded" },
        )

        const lifecycleOutcomes: ReadonlyArray<Result.Result<unknown, unknown>> = [
          cancellationOutcome,
          fulfillmentOutcome,
        ]

        const concurrentLifecycleSuccesses = lifecycleOutcomes.filter(Result.isSuccess)
        assert.strictEqual(concurrentLifecycleSuccesses.length, 1)
        assert.strictEqual(lifecycleOutcomes.filter(Result.isFailure).length, 1)

        const [lifecycleRaceArtifacts] = yield* Effect.promise(
          () =>
            client<{ workflows: string; events: string; jobs: string; reversals: string }[]>`
            select
              (select count(*)::text from process.workflow_runs
                where tenant_id = ${tenantId}
                  and workflow_type in ('sales.order.cancellation', 'sales.order.fulfillment')) as workflows,
              (select count(*)::text from messaging.event_outbox
                where tenant_id = ${tenantId}
                  and event_type in ('process.order_cancellation.completed', 'process.order_fulfillment.completed')) as events,
              (select count(*)::text from process.jobs
                where tenant_id = ${tenantId}
                  and job_type in ('process.order_cancellation.post_commit', 'process.order_fulfillment.post_commit')) as jobs,
              (select count(*)::text from accounting.journal_entries
                where tenant_id = ${tenantId} and reverses_entry_id is not null) as reversals
          `,
        )

        assert.deepStrictEqual(lifecycleRaceArtifacts, {
          workflows: "1",
          events: "1",
          jobs: "1",
          reversals: Result.isSuccess(cancellationOutcome) ? "1" : "0",
        })

        const [storedOrder] = yield* Effect.promise(
          () =>
            client<{ status: string }[]>`select status from sales.orders where id = ${order.id}`,
        )

        const reservations = yield* Effect.promise(
          () =>
            client<{ id: string; status: string }[]>`
            select id, status
            from inventory.reservations
            where tenant_id = ${tenantId}
            order by id
          `,
        )

        if (storedOrder?.status === "cancelled") {
          assert.strictEqual(cancellationOutcome._tag, "Success")
          assert.deepStrictEqual(
            reservations.map(({ status }) => status),
            ["released", "released"],
          )
        } else {
          assert.strictEqual(storedOrder?.status, "confirmed")
          assert.strictEqual(fulfillmentOutcome._tag, "Success")
          assert.deepStrictEqual(
            reservations.map(({ status }) => status),
            ["fulfilled", "fulfilled"],
          )
        }
      }),
    ),
)

it.effect.skipIf(databaseUrl === undefined)(
  "scopes order lifecycle workflow idempotency by tenant",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)

        const [tenant, otherTenant, fulfillmentTenant, otherFulfillmentTenant] =
          yield* Effect.promise(
            () =>
              client<{ id: string }[]>`
              insert into auth.tenants (slug)
              values
                (${uuidv7()}), (${uuidv7()}),
                (${uuidv7()}), (${uuidv7()})
              returning id
            `,
          )

        const authorizationLayer = makeAuthorizationTestLayer(
          [tenant!.id, otherTenant!.id, fulfillmentTenant!.id, otherFulfillmentTenant!.id].flatMap(
            (tenantId) =>
              capabilities.map((capability) => ({
                userAccountId: principal.userAccountId,
                tenantId,
                capability,
              })),
          ),
        )

        const first = yield* makeFixture(client, tenant!.id, "TENANT-A").pipe(
          Effect.provide(authorizationLayer),
        )

        const other = yield* makeFixture(client, otherTenant!.id, "TENANT-B").pipe(
          Effect.provide(authorizationLayer),
        )

        const sharedIdempotencyKey = "shared-confirmation-tenant-key"

        const firstResult = yield* first.process.confirmOrder({
          principal,
          tenantId: tenant!.id,
          orderId: first.order.id,
          warehouseId: first.warehouse.id,
          legalEntityId: first.legalEntity.id,
          commandId: "tenant-a-confirm-command",
          correlationId: "tenant-a-confirm-correlation",
          causationId: null,
          idempotencyKey: sharedIdempotencyKey,
        })

        const otherResult = yield* other.process.confirmOrder({
          principal,
          tenantId: otherTenant!.id,
          orderId: other.order.id,
          warehouseId: other.warehouse.id,
          legalEntityId: other.legalEntity.id,
          commandId: "tenant-b-confirm-command",
          correlationId: "tenant-b-confirm-correlation",
          causationId: null,
          idempotencyKey: sharedIdempotencyKey,
        })

        assert.notStrictEqual(firstResult.workflowRunId, otherResult.workflowRunId)
        assert.notStrictEqual(firstResult.eventId, otherResult.eventId)
        assert.notStrictEqual(firstResult.jobId, otherResult.jobId)
        assert.notStrictEqual(firstResult.journal.id, otherResult.journal.id)
        assert.strictEqual(firstResult.order.tenantId, tenant!.id)
        assert.strictEqual(otherResult.order.tenantId, otherTenant!.id)
        assert.instanceOf(
          yield* Effect.flip(
            other.process.cancelOrder({
              principal,
              tenantId: otherTenant!.id,
              orderId: first.order.id,
              commandId: "foreign-cancel-command",
              correlationId: "foreign-cancel-correlation",
              causationId: null,
              idempotencyKey: "foreign-cancel-key",
            }),
          ),
          OrderConfirmationNotFound,
        )
        assert.instanceOf(
          yield* Effect.flip(
            other.process.fulfillOrder({
              principal,
              tenantId: otherTenant!.id,
              orderId: first.order.id,
              commandId: "foreign-fulfill-command",
              correlationId: "foreign-fulfill-correlation",
              causationId: null,
              idempotencyKey: "foreign-fulfill-key",
            }),
          ),
          OrderConfirmationNotFound,
        )

        const workflowTenantCounts = yield* Effect.promise(
          () =>
            client<{ tenant_id: string; count: number }[]>`
            select tenant_id, count(*)::integer as count
            from process.workflow_runs
            where workflow_type = 'sales.order.confirmation'
              and idempotency_key = ${sharedIdempotencyKey}
            group by tenant_id
            order by tenant_id
          `,
        )

        assert.deepStrictEqual(
          workflowTenantCounts.map((row) => row.count),
          [1, 1],
        )
        const sharedCancellationKey = "shared-cancellation-tenant-key"

        const firstCancellation = yield* first.process.cancelOrder({
          principal,
          tenantId: tenant!.id,
          orderId: first.order.id,
          commandId: "tenant-a-cancel-command",
          correlationId: "tenant-a-cancel-correlation",
          causationId: null,
          idempotencyKey: sharedCancellationKey,
        })

        const otherCancellation = yield* other.process.cancelOrder({
          principal,
          tenantId: otherTenant!.id,
          orderId: other.order.id,
          commandId: "tenant-b-cancel-command",
          correlationId: "tenant-b-cancel-correlation",
          causationId: null,
          idempotencyKey: sharedCancellationKey,
        })

        assert.notStrictEqual(firstCancellation.workflowRunId, otherCancellation.workflowRunId)
        assert.notStrictEqual(firstCancellation.eventId, otherCancellation.eventId)
        assert.notStrictEqual(firstCancellation.jobId, otherCancellation.jobId)
        assert.notStrictEqual(
          firstCancellation.reversalJournal.id,
          otherCancellation.reversalJournal.id,
        )
        assert.strictEqual(firstCancellation.order.status, "cancelled")
        assert.strictEqual(otherCancellation.order.status, "cancelled")

        const lifecycleTenantCounts = yield* Effect.promise(
          () =>
            client<{ tenant_id: string; count: number }[]>`
            select tenant_id, count(*)::integer as count
            from process.workflow_runs
            where workflow_type = 'sales.order.cancellation'
              and idempotency_key = ${sharedCancellationKey}
            group by tenant_id
            order by tenant_id
          `,
        )

        assert.deepStrictEqual(
          lifecycleTenantCounts.map((row) => row.count),
          [1, 1],
        )
        assert.deepStrictEqual((yield* Effect.promise(() => readCounts(client, tenant!.id)))[0], {
          workflow_runs: "2",
          events: "4",
          jobs: "2",
          journals: "2",
        })
        assert.deepStrictEqual(
          (yield* Effect.promise(() => readCounts(client, otherTenant!.id)))[0],
          { workflow_runs: "2", events: "4", jobs: "2", journals: "2" },
        )

        const fulfillmentFirst = yield* makeFixture(
          client,
          fulfillmentTenant!.id,
          "FULFILLMENT-A",
        ).pipe(Effect.provide(authorizationLayer))

        const fulfillmentOther = yield* makeFixture(
          client,
          otherFulfillmentTenant!.id,
          "FULFILLMENT-B",
        ).pipe(Effect.provide(authorizationLayer))

        const sharedFulfillmentConfirmationKey = "shared-fulfillment-confirmation-key"
        yield* fulfillmentFirst.process.confirmOrder({
          principal,
          tenantId: fulfillmentTenant!.id,
          orderId: fulfillmentFirst.order.id,
          warehouseId: fulfillmentFirst.warehouse.id,
          legalEntityId: fulfillmentFirst.legalEntity.id,
          commandId: "fulfillment-a-confirm-command",
          correlationId: "fulfillment-a-confirm-correlation",
          causationId: null,
          idempotencyKey: sharedFulfillmentConfirmationKey,
        })
        yield* fulfillmentOther.process.confirmOrder({
          principal,
          tenantId: otherFulfillmentTenant!.id,
          orderId: fulfillmentOther.order.id,
          warehouseId: fulfillmentOther.warehouse.id,
          legalEntityId: fulfillmentOther.legalEntity.id,
          commandId: "fulfillment-b-confirm-command",
          correlationId: "fulfillment-b-confirm-correlation",
          causationId: null,
          idempotencyKey: sharedFulfillmentConfirmationKey,
        })
        const sharedFulfillmentKey = "shared-fulfillment-tenant-key"

        const firstFulfillment = yield* fulfillmentFirst.process.fulfillOrder({
          principal,
          tenantId: fulfillmentTenant!.id,
          orderId: fulfillmentFirst.order.id,
          commandId: "fulfillment-a-command",
          correlationId: "fulfillment-a-correlation",
          causationId: null,
          idempotencyKey: sharedFulfillmentKey,
        })

        const otherFulfillment = yield* fulfillmentOther.process.fulfillOrder({
          principal,
          tenantId: otherFulfillmentTenant!.id,
          orderId: fulfillmentOther.order.id,
          commandId: "fulfillment-b-command",
          correlationId: "fulfillment-b-correlation",
          causationId: null,
          idempotencyKey: sharedFulfillmentKey,
        })

        assert.notStrictEqual(firstFulfillment.workflowRunId, otherFulfillment.workflowRunId)
        assert.notStrictEqual(firstFulfillment.eventId, otherFulfillment.eventId)
        assert.notStrictEqual(firstFulfillment.jobId, otherFulfillment.jobId)
        assert.strictEqual(firstFulfillment.order.status, "confirmed")
        assert.strictEqual(otherFulfillment.order.status, "confirmed")
        assert(firstFulfillment.fulfilledReservations.every(({ status }) => status === "fulfilled"))
        assert(otherFulfillment.fulfilledReservations.every(({ status }) => status === "fulfilled"))

        const fulfillmentTenantCounts = yield* Effect.promise(
          () =>
            client<{ tenant_id: string; count: number }[]>`
            select tenant_id, count(*)::integer as count
            from process.workflow_runs
            where workflow_type = 'sales.order.fulfillment'
              and idempotency_key = ${sharedFulfillmentKey}
            group by tenant_id
            order by tenant_id
          `,
        )

        assert.deepStrictEqual(
          fulfillmentTenantCounts.map((row) => row.count),
          [1, 1],
        )
        assert.deepStrictEqual(
          (yield* Effect.promise(() => readCounts(client, fulfillmentTenant!.id)))[0],
          { workflow_runs: "2", events: "4", jobs: "2", journals: "1" },
        )
        assert.deepStrictEqual(
          (yield* Effect.promise(() => readCounts(client, otherFulfillmentTenant!.id)))[0],
          { workflow_runs: "2", events: "4", jobs: "2", journals: "1" },
        )
      }),
    ),
)
