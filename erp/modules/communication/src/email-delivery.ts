import { sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"

import {
  communicationCorrelationHeader,
  Database,
  type DatabaseFailure,
  type DeliveryAttempt,
  DurableJobEnqueuer,
  type EmailSubmission,
  Uuid,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  type ProcessCommunicationJobTypes,
  type ProcessJobRenewInput,
  ProcessService,
} from "../../process/mod.ts"
import { CommunicationAttemptLog } from "./attempt-log.ts"
import { CommunicationCapabilities } from "./capabilities.ts"
import {
  EmailAttemptInput,
  EmailFinishInput,
  type EmailOutcome,
} from "./email-delivery-contract.ts"
import { CommunicationStateFailure } from "./errors.ts"
import type { ReminderLeftOut } from "./reminder-contract.ts"

/** A message older than this is never sent: what it says may no longer hold. */
export const deliveryWindowMs = 24 * 60 * 60 * 1_000

/** The wait before attempts two to five. There is no sixth: the message then waits for a person. */
const backoffMinutes = [5, 30, 120, 480] as const

const SendPayload = Schema.Struct({ communicationId: Uuid, attempt: Schema.Int })

type Outcome = Schema.Schema.Type<typeof EmailOutcome>

type DeliveryReason =
  | "permanent"
  | "attempts-exhausted"
  | "deadline-passed"
  | "provider-unknown"
  | "lease-expired"
  | "order-not-confirmed"
  | ReminderLeftOut

export type Settled = { readonly status: string; readonly reason: DeliveryReason | null }

/** A frozen message with one recipient, and where its delivery stands. */
export interface QueuedEmail {
  readonly id: string
  readonly tenantId: string
  /** Null only when the message is skipped. */
  readonly recipientAddress: string | null
  readonly artifactId: string
  readonly subject: string
  readonly html: string
  readonly text: string
  readonly status: string
  readonly attemptCount: number
  readonly attemptId: string | null
  readonly startedAt: Date | null
  /** When its delivery window opened. */
  readonly due: Date
}

type EmailChange =
  | Settled
  | {
      readonly status: "sending"
      readonly attemptId: string
      readonly attemptCount: number
      readonly startedAt: Date
    }

/** Where one kind of message is stored. Each kind keeps its own table, and the table its bounds. */
interface EmailMessageStore<E> {
  readonly jobType: (typeof ProcessCommunicationJobTypes)[keyof typeof ProcessCommunicationJobTypes]
  readonly fencePrefix: string
  readonly lock: (
    tenantId: string,
    id: string,
  ) => Effect.Effect<QueuedEmail | undefined, DatabaseFailure>
  /**
   * Asked before every attempt: the message as it is sent now, or how it ends because it must not be
   * sent any more.
   */
  readonly recheck: (
    row: QueuedEmail,
    principal: Principal,
  ) => Effect.Effect<{ readonly email: QueuedEmail } | { readonly ends: Settled }, E>
  readonly change: (
    tenantId: string,
    id: string,
    next: EmailChange,
  ) => Effect.Effect<void, DatabaseFailure>
}

const attemptStatus = {
  accepted: "accepted",
  temporary: "failed",
  rate_limited: "failed",
  permanent: "failed",
  unknown: "unknown",
} as const satisfies Record<Outcome["kind"], DeliveryAttempt["status"]>

const failureCode = {
  accepted: null,
  temporary: "temporary",
  rate_limited: "rate-limited",
  permanent: "permanent",
  unknown: "provider-unknown",
} as const satisfies Record<Outcome["kind"], string | null>

/** An outcome after which nothing is sent again without a person. */
const settledBy = {
  accepted: { status: "accepted", reason: null },
  permanent: { status: "failed", reason: "permanent" },
  unknown: { status: "reconciling", reason: "provider-unknown" },
} as const satisfies Record<string, Settled>

const submissionOf = (
  row: QueuedEmail,
  address: string,
  attemptId: string,
  sender: EmailSubmission["message"]["sender"],
): EmailSubmission => ({
  attemptId,
  message: {
    artifactId: row.artifactId,
    communicationId: row.id,
    sender,
    to: [{ address }],
    cc: [],
    bcc: [],
    subject: row.subject,
    html: row.html,
    text: row.text,
    attachments: [],
    headers: [{ name: communicationCorrelationHeader, value: row.id }],
  },
  attachments: [],
})

/**
 * Delivers stored messages of one kind. The database holds the message, its attempts, and the
 * bounds; the caller sends between `start` and `finish`, outside any transaction.
 */
export const makeEmailDelivery = Effect.fnUntraced(function* <E>(store: EmailMessageStore<E>) {
  const database = yield* Database
  const authorized = scopedCommand(yield* AuthorizationService)
  const jobs = yield* DurableJobEnqueuer
  const process = yield* ProcessService
  const attempts = yield* CommunicationAttemptLog

  const databaseNow = database
    .query((db) => db.execute(sql`select now()::text as now`), "communication.email.clock")
    .pipe(Effect.map((rows) => new Date(String(rows[0]?.["now"]))))

  const enqueue = (tenantId: string, communicationId: string, attempt = 1, at?: Date) =>
    jobs.enqueue({
      tenantId,
      jobType: store.jobType,
      idempotencyKey: `${communicationId}:${attempt}`,
      priority: 0,
      payload: { communicationId, attempt },
      correlationId: communicationId,
      fenceScope: `${store.fencePrefix}:${communicationId}`,
      scheduledAt: at?.toISOString() ?? null,
    })

  /** Locks the lease and then the message, so a worker that lost its lease changes nothing. */
  const lockMessage = (lease: Schema.Schema.Type<typeof ProcessJobRenewInput>) =>
    Effect.gen(function* () {
      const job = yield* process.lockFencedJob(lease)
      const payload = yield* Schema.decodeUnknownEffect(SendPayload)(job.payload)
      const row = yield* store.lock(lease.tenantId, payload.communicationId)

      if (
        row === undefined ||
        job.jobType !== store.jobType ||
        job.fenceScope !== `${store.fencePrefix}:${row.id}`
      ) {
        return yield* Effect.fail(
          new CommunicationStateFailure({ reason: "send job identity mismatch" }),
        )
      }

      return { row, attempt: payload.attempt }
    })

  const settle = (row: QueuedEmail, { status, reason }: Settled) =>
    store.change(row.tenantId, row.id, { status, reason })

  const appendAttempt = (
    row: QueuedEmail,
    outcome: Outcome,
    code: string | null,
    completedAt: Date | null,
  ) =>
    row.attemptId === null || row.startedAt === null
      ? Effect.fail(new CommunicationStateFailure({ reason: "message has no attempt" }))
      : attempts.append({
          attemptId: row.attemptId,
          communicationId: row.id,
          tenantId: row.tenantId,
          attemptNumber: row.attemptCount,
          providerId: outcome.providerId,
          status: attemptStatus[outcome.kind],
          providerMessageId: outcome.providerMessageId,
          providerEvidenceId: null,
          failureCode: code,
          startedAt: row.startedAt.toISOString(),
          completedAt: completedAt?.toISOString() ?? null,
        })

  /** The worker of this attempt is gone. It may have sent, so the message is never sent again here. */
  const abandon = (row: QueuedEmail) =>
    Effect.gen(function* () {
      const unknown = {
        providerId: "unreported",
        kind: "unknown",
        providerMessageId: null,
      } as const

      yield* appendAttempt(row, unknown, "lease-expired", null)
      yield* settle(row, { status: "reconciling", reason: "lease-expired" })
    })

  const recheck = (row: QueuedEmail, principal: Principal, now: Date) =>
    now.getTime() >= row.due.getTime() + deliveryWindowMs
      ? Effect.succeed({ ends: { status: "failed", reason: "deadline-passed" } } as const)
      : store.recheck(row, principal)

  /** Commits the attempt before the provider is called, or ends a job that has nothing to send. */
  const start = Effect.fn("EmailDelivery.start")(function* (
    input: Schema.Codec.Encoded<typeof EmailAttemptInput>,
  ) {
    const decoded = yield* authorized(
      EmailAttemptInput,
      CommunicationCapabilities.communicationSend,
    )(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { row, attempt } = yield* lockMessage(decoded)
        const now = yield* databaseNow

        const checked =
          row.status === "queued" ? yield* recheck(row, decoded.principal, now) : { email: row }

        if (row.status === "sending" && row.attemptCount === attempt) yield* abandon(row)
        else if ("ends" in checked) yield* settle(row, checked.ends)

        if (
          row.status !== "queued" ||
          "ends" in checked ||
          row.attemptCount + 1 !== attempt ||
          row.recipientAddress === null
        ) {
          yield* process.completeFencedJob(decoded)

          return null
        }

        const attemptId = uuidv7()

        yield* store.change(row.tenantId, row.id, {
          status: "sending",
          attemptId,
          attemptCount: attempt,
          startedAt: now,
        })

        return submissionOf(checked.email, row.recipientAddress, attemptId, decoded.sender)
      }),
      "communication.email.start_transaction",
    )
  })

  /** Queues the next attempt, or says why there is none. */
  const retry = (row: QueuedEmail, now: Date) =>
    Effect.gen(function* () {
      const minutes = backoffMinutes[row.attemptCount - 1]

      if (minutes === undefined) {
        return { status: "failed", reason: "attempts-exhausted" } as const
      }

      // Jitter keeps one provider outage from bringing every message back at the same instant.
      const jitter = 1 + (yield* Random.next) * 0.2
      const at = new Date(now.getTime() + minutes * 60_000 * jitter)

      if (at.getTime() >= row.due.getTime() + deliveryWindowMs) {
        return { status: "failed", reason: "deadline-passed" } as const
      }

      yield* enqueue(row.tenantId, row.id, row.attemptCount + 1, at)

      return { status: "queued", reason: null } as const
    })

  const finish = Effect.fn("EmailDelivery.finish")(function* (
    input: Schema.Codec.Encoded<typeof EmailFinishInput>,
  ) {
    const decoded = yield* authorized(
      EmailFinishInput,
      CommunicationCapabilities.communicationSend,
    )(input)

    const { outcome } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { row } = yield* lockMessage(decoded)

        if (row.status !== "sending" || row.attemptId !== decoded.attemptId) {
          return yield* Effect.fail(
            new CommunicationStateFailure({ reason: "outcome does not match the active attempt" }),
          )
        }

        const now = yield* databaseNow
        yield* appendAttempt(row, outcome, failureCode[outcome.kind], now)

        const next =
          outcome.kind === "temporary" || outcome.kind === "rate_limited"
            ? yield* retry(row, now)
            : settledBy[outcome.kind]

        yield* settle(row, next)
        yield* process.completeFencedJob(decoded)

        return next
      }),
      "communication.email.finish_transaction",
    )
  })

  return { enqueue, start, finish }
})
