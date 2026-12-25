import { and, asc, desc, eq, gt, lte, or, sql } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Data from "effect/Data"

import {
  invoicePreflightJobResumes,
  jobFenceScopes,
  processJobs,
  workflowRuns,
} from "../../../../db/schema/process.ts"
import {
  CurrentDatabaseTransaction,
  Database,
  DatabaseFailure,
  type DurableJob,
  DurableJobEnqueuer,
  DurableJobInput,
  isDatabaseConstraint,
  requireExactMajorToMinor,
  uuidv7,
  canonicalize,
} from "../../../../framework/foundation/mod.ts"
import {
  AccountingCapabilities,
  AccountingPeriodNotOpen,
  AccountingService,
  FinancialEngineActivated,
  JournalEntry,
  JournalIdempotencyConflict,
  RevenueJournalNotFound,
  RevenuePostingProfileNotFound,
} from "../../accounting/mod.ts"
import {
  AuthorizationDenied,
  AuthorizationService,
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  StockReservation,
  StockReservationIdempotencyConflict,
  StockReservationInvalidState,
  StockReservationLegalEntityMismatch,
  StockReservationNotFound,
  StockUnavailable,
  type LotExpired,
  type LotRetestDue,
  type StockDayClosed,
  type TrackedIdentityInvalid,
  type TrackedIdentityRequired,
  type TrackedIdentityUnavailable,
} from "../../inventory/mod.ts"
import {
  EventIdempotencyConflict,
  MessagingService,
} from "../../../../framework/modules/messaging/mod.ts"
import {
  SalesCapabilities,
  SalesOrder,
  SalesOrderConfirmationIdempotencyConflict,
  SalesOrderHasDeliveries,
  SalesOrderInvalidState,
  SalesOrderNotFound,
  SalesService,
} from "../../sales/mod.ts"
import { ProcessCapabilities } from "./capabilities.ts"
import {
  OrderCancellationCompletedEventPayload,
  OrderConfirmationCompletedEventPayload,
  OrderFulfillmentCompletedEventPayload,
  ProcessOrderCancellationCompletedEvent,
  ProcessOrderConfirmationCompletedEvent,
  ProcessOrderFulfillmentCompletedEvent,
} from "./catalog.ts"

import {
  CancelOrderInput,
  ConfirmOrderConfirmationInput,
  FulfillOrderInput,
  ManualRecoveryInput,
  OrderCancellationResult,
  OrderConfirmationPayload,
  OrderConfirmationResult,
  OrderFulfillmentResult,
  ProcessJob,
  ProcessJobClaimInput,
  ProcessJobCompleteInput,
  ProcessJobFailInput,
  ProcessJobMaxAttempts,
  ProcessJobRenewInput,
  ProcessJobSummary,
  ProcessJobSummaryInput,
  ProcessPreflightRecoveryInput,
  ProcessPreflightResumeInput,
  InvoicePreflightResumeEvidence,
  ProcessCommunicationJobTypes,
  ProcessJobType,
  ProcessLifecycleJobPriority,
  ProcessPostCommitJobPayload,
  ProcessPostCommitJobTypes,
  ProcessService,
  ProcessWorkflowTypes,
  RecoverOrderConfirmationInput,
  WorkflowRun,
} from "./contract.ts"

import {
  OrderConfirmationCorrupt,
  OrderConfirmationNotFound,
  ProcessJobCorrupt,
  ProcessJobLeaseLost,
  ProcessJobNotRecoverable,
  ProcessJobNotFound,
  ProcessJobTransactionRequired,
  WorkflowAlreadyCompleted,
  WorkflowAlreadyInProgress,
  WorkflowIdempotencyConflict,
  WorkflowManualRecoveryRequired,
  WorkflowOutcomeUnknown,
  WorkflowResultCorrupt,
  WorkflowRunNotFound,
} from "./errors.ts"

class WorkflowRunAlreadyExists extends Error {}

type OrderConfirmationFailure =
  | AccountingPeriodNotOpen
  | FinancialEngineActivated
  | AuthorizationDenied
  | DatabaseFailure
  | EventIdempotencyConflict
  | JournalIdempotencyConflict
  | RevenuePostingProfileNotFound
  | SalesOrderConfirmationIdempotencyConflict
  | SalesOrderInvalidState
  | SalesOrderNotFound
  | Schema.SchemaError
  | StockReservationIdempotencyConflict
  | StockReservationLegalEntityMismatch
  | StockUnavailable
  | LotExpired
  | LotRetestDue
  | StockDayClosed
  | TrackedIdentityInvalid
  | TrackedIdentityRequired
  | TrackedIdentityUnavailable
  | WorkflowAlreadyCompleted
  | WorkflowAlreadyInProgress
  | WorkflowIdempotencyConflict
  | WorkflowManualRecoveryRequired
  | WorkflowOutcomeUnknown
  | WorkflowResultCorrupt
  | WorkflowRunNotFound

type OrderLifecycleFailure =
  | AccountingPeriodNotOpen
  | FinancialEngineActivated
  | AuthorizationDenied
  | DatabaseFailure
  | EventIdempotencyConflict
  | JournalIdempotencyConflict
  | OrderConfirmationCorrupt
  | OrderConfirmationNotFound
  | RevenueJournalNotFound
  | RevenuePostingProfileNotFound
  | SalesOrderHasDeliveries
  | SalesOrderInvalidState
  | SalesOrderNotFound
  | Schema.SchemaError
  | StockReservationInvalidState
  | StockReservationNotFound
  | StockUnavailable
  | LotExpired
  | LotRetestDue
  | StockDayClosed
  | TrackedIdentityInvalid
  | TrackedIdentityRequired
  | TrackedIdentityUnavailable
  | WorkflowAlreadyInProgress
  | WorkflowIdempotencyConflict
  | WorkflowOutcomeUnknown
  | WorkflowResultCorrupt

const workflowType = ProcessWorkflowTypes.confirmation
const cancellationWorkflowType = ProcessWorkflowTypes.cancellation
const fulfillmentWorkflowType = ProcessWorkflowTypes.fulfillment

const withProcessOperationNames = (service: ProcessService): ProcessService => ({
  confirmOrder: Effect.fn("ProcessService.confirmOrder")(
    (input: Parameters<typeof service.confirmOrder>[0]) => service.confirmOrder(input),
  ),
  cancelOrder: Effect.fn("ProcessService.cancelOrder")(
    (input: Parameters<typeof service.cancelOrder>[0]) => service.cancelOrder(input),
  ),
  fulfillOrder: Effect.fn("ProcessService.fulfillOrder")(
    (input: Parameters<typeof service.fulfillOrder>[0]) => service.fulfillOrder(input),
  ),
  recoverOrder: Effect.fn("ProcessService.recoverOrder")(
    (input: Parameters<typeof service.recoverOrder>[0]) => service.recoverOrder(input),
  ),
  markManualRecovery: Effect.fn("ProcessService.markManualRecovery")(
    (input: Parameters<typeof service.markManualRecovery>[0]) => service.markManualRecovery(input),
  ),
  claimJob: Effect.fn("ProcessService.claimJob")((input: Parameters<typeof service.claimJob>[0]) =>
    service.claimJob(input),
  ),
  getJobSummary: Effect.fn("ProcessService.getJobSummary")(
    (input: Parameters<typeof service.getJobSummary>[0]) => service.getJobSummary(input),
  ),
  lockInvoicePreflightRecovery: Effect.fn("ProcessService.lockInvoicePreflightRecovery")(
    (input: Parameters<typeof service.lockInvoicePreflightRecovery>[0]) =>
      service.lockInvoicePreflightRecovery(input),
  ),
  resumeInvoicePreflight: Effect.fn("ProcessService.resumeInvoicePreflight")(
    (input: Parameters<typeof service.resumeInvoicePreflight>[0]) =>
      service.resumeInvoicePreflight(input),
  ),
  renewJob: Effect.fn("ProcessService.renewJob")((input: Parameters<typeof service.renewJob>[0]) =>
    service.renewJob(input),
  ),
  lockFencedJob: Effect.fn("ProcessService.lockFencedJob")(
    (input: Parameters<typeof service.lockFencedJob>[0]) => service.lockFencedJob(input),
  ),
  completeJob: Effect.fn("ProcessService.completeJob")(
    (input: Parameters<typeof service.completeJob>[0]) => service.completeJob(input),
  ),
  completeFencedJob: Effect.fn("ProcessService.completeFencedJob")(
    (input: Parameters<typeof service.completeFencedJob>[0]) => service.completeFencedJob(input),
  ),
  failJob: Effect.fn("ProcessService.failJob")((input: Parameters<typeof service.failJob>[0]) =>
    service.failJob(input),
  ),
})

const defaultFenceScope = (tenantId: string, jobType: string, idempotencyKey: string) =>
  `job:${tenantId}:${jobType}:${idempotencyKey}`

export const makeProcessJobEnqueuer = Effect.gen(function* () {
  const database = yield* Database

  return {
    enqueue: (input) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(DurableJobInput)(input)
        const payload = yield* Schema.decodeUnknownEffect(Schema.Json)(decoded.payload)
        const jobType = yield* Schema.decodeUnknownEffect(ProcessJobType)(decoded.jobType)

        const fenceScope =
          decoded.fenceScope ?? defaultFenceScope(decoded.tenantId, jobType, decoded.idempotencyKey)

        const existingRows = yield* database.query(
          (db) =>
            db
              .select({
                id: processJobs.id,
                tenantId: processJobs.tenantId,
                fenceScope: processJobs.fenceScope,
                jobType: processJobs.jobType,
                idempotencyKey: processJobs.idempotencyKey,
                priority: processJobs.priority,
                payload: processJobs.payload,
                correlationId: processJobs.correlationId,
              })
              .from(processJobs)
              .where(
                and(
                  eq(processJobs.tenantId, decoded.tenantId),
                  eq(processJobs.jobType, jobType),
                  eq(processJobs.idempotencyKey, decoded.idempotencyKey),
                ),
              )
              .for("update"),
          "process.job.enqueue.lookup",
        )

        const existing = existingRows[0]

        if (existing !== undefined) {
          if (decoded.fenceScope !== null && existing.fenceScope !== fenceScope) {
            return yield* Effect.fail(
              new DatabaseFailure({
                operation: "process.job.enqueue.fence_scope",
                cause: "idempotent job fence scope cannot change",
              }),
            )
          }

          const existingPayload = yield* Schema.decodeUnknownEffect(Schema.Json)(existing.payload)

          return {
            jobId: existing.id,
            tenantId: existing.tenantId,
            fenceScope: existing.fenceScope,
            jobType: existing.jobType,
            idempotencyKey: existing.idempotencyKey,
            priority: existing.priority,
            payload: existingPayload,
            correlationId: existing.correlationId,
          } satisfies DurableJob
        }

        const [row] = yield* database.query(
          (db) =>
            db
              .insert(processJobs)
              .values({
                tenantId: decoded.tenantId,
                fenceScope,
                jobType,
                idempotencyKey: decoded.idempotencyKey,
                priority: decoded.priority,
                payload,
                correlationId: decoded.correlationId,
                scheduledAt:
                  decoded.scheduledAt === null ? undefined : new Date(decoded.scheduledAt),
              })
              .returning({
                id: processJobs.id,
                tenantId: processJobs.tenantId,
                fenceScope: processJobs.fenceScope,
                jobType: processJobs.jobType,
                idempotencyKey: processJobs.idempotencyKey,
                priority: processJobs.priority,
                payload: processJobs.payload,
                correlationId: processJobs.correlationId,
              }),
          "process.job.enqueue",
        )

        const rowPayload = yield* Schema.decodeUnknownEffect(Schema.Json)(row!.payload)

        return {
          jobId: row!.id,
          tenantId: row!.tenantId,
          fenceScope: row!.fenceScope,
          jobType: row!.jobType,
          idempotencyKey: row!.idempotencyKey,
          priority: row!.priority,
          payload: rowPayload,
          correlationId: row!.correlationId,
        } satisfies DurableJob
      }),
  } satisfies DurableJobEnqueuer
})

const processJobSelection = {
  id: processJobs.id,
  tenantId: processJobs.tenantId,
  fenceScope: processJobs.fenceScope,
  leaseGeneration: processJobs.leaseGeneration,
  jobType: processJobs.jobType,
  idempotencyKey: processJobs.idempotencyKey,
  priority: processJobs.priority,
  status: processJobs.status,
  scheduledAt: processJobs.scheduledAt,
  leaseUntil: processJobs.leaseUntil,
  leaseOwner: processJobs.leaseOwner,
  leaseToken: processJobs.leaseToken,
  attempts: processJobs.attempts,
  payload: processJobs.payload,
  correlationId: processJobs.correlationId,
}

const toProcessJob = (row: {
  readonly id: string
  readonly tenantId: string
  readonly fenceScope: string
  readonly leaseGeneration: string
  readonly jobType: string
  readonly idempotencyKey: string
  readonly priority: number
  readonly status: ProcessJob["status"]
  readonly scheduledAt: Date
  readonly leaseUntil: Date | null
  readonly leaseOwner: string | null
  readonly leaseToken: string | null
  readonly attempts: number
  readonly payload: Schema.Json
  readonly correlationId: string
}) => ({
  jobId: row.id,
  tenantId: row.tenantId,
  fenceScope: row.fenceScope,
  leaseGeneration: row.leaseGeneration,
  // SAFETY: job types are written only by ProcessService from ProcessJob["jobType"].
  jobType: row.jobType as ProcessJob["jobType"],
  idempotencyKey: row.idempotencyKey,
  priority: row.priority,
  status: row.status,
  scheduledAt: row.scheduledAt.toISOString(),
  leaseUntil: row.leaseUntil?.toISOString() ?? null,
  leaseOwner: row.leaseOwner,
  leaseToken: row.leaseToken,
  attempts: row.attempts,
  payload: row.payload,
  correlationId: row.correlationId,
})

const workflowRunSelection = {
  id: workflowRuns.id,
  tenantId: workflowRuns.tenantId,
  workflowType: workflowRuns.workflowType,
  idempotencyKey: workflowRuns.idempotencyKey,
  aggregateId: workflowRuns.aggregateId,
  status: workflowRuns.status,
  payload: workflowRuns.payload,
  result: workflowRuns.result,
  recoveryReason: workflowRuns.recoveryReason,
  completedAt: workflowRuns.completedAt,
}

type WorkflowRunRow = {
  readonly id: string
  readonly tenantId: string
  readonly workflowType: string
  readonly idempotencyKey: string
  readonly aggregateId: string
  readonly status: WorkflowRun["status"]
  readonly payload: Schema.Json
  readonly result: Schema.Json | null
  readonly recoveryReason: string | null
  readonly completedAt: Date | null
}

const toWorkflowRun = (row: WorkflowRunRow): WorkflowRun => ({
  id: row.id,
  tenantId: row.tenantId,
  workflowType,
  idempotencyKey: row.idempotencyKey,
  aggregateId: row.aggregateId,
  status: row.status,
  recoveryReason: row.recoveryReason,
  completedAt: row.completedAt?.toISOString() ?? null,
})

const businessPayload = (input: Schema.Schema.Type<typeof ConfirmOrderConfirmationInput>) => ({
  orderId: input.orderId,
  warehouseId: input.warehouseId,
  legalEntityId: input.legalEntityId,
  commandId: input.commandId,
  correlationId: input.correlationId,
  causationId: input.causationId,
  idempotencyKey: input.idempotencyKey,
})

const payloadMatches = (stored: Schema.Json, current: Schema.Json) =>
  JSON.stringify(canonicalize(stored)) === JSON.stringify(canonicalize(current))

const lifecyclePayload = (
  input: Schema.Schema.Type<typeof CancelOrderInput> | Schema.Schema.Type<typeof FulfillOrderInput>,
) => ({
  orderId: input.orderId,
  commandId: input.commandId,
  correlationId: input.correlationId,
  causationId: input.causationId,
  idempotencyKey: input.idempotencyKey,
})

type ConfirmationIdentity = Pick<
  Schema.Schema.Type<typeof ConfirmOrderConfirmationInput>,
  "tenantId" | "orderId" | "warehouseId" | "legalEntityId" | "idempotencyKey"
>

const moneyToMinor = (value: string) => requireExactMajorToMinor(value, 2)

const journalLinesAreInverse = (source: JournalEntry, reversal: JournalEntry) => {
  const reversalLines = reversal.lines
    .map((line) => `${line.accountId}:${moneyToMinor(line.debit)}:${moneyToMinor(line.credit)}`)
    .toSorted()

  const expectedReversalLines = source.lines
    .map((line) => `${line.accountId}:${moneyToMinor(line.credit)}:${moneyToMinor(line.debit)}`)
    .toSorted()

  return (
    source.lines.length === reversalLines.length &&
    JSON.stringify(reversalLines) === JSON.stringify(expectedReversalLines)
  )
}

/**
 * The one clock every host shares. Whether a job is due and whether a lease has run out are decided
 * in SQL with the database's own `now()`, never with a host's clock, so hosts whose clocks differ
 * cannot take a lease another host still holds or fail to see a job that is due.
 */
const databaseNow = sql`now()`

/** True when the lease has run out by the database's clock; a job with no lease counts as expired. */
const leaseExpired = sql<boolean>`coalesce(${processJobs.leaseUntil} <= now(), true)`

const leaseHeldBy = <
  Row extends {
    readonly status: string
    readonly leaseUntil: Date | null
    readonly leaseOwner: string | null
    readonly leaseToken: string | null
    readonly leaseGeneration: string
  },
>(
  current: Row,
  held: {
    readonly workerId: string
    readonly leaseToken: string
    readonly leaseGeneration: string
  },
): current is Row & { readonly leaseUntil: Date } =>
  current.status === "leased" &&
  current.leaseUntil !== null &&
  current.leaseOwner === held.workerId &&
  current.leaseToken === held.leaseToken &&
  current.leaseGeneration === held.leaseGeneration

const confirmationResultMatches = (
  result: OrderConfirmationResult,
  input: ConfirmationIdentity,
) => {
  const expectedLines = result.order.lines
    .map((line) => `${line.itemId}:${line.quantity}`)
    .toSorted()

  const actualLines = result.reservations
    .map((reservation) => `${reservation.itemId}:${reservation.quantity}`)
    .toSorted()

  const reservationIds = new Set(result.reservations.map(({ id }) => id))

  const orderTotal = result.order.lines.reduce(
    (total, line) => total + BigInt(line.quantity) * moneyToMinor(line.unitPrice),
    0n,
  )

  return (
    result.order.status === "confirmed" &&
    result.order.confirmedAt !== null &&
    reservationIds.size === result.reservations.length &&
    result.reservations.length === result.order.lines.length &&
    result.reservations.every(
      (reservation, index) =>
        reservation.tenantId === input.tenantId &&
        reservation.warehouseId === input.warehouseId &&
        reservation.status === "active" &&
        reservation.idempotencyKey === `${input.idempotencyKey}:line:${index}`,
    ) &&
    JSON.stringify(actualLines) === JSON.stringify(expectedLines) &&
    result.journal.lines.length === 2 &&
    result.journal.lines.reduce((total, line) => total + moneyToMinor(line.debit), 0n) ===
      result.journal.lines.reduce((total, line) => total + moneyToMinor(line.credit), 0n) &&
    result.journal.lines.reduce((total, line) => total + moneyToMinor(line.debit), 0n) ===
      moneyToMinor(result.order.total) &&
    orderTotal === moneyToMinor(result.order.total) &&
    result.journal.lines.every(
      (line) => moneyToMinor(line.debit) > 0n !== moneyToMinor(line.credit) > 0n,
    ) &&
    result.journal.tenantId === input.tenantId &&
    result.journal.status === "posted" &&
    result.journal.reversesEntryId === undefined &&
    result.journal.reference === `revenue:${input.legalEntityId}:${input.orderId}`
  )
}

const orderFactsMatch = (expected: SalesOrder, actual: SalesOrder) =>
  expected.id === actual.id &&
  expected.tenantId === actual.tenantId &&
  expected.customerId === actual.customerId &&
  expected.quotationId === actual.quotationId &&
  expected.confirmedAt === actual.confirmedAt &&
  expected.total === actual.total &&
  JSON.stringify(canonicalize(expected.lines)) === JSON.stringify(canonicalize(actual.lines))

export type FailJobOutcome = Data.TaggedEnum<{
  NotFound: {}
  LeaseLost: {}
  Failed: {
    readonly row: {
      id: string
      tenantId: string
      fenceScope: string
      leaseGeneration: string
      jobType: string
      idempotencyKey: string
      priority: number
      status: "manual_recovery" | "completed" | "failed" | "pending" | "leased"
      scheduledAt: Date
      leaseUntil: Date | null
      leaseOwner: string | null
      leaseToken: string | null
      attempts: number
      payload: Schema.Json
      correlationId: string
    }
  }
}>

export const FailJobOutcome = Data.taggedEnum<FailJobOutcome>()

export type CompleteJobOutcome = Data.TaggedEnum<{
  NotFound: {}
  LeaseLost: {}
  Completed: {
    readonly row: {
      id: string
      tenantId: string
      fenceScope: string
      leaseGeneration: string
      jobType: string
      idempotencyKey: string
      priority: number
      status: "manual_recovery" | "completed" | "failed" | "pending" | "leased"
      scheduledAt: Date
      leaseUntil: Date | null
      leaseOwner: string | null
      leaseToken: string | null
      attempts: number
      payload: Schema.Json
      correlationId: string
    }
  }
}>

export const CompleteJobOutcome = Data.taggedEnum<CompleteJobOutcome>()

type FencedJobOutcome = Data.TaggedEnum<{
  NotFound: {}
  LeaseLost: {}
  Locked: { readonly row: Parameters<typeof toProcessJob>[0] }
}>

const FencedJobOutcome = Data.taggedEnum<FencedJobOutcome>()

export type RenewJobOutcome = Data.TaggedEnum<{
  NotFound: {}
  LeaseLost: {}
  Updated: {
    readonly row: {
      id: string
      tenantId: string
      fenceScope: string
      leaseGeneration: string
      jobType: string
      idempotencyKey: string
      priority: number
      status: "manual_recovery" | "completed" | "failed" | "pending" | "leased"
      scheduledAt: Date
      leaseUntil: Date | null
      leaseOwner: string | null
      leaseToken: string | null
      attempts: number
      payload: Schema.Json
      correlationId: string
    }
  }
}>

export const RenewJobOutcome = Data.taggedEnum<RenewJobOutcome>()

export type MarkManualRecoveryOutcome = Data.TaggedEnum<{
  NotFound: {}
  Completed: {}
  Updated: { readonly run: ReturnType<typeof toWorkflowRun> }
}>

export const MarkManualRecoveryOutcome = Data.taggedEnum<MarkManualRecoveryOutcome>()

export const makeProcessService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const sales = yield* SalesService
  const inventory = yield* InventoryService
  const accounting = yield* AccountingService
  const messaging = yield* MessagingService
  const clock = yield* Clock.Clock
  const now = () => new Date(clock.currentTimeMillisUnsafe())

  const processJobMatches = (
    result: {
      readonly eventId: string
      readonly jobId: string
      readonly workflowRunId: string
    },
    input: {
      readonly tenantId: string
      readonly commandId: string
      readonly correlationId: string
      readonly causationId: string | null
      readonly idempotencyKey: string
    },
    jobType: string,
  ) =>
    Effect.gen(function* () {
      const [job] = yield* database.query(
        (db) =>
          db
            .select({
              tenantId: processJobs.tenantId,
              jobType: processJobs.jobType,
              priority: processJobs.priority,
              idempotencyKey: processJobs.idempotencyKey,
              correlationId: processJobs.correlationId,
              payload: processJobs.payload,
            })
            .from(processJobs)
            .where(and(eq(processJobs.id, result.jobId), eq(processJobs.tenantId, input.tenantId))),
        "process.workflow.job.replay.lookup",
      )

      if (
        job === undefined ||
        job.tenantId !== input.tenantId ||
        job.jobType !== jobType ||
        job.priority !== ProcessLifecycleJobPriority ||
        job.idempotencyKey !== input.idempotencyKey ||
        job.correlationId !== input.correlationId
      )
        return false

      const jobPayload = yield* Schema.decodeUnknownEffect(ProcessPostCommitJobPayload)(
        job.payload,
      ).pipe(
        Effect.mapError(
          () =>
            new WorkflowResultCorrupt({
              tenantId: input.tenantId,
              idempotencyKey: input.idempotencyKey,
            }),
        ),
      )

      return (
        jobPayload.eventId === result.eventId &&
        jobPayload.workflowRunId === result.workflowRunId &&
        jobPayload.commandId === input.commandId &&
        jobPayload.correlationId === input.correlationId &&
        jobPayload.causationId === input.causationId &&
        jobPayload.idempotencyKey === input.idempotencyKey
      )
    })

  const processEventMatches = <A extends { readonly eventId: string }>(
    result: A,
    input: {
      readonly principal?: { readonly userAccountId: string }
      readonly tenantId: string
      readonly commandId: string
      readonly correlationId: string
      readonly causationId: string | null
      readonly idempotencyKey: string
    },
    expected: {
      readonly eventType: string
      readonly eventVersion: number
      readonly aggregateType: string
      readonly aggregateId: string
      readonly payload: (result: A) => Schema.Json
    },
  ) =>
    Effect.gen(function* () {
      const event = yield* messaging.getEvent({
        tenantId: input.tenantId,
        eventId: result.eventId,
      })

      return (
        event !== undefined &&
        event.eventType === expected.eventType &&
        event.eventVersion === expected.eventVersion &&
        event.tenantId === input.tenantId &&
        event.aggregateType === expected.aggregateType &&
        event.aggregateId === expected.aggregateId &&
        event.commandId === input.commandId &&
        event.correlationId === input.correlationId &&
        event.causationId === input.causationId &&
        event.idempotencyKey === input.idempotencyKey &&
        event.actorPrincipalId === (input.principal?.userAccountId ?? event.actorPrincipalId) &&
        JSON.stringify(canonicalize(event.payload)) ===
          JSON.stringify(canonicalize(expected.payload(result)))
      )
    })

  const resolveExisting = (
    row: WorkflowRunRow,
    input: Schema.Schema.Type<typeof ConfirmOrderConfirmationInput>,
    payload: Schema.Json,
  ): Effect.Effect<OrderConfirmationResult, OrderConfirmationFailure> =>
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          SalesCapabilities.orderConfirm,
          SalesCapabilities.orderRead,
          InventoryCapabilities.stockReserve,
          AccountingCapabilities.revenuePost,
        ],
        (capability) =>
          authorization.authorize({
            principal: input.principal,
            tenantId: input.tenantId,
            capability,
            legalEntityId: input.legalEntityId,
          }),
        { discard: true },
      )

      if (!payloadMatches(row.payload, payload)) {
        return yield* Effect.fail(
          new WorkflowIdempotencyConflict({
            tenantId: input.tenantId,
            idempotencyKey: input.idempotencyKey,
          }),
        )
      }

      // The run names the legal entity of its stock and journal; Sales checks the order's own.
      yield* sales.getOrder({
        principal: input.principal,
        tenantId: input.tenantId,
        orderId: input.orderId,
      })

      if (row.status === "manual_recovery") {
        return yield* Effect.fail(
          new WorkflowManualRecoveryRequired({
            tenantId: input.tenantId,
            idempotencyKey: input.idempotencyKey,
            reason: row.recoveryReason ?? "manual recovery is required",
          }),
        )
      }

      if (row.status !== "succeeded" || row.result === null) {
        return yield* Effect.fail(
          new WorkflowAlreadyInProgress({
            tenantId: input.tenantId,
            idempotencyKey: input.idempotencyKey,
          }),
        )
      }

      const result = yield* Schema.decodeUnknownEffect(OrderConfirmationResult)(row.result).pipe(
        Effect.mapError(
          () =>
            new WorkflowResultCorrupt({
              tenantId: input.tenantId,
              idempotencyKey: input.idempotencyKey,
            }),
        ),
      )

      if (result.workflowRunId !== row.id) {
        return yield* Effect.fail(
          new WorkflowResultCorrupt({
            tenantId: input.tenantId,
            idempotencyKey: input.idempotencyKey,
          }),
        )
      }

      const jobMatches = yield* processJobMatches(
        result,
        input,
        ProcessPostCommitJobTypes.confirmation,
      )

      const eventMatches = yield* processEventMatches(result, input, {
        eventType: ProcessOrderConfirmationCompletedEvent.id,
        eventVersion: ProcessOrderConfirmationCompletedEvent.version,
        aggregateType: ProcessOrderConfirmationCompletedEvent.aggregateType,
        aggregateId: input.orderId,
        payload: (confirmed) => ({
          workflowRunId: confirmed.workflowRunId,
          orderId: confirmed.order.id,
          reservationIds: confirmed.reservations.map(({ id }) => id),
          journalId: confirmed.journal.id,
        }),
      })

      if (
        row.tenantId !== input.tenantId ||
        row.aggregateId !== input.orderId ||
        result.order.id !== input.orderId ||
        result.order.tenantId !== input.tenantId ||
        !confirmationResultMatches(result, input) ||
        result.journal.tenantId !== input.tenantId ||
        !jobMatches ||
        !eventMatches
      ) {
        return yield* Effect.fail(
          new WorkflowResultCorrupt({
            tenantId: input.tenantId,
            idempotencyKey: input.idempotencyKey,
          }),
        )
      }

      return result
    })

  const loadExistingAfterConflict = (
    input: Schema.Schema.Type<typeof ConfirmOrderConfirmationInput>,
    payload: Schema.Json,
  ) =>
    Effect.gen(function* () {
      const rows = yield* database.query(
        (db) =>
          db
            .select(workflowRunSelection)
            .from(workflowRuns)
            .where(
              and(
                eq(workflowRuns.tenantId, input.tenantId),
                eq(workflowRuns.workflowType, workflowType),
                eq(workflowRuns.idempotencyKey, input.idempotencyKey),
              ),
            ),
        "process.workflow.run.lookup",
      )

      const row = rows[0]

      if (row === undefined) {
        return yield* Effect.fail(
          new WorkflowAlreadyInProgress({
            tenantId: input.tenantId,
            idempotencyKey: input.idempotencyKey,
          }),
        )
      }

      return yield* resolveExisting(row, input, payload)
    })

  const loadConfirmation = (tenantId: string, orderId: string) =>
    Effect.gen(function* () {
      const rows = yield* database.query(
        (db) =>
          db
            .select(workflowRunSelection)
            .from(workflowRuns)
            .where(
              and(
                eq(workflowRuns.tenantId, tenantId),
                eq(workflowRuns.workflowType, workflowType),
                eq(workflowRuns.aggregateId, orderId),
                eq(workflowRuns.status, "succeeded"),
              ),
            )
            .for("update"),
        "process.order-confirmation.lock",
      )

      if (rows.length === 0) {
        return yield* Effect.fail(new OrderConfirmationNotFound({ tenantId, orderId }))
      }

      if (rows.length !== 1) {
        return yield* Effect.fail(new OrderConfirmationCorrupt({ tenantId, orderId }))
      }

      const row = rows[0]!

      const payload = yield* Schema.decodeUnknownEffect(OrderConfirmationPayload)(row.payload).pipe(
        Effect.mapError(() => new OrderConfirmationCorrupt({ tenantId, orderId })),
      )

      const result = yield* Schema.decodeUnknownEffect(OrderConfirmationResult)(row.result).pipe(
        Effect.mapError(() => new OrderConfirmationCorrupt({ tenantId, orderId })),
      )

      if (
        row.tenantId !== tenantId ||
        row.aggregateId !== orderId ||
        row.idempotencyKey !== payload.idempotencyKey ||
        payload.orderId !== orderId ||
        result.workflowRunId !== row.id ||
        result.order.id !== orderId ||
        result.order.tenantId !== tenantId ||
        !confirmationResultMatches(result, {
          tenantId,
          orderId,
          warehouseId: payload.warehouseId,
          legalEntityId: payload.legalEntityId,
          idempotencyKey: payload.idempotencyKey,
        })
      ) {
        return yield* Effect.fail(new OrderConfirmationCorrupt({ tenantId, orderId }))
      }

      const confirmationInput = {
        tenantId,
        commandId: payload.commandId,
        correlationId: payload.correlationId,
        causationId: payload.causationId,
        idempotencyKey: payload.idempotencyKey,
      }

      const jobMatches = yield* processJobMatches(
        result,
        confirmationInput,
        ProcessPostCommitJobTypes.confirmation,
      )

      const eventMatches = yield* processEventMatches(result, confirmationInput, {
        eventType: ProcessOrderConfirmationCompletedEvent.id,
        eventVersion: ProcessOrderConfirmationCompletedEvent.version,
        aggregateType: ProcessOrderConfirmationCompletedEvent.aggregateType,
        aggregateId: orderId,
        payload: (confirmed) => ({
          workflowRunId: confirmed.workflowRunId,
          orderId: confirmed.order.id,
          reservationIds: confirmed.reservations.map(({ id }) => id),
          journalId: confirmed.journal.id,
        }),
      })

      if (!jobMatches || !eventMatches) {
        return yield* Effect.fail(new OrderConfirmationCorrupt({ tenantId, orderId }))
      }

      return { payload, result }
    })

  const lifecycleReservationsMatch = (
    expected: ReadonlyArray<StockReservation>,
    actual: ReadonlyArray<StockReservation>,
    status: "released" | "fulfilled",
  ) => {
    const expectedById = new Map(expected.map((reservation) => [reservation.id, reservation]))
    const expectedIds = new Set(expectedById.keys())
    const actualIds = new Set(actual.map((reservation) => reservation.id))

    return (
      actual.length === expected.length &&
      actualIds.size === expectedIds.size &&
      [...expectedIds].every((id) => actualIds.has(id)) &&
      actual.every((reservation) => {
        const source = expectedById.get(reservation.id)

        return (
          source !== undefined &&
          reservation.tenantId === source.tenantId &&
          reservation.warehouseId === source.warehouseId &&
          reservation.itemId === source.itemId &&
          reservation.quantity === source.quantity &&
          reservation.idempotencyKey === source.idempotencyKey &&
          reservation.status === status
        )
      })
    )
  }

  const resolveLifecycleExisting = <
    A extends {
      readonly eventId: string
      readonly jobId: string
      readonly workflowRunId: string
      readonly order: { readonly id: string; readonly tenantId: string }
    },
  >(
    rows: ReadonlyArray<WorkflowRunRow>,
    input: Schema.Schema.Type<typeof CancelOrderInput>,
    payload: Schema.Json,
    decodeResult: (value: Schema.Json) => Effect.Effect<A, Schema.SchemaError>,
    jobType: string,
    event: {
      readonly eventType: string
      readonly eventVersion: number
      readonly aggregateType: string
      readonly payload: (result: A) => Schema.Json
    },
    resultMatches: (result: A) => boolean,
  ): Effect.Effect<
    A | undefined,
    | DatabaseFailure
    | Schema.SchemaError
    | WorkflowAlreadyInProgress
    | WorkflowIdempotencyConflict
    | WorkflowResultCorrupt
  > =>
    Effect.gen(function* () {
      if (rows.length === 0) return undefined

      const exact = rows.filter(
        (row) => row.aggregateId === input.orderId && row.idempotencyKey === input.idempotencyKey,
      )

      if (rows.length !== 1 || exact.length !== 1 || !payloadMatches(exact[0]!.payload, payload)) {
        return yield* Effect.fail(
          new WorkflowIdempotencyConflict({
            tenantId: input.tenantId,
            idempotencyKey: input.idempotencyKey,
          }),
        )
      }

      const row = exact[0]!

      if (row.status === "running") {
        return yield* Effect.fail(
          new WorkflowAlreadyInProgress({
            tenantId: input.tenantId,
            idempotencyKey: input.idempotencyKey,
          }),
        )
      }

      if (row.status !== "succeeded" || row.result === null) {
        return yield* Effect.fail(
          new WorkflowResultCorrupt({
            tenantId: input.tenantId,
            idempotencyKey: input.idempotencyKey,
          }),
        )
      }

      const result = yield* decodeResult(row.result).pipe(
        Effect.mapError(
          () =>
            new WorkflowResultCorrupt({
              tenantId: input.tenantId,
              idempotencyKey: input.idempotencyKey,
            }),
        ),
      )

      const jobMatches = yield* processJobMatches(result, input, jobType)

      const eventMatches = yield* processEventMatches(result, input, {
        ...event,
        aggregateId: input.orderId,
      })

      if (
        result.workflowRunId !== row.id ||
        result.order.id !== input.orderId ||
        result.order.tenantId !== input.tenantId ||
        !resultMatches(result) ||
        !jobMatches ||
        !eventMatches
      ) {
        return yield* Effect.fail(
          new WorkflowResultCorrupt({
            tenantId: input.tenantId,
            idempotencyKey: input.idempotencyKey,
          }),
        )
      }

      return result
    })

  const execute = (input: Schema.Codec.Encoded<typeof ConfirmOrderConfirmationInput>) =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(ConfirmOrderConfirmationInput)(input)
      const payload = businessPayload(decoded)

      const result = yield* database
        .withTransaction(
          Effect.gen(function* () {
            const existing = yield* database.query(
              (db) =>
                db
                  .select(workflowRunSelection)
                  .from(workflowRuns)
                  .where(
                    and(
                      eq(workflowRuns.tenantId, decoded.tenantId),
                      eq(workflowRuns.workflowType, workflowType),
                      eq(workflowRuns.idempotencyKey, decoded.idempotencyKey),
                    ),
                  ),
              "process.workflow.run.lookup",
            )

            if (existing[0] !== undefined) {
              return yield* resolveExisting(existing[0], decoded, payload)
            }

            const run = yield* database
              .query(
                (db) =>
                  db
                    .insert(workflowRuns)
                    .values({
                      tenantId: decoded.tenantId,
                      workflowType,
                      idempotencyKey: decoded.idempotencyKey,
                      aggregateId: decoded.orderId,
                      payload,
                    })
                    .returning({ id: workflowRuns.id }),
                "process.workflow.run.start",
              )
              .pipe(
                Effect.mapError((error) =>
                  isDatabaseConstraint(error, "workflow_runs_tenant_type_key")
                    ? new WorkflowRunAlreadyExists()
                    : error,
                ),
              )

            const order = yield* sales.confirmOrder({
              principal: decoded.principal,
              tenantId: decoded.tenantId,
              orderId: decoded.orderId,
              legalEntityId: decoded.legalEntityId,
              commandId: decoded.commandId,
              correlationId: decoded.correlationId,
              causationId: decoded.causationId,
              idempotencyKey: decoded.idempotencyKey,
            })

            const reservations = yield* Effect.forEach(order.lines, (line, index) =>
              inventory.reserveStock({
                principal: decoded.principal,
                tenantId: decoded.tenantId,
                warehouseId: decoded.warehouseId,
                legalEntityId: decoded.legalEntityId,
                itemId: line.itemId,
                quantity: line.quantity,
                idempotencyKey: `${decoded.idempotencyKey}:line:${index}`,
              }),
            )

            const journal = yield* accounting.postRevenueForOrder({
              principal: decoded.principal,
              tenantId: decoded.tenantId,
              legalEntityId: decoded.legalEntityId,
              orderId: order.id,
              commandId: decoded.commandId,
              correlationId: decoded.correlationId,
              causationId: decoded.causationId,
            })

            const eventPayload = yield* Schema.decodeUnknownEffect(
              OrderConfirmationCompletedEventPayload,
            )({
              workflowRunId: run[0]!.id,
              orderId: order.id,
              reservationIds: reservations.map((reservation) => reservation.id),
              journalId: journal.id,
            })

            const event = yield* messaging.append({
              eventId: uuidv7(),
              eventType: ProcessOrderConfirmationCompletedEvent.id,
              eventVersion: ProcessOrderConfirmationCompletedEvent.version,
              tenantId: decoded.tenantId,
              aggregateType: ProcessOrderConfirmationCompletedEvent.aggregateType,
              aggregateId: order.id,
              commandId: decoded.commandId,
              correlationId: decoded.correlationId,
              causationId: decoded.causationId,
              idempotencyKey: decoded.idempotencyKey,
              actorPrincipalId: decoded.principal.userAccountId,
              occurredAt: now().toISOString(),
              payload: eventPayload,
            })

            const jobPayload = yield* Schema.decodeUnknownEffect(ProcessPostCommitJobPayload)({
              eventId: event.eventId,
              workflowRunId: run[0]!.id,
              commandId: decoded.commandId,
              correlationId: decoded.correlationId,
              causationId: decoded.causationId,
              idempotencyKey: decoded.idempotencyKey,
            })

            const job = (yield* database.query(
              (db) =>
                db
                  .insert(processJobs)
                  .values({
                    tenantId: decoded.tenantId,
                    fenceScope: `process.order.confirmation:${decoded.tenantId}:${run[0]!.id}`,
                    jobType: ProcessPostCommitJobTypes.confirmation,
                    idempotencyKey: decoded.idempotencyKey,
                    priority: ProcessLifecycleJobPriority,
                    payload: jobPayload,
                    correlationId: decoded.correlationId,
                  })
                  .returning({ id: processJobs.id }),
              "process.job.enqueue",
            ))[0]!

            const result: OrderConfirmationResult = {
              workflowRunId: run[0]!.id,
              order,
              reservations,
              journal,
              eventId: event.eventId,
              jobId: job.id,
            }

            yield* database.query(
              (db) =>
                db
                  .update(workflowRuns)
                  .set({
                    status: "succeeded",
                    result,
                    completedAt: now(),
                    updatedAt: now(),
                  })
                  .where(eq(workflowRuns.id, run[0]!.id)),
              "process.workflow.run.complete",
            )

            return result
          }),
          "process.sales.order.confirmation",
        )
        .pipe(Effect.result)

      if (Result.isFailure(result)) {
        if (result.failure instanceof WorkflowRunAlreadyExists) {
          return yield* loadExistingAfterConflict(decoded, payload)
        }

        if (result.failure instanceof DatabaseFailure) {
          return yield* Effect.fail(
            new WorkflowOutcomeUnknown({
              tenantId: decoded.tenantId,
              idempotencyKey: decoded.idempotencyKey,
            }),
          )
        }

        return yield* Effect.fail(result.failure)
      }

      return result.success
    })

  const cancelOrder = (
    input: Schema.Codec.Encoded<typeof CancelOrderInput>,
    retry = false,
  ): Effect.Effect<OrderCancellationResult, OrderLifecycleFailure> =>
    Effect.gen(function* () {
      const { decoded, require } = yield* reachingCommand(authorization)(
        CancelOrderInput,
        SalesCapabilities.orderCancel,
      )(input)

      const payload = lifecyclePayload(decoded)

      const outcome = yield* database
        .withTransaction(
          Effect.gen(function* () {
            const confirmation = yield* loadConfirmation(decoded.tenantId, decoded.orderId)
            const { legalEntityId } = confirmation.payload
            yield* require(legalEntityId)
            yield* Effect.forEach(
              [InventoryCapabilities.stockRelease, AccountingCapabilities.revenueReverse],
              (capability) =>
                authorization.authorize({
                  principal: decoded.principal,
                  tenantId: decoded.tenantId,
                  capability,
                  legalEntityId,
                }),
              { discard: true },
            )

            const existingRows = yield* database.query(
              (db) =>
                db
                  .select(workflowRunSelection)
                  .from(workflowRuns)
                  .where(
                    and(
                      eq(workflowRuns.tenantId, decoded.tenantId),
                      eq(workflowRuns.workflowType, cancellationWorkflowType),
                      or(
                        eq(workflowRuns.aggregateId, decoded.orderId),
                        eq(workflowRuns.idempotencyKey, decoded.idempotencyKey),
                      ),
                    ),
                  ),
              "process.order-cancellation.lookup",
            )

            const existing = yield* resolveLifecycleExisting(
              existingRows,
              decoded,
              payload,
              Schema.decodeUnknownEffect(OrderCancellationResult),
              ProcessPostCommitJobTypes.cancellation,
              {
                eventType: ProcessOrderCancellationCompletedEvent.id,
                eventVersion: ProcessOrderCancellationCompletedEvent.version,
                aggregateType: ProcessOrderCancellationCompletedEvent.aggregateType,
                payload: (cancelled) => ({
                  workflowRunId: cancelled.workflowRunId,
                  confirmationWorkflowRunId: confirmation.result.workflowRunId,
                  orderId: cancelled.order.id,
                  reservationIds: cancelled.releasedReservations.map(({ id }) => id),
                  reversalJournalId: cancelled.reversalJournal.id,
                }),
              },
              (result) =>
                orderFactsMatch(confirmation.result.order, result.order) &&
                result.order.status === "cancelled" &&
                lifecycleReservationsMatch(
                  confirmation.result.reservations,
                  result.releasedReservations,
                  "released",
                ) &&
                result.releasedReservations.every(
                  (reservation) => reservation.tenantId === decoded.tenantId,
                ) &&
                result.reversalJournal.tenantId === decoded.tenantId &&
                result.reversalJournal.status === "reversed" &&
                result.reversalJournal.reference ===
                  `revenue-reversal:${confirmation.payload.legalEntityId}:${decoded.orderId}` &&
                result.reversalJournal.id !== confirmation.result.journal.id &&
                result.reversalJournal.reversesEntryId === confirmation.result.journal.id &&
                journalLinesAreInverse(confirmation.result.journal, result.reversalJournal),
            )

            if (existing !== undefined) {
              // The order is cancelled already: Sales only checks its own legal entity.
              yield* sales.cancelConfirmedOrder({
                principal: decoded.principal,
                tenantId: decoded.tenantId,
                orderId: decoded.orderId,
              })

              return existing
            }

            const [run] = yield* database
              .query(
                (db) =>
                  db
                    .insert(workflowRuns)
                    .values({
                      tenantId: decoded.tenantId,
                      workflowType: cancellationWorkflowType,
                      idempotencyKey: decoded.idempotencyKey,
                      aggregateId: decoded.orderId,
                      payload,
                    })
                    .returning({ id: workflowRuns.id }),
                "process.order-cancellation.start",
              )
              .pipe(
                Effect.mapError((error) =>
                  isDatabaseConstraint(error, "workflow_runs_tenant_type_key")
                    ? new WorkflowIdempotencyConflict({
                        tenantId: decoded.tenantId,
                        idempotencyKey: decoded.idempotencyKey,
                      })
                    : error,
                ),
              )

            const order = yield* sales.cancelConfirmedOrder({
              principal: decoded.principal,
              tenantId: decoded.tenantId,
              orderId: decoded.orderId,
            })

            const releasedReservations = yield* Effect.forEach(
              confirmation.result.reservations.toSorted((a, b) => a.id.localeCompare(b.id)),
              (reservation) =>
                inventory.releaseReservation({
                  principal: decoded.principal,
                  tenantId: decoded.tenantId,
                  reservationId: reservation.id,
                }),
            )

            const reversalJournal = yield* accounting.reverseRevenueForOrder({
              principal: decoded.principal,
              tenantId: decoded.tenantId,
              legalEntityId: confirmation.payload.legalEntityId,
              orderId: decoded.orderId,
            })

            const eventPayload = yield* Schema.decodeUnknownEffect(
              OrderCancellationCompletedEventPayload,
            )({
              workflowRunId: run!.id,
              confirmationWorkflowRunId: confirmation.result.workflowRunId,
              orderId: decoded.orderId,
              reservationIds: releasedReservations.map(({ id }) => id),
              reversalJournalId: reversalJournal.id,
            })

            const event = yield* messaging.append({
              eventId: uuidv7(),
              eventType: ProcessOrderCancellationCompletedEvent.id,
              eventVersion: ProcessOrderCancellationCompletedEvent.version,
              tenantId: decoded.tenantId,
              aggregateType: ProcessOrderCancellationCompletedEvent.aggregateType,
              aggregateId: decoded.orderId,
              commandId: decoded.commandId,
              correlationId: decoded.correlationId,
              causationId: decoded.causationId,
              idempotencyKey: decoded.idempotencyKey,
              actorPrincipalId: decoded.principal.userAccountId,
              occurredAt: now().toISOString(),
              payload: eventPayload,
            })

            const jobPayload = yield* Schema.decodeUnknownEffect(ProcessPostCommitJobPayload)({
              eventId: event.eventId,
              workflowRunId: run!.id,
              commandId: decoded.commandId,
              correlationId: decoded.correlationId,
              causationId: decoded.causationId,
              idempotencyKey: decoded.idempotencyKey,
            })

            const [job] = yield* database.query(
              (db) =>
                db
                  .insert(processJobs)
                  .values({
                    tenantId: decoded.tenantId,
                    fenceScope: `process.order.cancellation:${decoded.tenantId}:${run!.id}`,
                    jobType: ProcessPostCommitJobTypes.cancellation,
                    idempotencyKey: decoded.idempotencyKey,
                    priority: ProcessLifecycleJobPriority,
                    payload: jobPayload,
                    correlationId: decoded.correlationId,
                  })
                  .returning({ id: processJobs.id }),
              "process.order-cancellation.job.enqueue",
            )

            const result: OrderCancellationResult = {
              workflowRunId: run!.id,
              order,
              releasedReservations,
              reversalJournal,
              eventId: event.eventId,
              jobId: job!.id,
            }

            yield* database.query(
              (db) =>
                db
                  .update(workflowRuns)
                  .set({
                    status: "succeeded",
                    result,
                    completedAt: now(),
                    updatedAt: now(),
                  })
                  .where(eq(workflowRuns.id, run!.id)),
              "process.order-cancellation.complete",
            )

            return result
          }),
          "process.sales.order.cancellation",
        )
        .pipe(Effect.result)

      if (Result.isFailure(outcome)) {
        if (outcome.failure instanceof WorkflowIdempotencyConflict && !retry) {
          return yield* cancelOrder(decoded, true)
        }

        if (outcome.failure instanceof DatabaseFailure) {
          return yield* Effect.fail(
            new WorkflowOutcomeUnknown({
              tenantId: decoded.tenantId,
              idempotencyKey: decoded.idempotencyKey,
            }),
          )
        }

        return yield* Effect.fail(outcome.failure)
      }

      return outcome.success
    })

  const fulfillOrder = (
    input: Schema.Codec.Encoded<typeof FulfillOrderInput>,
    retry = false,
  ): Effect.Effect<OrderFulfillmentResult, OrderLifecycleFailure> =>
    Effect.gen(function* () {
      const { decoded, require } = yield* reachingCommand(authorization)(
        FulfillOrderInput,
        InventoryCapabilities.stockFulfill,
      )(input)

      const payload = lifecyclePayload(decoded)

      const outcome = yield* database
        .withTransaction(
          Effect.gen(function* () {
            const confirmation = yield* loadConfirmation(decoded.tenantId, decoded.orderId)
            yield* require(confirmation.payload.legalEntityId)

            const existingRows = yield* database.query(
              (db) =>
                db
                  .select(workflowRunSelection)
                  .from(workflowRuns)
                  .where(
                    and(
                      eq(workflowRuns.tenantId, decoded.tenantId),
                      eq(workflowRuns.workflowType, fulfillmentWorkflowType),
                      or(
                        eq(workflowRuns.aggregateId, decoded.orderId),
                        eq(workflowRuns.idempotencyKey, decoded.idempotencyKey),
                      ),
                    ),
                  ),
              "process.order-fulfillment.lookup",
            )

            const existing = yield* resolveLifecycleExisting(
              existingRows,
              decoded,
              payload,
              Schema.decodeUnknownEffect(OrderFulfillmentResult),
              ProcessPostCommitJobTypes.fulfillment,
              {
                eventType: ProcessOrderFulfillmentCompletedEvent.id,
                eventVersion: ProcessOrderFulfillmentCompletedEvent.version,
                aggregateType: ProcessOrderFulfillmentCompletedEvent.aggregateType,
                payload: (fulfilled) => ({
                  workflowRunId: fulfilled.workflowRunId,
                  confirmationWorkflowRunId: confirmation.result.workflowRunId,
                  orderId: fulfilled.order.id,
                  reservationIds: fulfilled.fulfilledReservations.map(({ id }) => id),
                }),
              },
              (result) =>
                orderFactsMatch(confirmation.result.order, result.order) &&
                result.order.status === "confirmed" &&
                lifecycleReservationsMatch(
                  confirmation.result.reservations,
                  result.fulfilledReservations,
                  "fulfilled",
                ) &&
                result.fulfilledReservations.every(
                  (reservation) => reservation.tenantId === decoded.tenantId,
                ),
            )

            if (existing !== undefined) {
              return existing
            }

            const [run] = yield* database
              .query(
                (db) =>
                  db
                    .insert(workflowRuns)
                    .values({
                      tenantId: decoded.tenantId,
                      workflowType: fulfillmentWorkflowType,
                      idempotencyKey: decoded.idempotencyKey,
                      aggregateId: decoded.orderId,
                      payload,
                    })
                    .returning({ id: workflowRuns.id }),
                "process.order-fulfillment.start",
              )
              .pipe(
                Effect.mapError((error) =>
                  isDatabaseConstraint(error, "workflow_runs_tenant_type_key")
                    ? new WorkflowIdempotencyConflict({
                        tenantId: decoded.tenantId,
                        idempotencyKey: decoded.idempotencyKey,
                      })
                    : error,
                ),
              )

            const fulfilledReservations = yield* Effect.forEach(
              confirmation.result.reservations.toSorted((a, b) => a.id.localeCompare(b.id)),
              (reservation) =>
                inventory.fulfillReservation({
                  principal: decoded.principal,
                  tenantId: decoded.tenantId,
                  reservationId: reservation.id,
                }),
            )

            const eventPayload = yield* Schema.decodeUnknownEffect(
              OrderFulfillmentCompletedEventPayload,
            )({
              workflowRunId: run!.id,
              confirmationWorkflowRunId: confirmation.result.workflowRunId,
              orderId: decoded.orderId,
              reservationIds: fulfilledReservations.map(({ id }) => id),
            })

            const event = yield* messaging.append({
              eventId: uuidv7(),
              eventType: ProcessOrderFulfillmentCompletedEvent.id,
              eventVersion: ProcessOrderFulfillmentCompletedEvent.version,
              tenantId: decoded.tenantId,
              aggregateType: ProcessOrderFulfillmentCompletedEvent.aggregateType,
              aggregateId: decoded.orderId,
              commandId: decoded.commandId,
              correlationId: decoded.correlationId,
              causationId: decoded.causationId,
              idempotencyKey: decoded.idempotencyKey,
              actorPrincipalId: decoded.principal.userAccountId,
              occurredAt: now().toISOString(),
              payload: eventPayload,
            })

            const jobPayload = yield* Schema.decodeUnknownEffect(ProcessPostCommitJobPayload)({
              eventId: event.eventId,
              workflowRunId: run!.id,
              commandId: decoded.commandId,
              correlationId: decoded.correlationId,
              causationId: decoded.causationId,
              idempotencyKey: decoded.idempotencyKey,
            })

            const [job] = yield* database.query(
              (db) =>
                db
                  .insert(processJobs)
                  .values({
                    tenantId: decoded.tenantId,
                    fenceScope: `process.order.fulfillment:${decoded.tenantId}:${run!.id}`,
                    jobType: ProcessPostCommitJobTypes.fulfillment,
                    idempotencyKey: decoded.idempotencyKey,
                    priority: ProcessLifecycleJobPriority,
                    payload: jobPayload,
                    correlationId: decoded.correlationId,
                  })
                  .returning({ id: processJobs.id }),
              "process.order-fulfillment.job.enqueue",
            )

            const result: OrderFulfillmentResult = {
              workflowRunId: run!.id,
              order: confirmation.result.order,
              fulfilledReservations,
              eventId: event.eventId,
              jobId: job!.id,
            }

            yield* database.query(
              (db) =>
                db
                  .update(workflowRuns)
                  .set({
                    status: "succeeded",
                    result,
                    completedAt: now(),
                    updatedAt: now(),
                  })
                  .where(eq(workflowRuns.id, run!.id)),
              "process.order-fulfillment.complete",
            )

            return result
          }),
          "process.sales.order.fulfillment",
        )
        .pipe(Effect.result)

      if (Result.isFailure(outcome)) {
        if (outcome.failure instanceof WorkflowIdempotencyConflict && !retry) {
          return yield* fulfillOrder(decoded, true)
        }

        if (outcome.failure instanceof DatabaseFailure) {
          return yield* Effect.fail(
            new WorkflowOutcomeUnknown({
              tenantId: decoded.tenantId,
              idempotencyKey: decoded.idempotencyKey,
            }),
          )
        }

        return yield* Effect.fail(outcome.failure)
      }

      return outcome.success
    })

  const markManualRecovery = (input: Schema.Codec.Encoded<typeof ManualRecoveryInput>) =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(ManualRecoveryInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: ProcessCapabilities.orderConfirmationManualRecovery,
      })

      const result = yield* database.transaction(async (tx) => {
        const rows = await tx
          .select(workflowRunSelection)
          .from(workflowRuns)
          .where(
            and(
              eq(workflowRuns.tenantId, decoded.tenantId),
              eq(workflowRuns.workflowType, workflowType),
              eq(workflowRuns.idempotencyKey, decoded.idempotencyKey),
            ),
          )
          .for("update")

        const row = rows[0]

        if (row === undefined) return MarkManualRecoveryOutcome.NotFound()

        if (row.status === "succeeded") return MarkManualRecoveryOutcome.Completed()

        const [updated] = await tx
          .update(workflowRuns)
          .set({ status: "manual_recovery", recoveryReason: decoded.reason, updatedAt: now() })
          .where(eq(workflowRuns.id, row.id))
          .returning(workflowRunSelection)

        return MarkManualRecoveryOutcome.Updated({ run: toWorkflowRun(updated!) })
      }, "process.workflow.run.manual-recovery")

      if (MarkManualRecoveryOutcome.$is("NotFound")(result)) {
        return yield* Effect.fail(
          new WorkflowRunNotFound({
            tenantId: decoded.tenantId,
            idempotencyKey: decoded.idempotencyKey,
          }),
        )
      }

      if (MarkManualRecoveryOutcome.$is("Completed")(result)) {
        return yield* Effect.fail(
          new WorkflowAlreadyCompleted({
            tenantId: decoded.tenantId,
            idempotencyKey: decoded.idempotencyKey,
          }),
        )
      }

      return result.run
    })

  const decodeJob = (row: ReturnType<typeof toProcessJob>, tenantId: string, jobId: string) =>
    Schema.decodeUnknownEffect(ProcessJob)(row).pipe(
      Effect.mapError(() => new ProcessJobCorrupt({ tenantId, jobId })),
    )

  const leaseDurationMs = 5 * 60_000
  const leaseExpiry = sql`now() + make_interval(secs => ${leaseDurationMs / 1000})`

  const getJobSummary = (input: Schema.Codec.Encoded<typeof ProcessJobSummaryInput>) =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(ProcessJobSummaryInput)(input)

      const [row] = yield* database.query(
        (db) =>
          db
            .select({
              jobId: processJobs.id,
              tenantId: processJobs.tenantId,
              jobType: processJobs.jobType,
              fenceScope: processJobs.fenceScope,
              idempotencyKey: processJobs.idempotencyKey,
              status: processJobs.status,
              leaseGeneration: processJobs.leaseGeneration,
            })
            .from(processJobs)
            .where(
              and(eq(processJobs.id, decoded.jobId), eq(processJobs.tenantId, decoded.tenantId)),
            ),
        "process.job.summary",
      )

      if (row === undefined) return null

      return yield* Schema.decodeUnknownEffect(ProcessJobSummary)(row).pipe(
        Effect.mapError(() => new ProcessJobCorrupt(decoded)),
      )
    })

  const lockInvoicePreflightRecovery = (
    input: Schema.Codec.Encoded<typeof ProcessPreflightRecoveryInput>,
  ) =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(ProcessPreflightRecoveryInput)(input)
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: ProcessCapabilities.runtimeRetry,
      })
      const currentTransaction = yield* CurrentDatabaseTransaction

      if (currentTransaction === undefined)
        return yield* Effect.fail(new ProcessJobTransactionRequired(decoded))

      const [row] = yield* database.query(
        (db) =>
          db
            .select({ ...processJobSelection, lastError: processJobs.lastError })
            .from(processJobs)
            .where(
              and(eq(processJobs.id, decoded.jobId), eq(processJobs.tenantId, decoded.tenantId)),
            )
            .for("update"),
        "process.invoice_preflight.lock",
      )

      if (
        row === undefined ||
        row.jobType !== ProcessCommunicationJobTypes.invoiceSend ||
        row.status !== "manual_recovery" ||
        row.lastError !== "invoice_communication_preflight_failed" ||
        row.leaseGeneration !== decoded.leaseGeneration
      )
        return yield* Effect.fail(new ProcessJobNotRecoverable(decoded))

      return yield* decodeJob(toProcessJob(row), decoded.tenantId, decoded.jobId)
    })

  const resumeInvoicePreflight = (
    input: Schema.Codec.Encoded<typeof ProcessPreflightResumeInput>,
  ) =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(ProcessPreflightResumeInput)(input)
      const job = yield* lockInvoicePreflightRecovery(decoded)
      yield* Effect.forEach(
        [
          "communication.communication.read",
          "communication.communication.send",
          "billing.document.read",
          "party.read",
        ] as const,
        (capability) =>
          authorization.authorize({
            principal: decoded.principal,
            tenantId: decoded.tenantId,
            capability,
          }),
        { discard: true },
      )
      const evidence = yield* InvoicePreflightResumeEvidence

      if (
        !(yield* evidence.verify({ principal: decoded.principal, resumeId: decoded.resumeId, job }))
      )
        return yield* Effect.fail(new ProcessJobNotRecoverable(decoded))
      yield* database.query(
        (db) =>
          db.insert(invoicePreflightJobResumes).values({
            tenantId: decoded.tenantId,
            jobId: decoded.jobId,
            leaseGeneration: decoded.leaseGeneration,
          }),
        "process.invoice_preflight.record_resume",
      )

      const [row] = yield* database.query(
        (db) =>
          db
            .update(processJobs)
            .set({
              status: "pending",
              scheduledAt: databaseNow,
              lastError: null,
              updatedAt: databaseNow,
            })
            .where(
              and(
                eq(processJobs.tenantId, decoded.tenantId),
                eq(processJobs.id, decoded.jobId),
                eq(processJobs.status, "manual_recovery"),
                eq(processJobs.leaseGeneration, decoded.leaseGeneration),
              ),
            )
            .returning(processJobSelection),
        "process.invoice_preflight.resume",
      )

      if (row === undefined) return yield* Effect.fail(new ProcessJobNotRecoverable(decoded))

      return yield* decodeJob(toProcessJob(row), decoded.tenantId, decoded.jobId)
    })

  const claimJob = (input: Schema.Codec.Encoded<typeof ProcessJobClaimInput>) =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(ProcessJobClaimInput)(input)

      const claimed = yield* database.transaction(async (tx) => {
        const rows = await tx
          .select(processJobSelection)
          .from(processJobs)
          .where(
            and(
              eq(processJobs.tenantId, decoded.tenantId),
              lte(processJobs.scheduledAt, databaseNow),
              or(
                eq(processJobs.status, "pending"),
                and(eq(processJobs.status, "leased"), lte(processJobs.leaseUntil, databaseNow)),
              ),
              decoded.jobType === null || decoded.jobType === undefined
                ? undefined
                : eq(processJobs.jobType, decoded.jobType),
            ),
          )
          .orderBy(desc(processJobs.priority), asc(processJobs.scheduledAt), asc(processJobs.id))
          .limit(1)
          .for("update", { skipLocked: true })

        const row = rows[0]

        if (row === undefined) return null
        await tx
          .insert(jobFenceScopes)
          .values({
            tenantId: row.tenantId,
            fenceScope: row.fenceScope,
          })
          .onConflictDoNothing()

        const [generation] = await tx
          .update(jobFenceScopes)
          .set({
            generation: sql`${jobFenceScopes.generation} + 1`,
            updatedAt: databaseNow,
          })
          .where(
            and(
              eq(jobFenceScopes.tenantId, row.tenantId),
              eq(jobFenceScopes.fenceScope, row.fenceScope),
            ),
          )
          .returning({ generation: jobFenceScopes.generation })

        if (generation === undefined) return null
        // UUIDv4 is intentional: this is an opaque lease capability, not a fencing generation.
        const leaseToken = crypto.randomUUID()

        const [updated] = await tx
          .update(processJobs)
          .set({
            status: "leased",
            leaseUntil: leaseExpiry,
            leaseOwner: decoded.workerId,
            leaseToken,
            leaseGeneration: generation.generation,
            attempts: row.attempts + 1,
            updatedAt: databaseNow,
          })
          .where(eq(processJobs.id, row.id))
          .returning(processJobSelection)

        return updated ?? null
      }, "process.job.claim")

      return claimed === null
        ? null
        : yield* decodeJob(toProcessJob(claimed), decoded.tenantId, claimed.id)
    })

  const renewJob = (input: Schema.Codec.Encoded<typeof ProcessJobRenewInput>) =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(ProcessJobRenewInput)(input)

      const result = yield* database.transaction(async (tx) => {
        const [current] = await tx
          .select({
            id: processJobs.id,
            status: processJobs.status,
            leaseUntil: processJobs.leaseUntil,
            leaseExpired,
            leaseOwner: processJobs.leaseOwner,
            leaseToken: processJobs.leaseToken,
            leaseGeneration: processJobs.leaseGeneration,
          })
          .from(processJobs)
          .where(and(eq(processJobs.id, decoded.jobId), eq(processJobs.tenantId, decoded.tenantId)))
          .for("update")

        if (current === undefined) return RenewJobOutcome.NotFound()

        if (
          current.status !== "leased" ||
          current.leaseUntil === null ||
          current.leaseExpired ||
          current.leaseOwner !== decoded.workerId ||
          current.leaseToken !== decoded.leaseToken ||
          current.leaseGeneration !== decoded.leaseGeneration
        )
          return RenewJobOutcome.LeaseLost()

        const [updated] = await tx
          .update(processJobs)
          .set({
            leaseUntil: leaseExpiry,
            updatedAt: databaseNow,
          })
          .where(
            and(
              eq(processJobs.id, decoded.jobId),
              eq(processJobs.tenantId, decoded.tenantId),
              eq(processJobs.status, "leased"),
              gt(processJobs.leaseUntil, databaseNow),
              eq(processJobs.leaseOwner, decoded.workerId),
              eq(processJobs.leaseToken, decoded.leaseToken),
              eq(processJobs.leaseGeneration, decoded.leaseGeneration),
            ),
          )
          .returning(processJobSelection)

        return updated === undefined
          ? RenewJobOutcome.LeaseLost()
          : RenewJobOutcome.Updated({ row: updated })
      }, "process.job.renew")

      if (RenewJobOutcome.$is("NotFound")(result)) {
        return yield* Effect.fail(
          new ProcessJobNotFound({ tenantId: decoded.tenantId, jobId: decoded.jobId }),
        )
      }

      if (RenewJobOutcome.$is("LeaseLost")(result)) {
        return yield* Effect.fail(
          new ProcessJobLeaseLost({ tenantId: decoded.tenantId, jobId: decoded.jobId }),
        )
      }

      return yield* decodeJob(toProcessJob(result.row), decoded.tenantId, decoded.jobId)
    })

  const lockFencedJob = (input: Schema.Codec.Encoded<typeof ProcessJobRenewInput>) =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(ProcessJobRenewInput)(input)
      const currentTransaction = yield* CurrentDatabaseTransaction

      if (currentTransaction === undefined) {
        return yield* Effect.fail(
          new ProcessJobTransactionRequired({ tenantId: decoded.tenantId, jobId: decoded.jobId }),
        )
      }

      const result = yield* database.transaction(async (tx) => {
        const [current] = await tx
          .select({ ...processJobSelection, leaseExpired })
          .from(processJobs)
          .where(and(eq(processJobs.id, decoded.jobId), eq(processJobs.tenantId, decoded.tenantId)))
          .for("update")

        if (current === undefined) return FencedJobOutcome.NotFound()

        if (!leaseHeldBy(current, decoded) || current.leaseExpired)
          return FencedJobOutcome.LeaseLost()

        const [scope] = await tx
          .select({ generation: jobFenceScopes.generation })
          .from(jobFenceScopes)
          .where(
            and(
              eq(jobFenceScopes.tenantId, decoded.tenantId),
              eq(jobFenceScopes.fenceScope, current.fenceScope),
            ),
          )
          .for("update")

        if (scope === undefined || scope.generation !== decoded.leaseGeneration) {
          return FencedJobOutcome.LeaseLost()
        }

        return FencedJobOutcome.Locked({ row: current })
      }, "process.job.lock_fenced")

      if (FencedJobOutcome.$is("NotFound")(result)) {
        return yield* Effect.fail(
          new ProcessJobNotFound({ tenantId: decoded.tenantId, jobId: decoded.jobId }),
        )
      }

      if (FencedJobOutcome.$is("LeaseLost")(result)) {
        return yield* Effect.fail(
          new ProcessJobLeaseLost({ tenantId: decoded.tenantId, jobId: decoded.jobId }),
        )
      }

      return yield* decodeJob(toProcessJob(result.row), decoded.tenantId, decoded.jobId)
    })

  const complete = (input: Schema.Codec.Encoded<typeof ProcessJobCompleteInput>, fenced: boolean) =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(ProcessJobCompleteInput)(input)

      const result = yield* database.transaction(async (tx) => {
        const [current] = await tx
          .select({
            id: processJobs.id,
            status: processJobs.status,
            leaseUntil: processJobs.leaseUntil,
            leaseExpired,
            leaseOwner: processJobs.leaseOwner,
            leaseToken: processJobs.leaseToken,
            leaseGeneration: processJobs.leaseGeneration,
            fenceScope: processJobs.fenceScope,
          })
          .from(processJobs)
          .where(and(eq(processJobs.id, decoded.jobId), eq(processJobs.tenantId, decoded.tenantId)))
          .for("update")

        if (current === undefined) return CompleteJobOutcome.NotFound()

        if (!leaseHeldBy(current, decoded)) return CompleteJobOutcome.LeaseLost()

        if (fenced) {
          const [scope] = await tx
            .select({ generation: jobFenceScopes.generation })
            .from(jobFenceScopes)
            .where(
              and(
                eq(jobFenceScopes.tenantId, decoded.tenantId),
                eq(jobFenceScopes.fenceScope, current.fenceScope),
              ),
            )
            .for("update")

          if (scope === undefined || scope.generation !== decoded.leaseGeneration) {
            return CompleteJobOutcome.LeaseLost()
          }
        }

        if (current.leaseExpired) return CompleteJobOutcome.LeaseLost()

        const [completed] = await tx
          .update(processJobs)
          .set({
            status: "completed",
            leaseUntil: null,
            leaseOwner: null,
            leaseToken: null,
            completedAt: databaseNow,
            updatedAt: databaseNow,
          })
          .where(
            and(
              eq(processJobs.id, decoded.jobId),
              eq(processJobs.tenantId, decoded.tenantId),
              eq(processJobs.status, "leased"),
              gt(processJobs.leaseUntil, databaseNow),
              eq(processJobs.leaseOwner, decoded.workerId),
              eq(processJobs.leaseToken, decoded.leaseToken),
              eq(processJobs.leaseGeneration, decoded.leaseGeneration),
            ),
          )
          .returning(processJobSelection)

        return completed === undefined
          ? CompleteJobOutcome.LeaseLost()
          : CompleteJobOutcome.Completed({ row: completed })
      }, "process.job.complete")

      if (CompleteJobOutcome.$is("NotFound")(result)) {
        return yield* Effect.fail(
          new ProcessJobNotFound({ tenantId: decoded.tenantId, jobId: decoded.jobId }),
        )
      }

      if (CompleteJobOutcome.$is("LeaseLost")(result)) {
        return yield* Effect.fail(
          new ProcessJobLeaseLost({ tenantId: decoded.tenantId, jobId: decoded.jobId }),
        )
      }

      return yield* decodeJob(toProcessJob(result.row), decoded.tenantId, decoded.jobId)
    })

  const failJob = (input: Schema.Codec.Encoded<typeof ProcessJobFailInput>) =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(ProcessJobFailInput)(input)

      const result = yield* database.transaction(async (tx) => {
        const [current] = await tx
          .select({
            id: processJobs.id,
            status: processJobs.status,
            leaseUntil: processJobs.leaseUntil,
            leaseExpired,
            leaseOwner: processJobs.leaseOwner,
            leaseToken: processJobs.leaseToken,
            leaseGeneration: processJobs.leaseGeneration,
            attempts: processJobs.attempts,
          })
          .from(processJobs)
          .where(and(eq(processJobs.id, decoded.jobId), eq(processJobs.tenantId, decoded.tenantId)))
          .for("update")

        if (current === undefined) return FailJobOutcome.NotFound()

        if (
          current.status !== "leased" ||
          current.leaseUntil === null ||
          current.leaseExpired ||
          current.leaseOwner !== decoded.workerId ||
          current.leaseToken !== decoded.leaseToken ||
          current.leaseGeneration !== decoded.leaseGeneration
        )
          return FailJobOutcome.LeaseLost()
        const exhausted = current.attempts >= ProcessJobMaxAttempts
        const retry = !exhausted && decoded.retryAfterMs !== null

        const [failed] = await tx
          .update(processJobs)
          .set({
            status: exhausted ? "manual_recovery" : retry ? "pending" : "failed",
            leaseUntil: null,
            leaseOwner: null,
            leaseToken: null,
            scheduledAt: retry
              ? sql`now() + (${decoded.retryAfterMs!}::integer * interval '1 millisecond')`
              : undefined,
            lastError: decoded.error,
            completedAt: null,
            updatedAt: databaseNow,
          })
          .where(
            and(
              eq(processJobs.id, decoded.jobId),
              eq(processJobs.tenantId, decoded.tenantId),
              eq(processJobs.status, "leased"),
              gt(processJobs.leaseUntil, databaseNow),
              eq(processJobs.leaseOwner, decoded.workerId),
              eq(processJobs.leaseToken, decoded.leaseToken),
              eq(processJobs.leaseGeneration, decoded.leaseGeneration),
            ),
          )
          .returning(processJobSelection)

        return failed === undefined
          ? FailJobOutcome.LeaseLost()
          : FailJobOutcome.Failed({ row: failed })
      }, "process.job.fail")

      if (FailJobOutcome.$is("NotFound")(result)) {
        return yield* Effect.fail(
          new ProcessJobNotFound({ tenantId: decoded.tenantId, jobId: decoded.jobId }),
        )
      }

      if (FailJobOutcome.$is("LeaseLost")(result)) {
        return yield* Effect.fail(
          new ProcessJobLeaseLost({ tenantId: decoded.tenantId, jobId: decoded.jobId }),
        )
      }

      return yield* decodeJob(toProcessJob(result.row), decoded.tenantId, decoded.jobId)
    })

  const service: ProcessService = {
    confirmOrder: execute,
    cancelOrder,
    fulfillOrder,
    recoverOrder: (input: Schema.Codec.Encoded<typeof RecoverOrderConfirmationInput>) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(RecoverOrderConfirmationInput)(input)
        yield* authorization.authorize({
          principal: decoded.principal,
          tenantId: decoded.tenantId,
          capability: ProcessCapabilities.orderConfirmationRecover,
        })

        return yield* execute(decoded)
      }),
    markManualRecovery,
    claimJob,
    getJobSummary,
    lockInvoicePreflightRecovery,
    resumeInvoicePreflight,
    renewJob,
    lockFencedJob,
    completeJob: (input) => complete(input, false),
    completeFencedJob: (input) => complete(input, true),
    failJob,
  }

  return withProcessOperationNames(service)
})
