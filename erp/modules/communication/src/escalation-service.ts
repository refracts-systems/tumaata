import { and, asc, count, eq, gt, inArray, isNull, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"

import { escalationMessages, escalationResolutions } from "../../../../db/schema/communication.ts"
import {
  communicationCorrelationHeader,
  Database,
  DatabaseFailure,
  type DeliveryAttempt,
  DurableJobEnqueuer,
  type EmailSubmission,
  isSmtpAsciiMailbox,
  Uuid,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { UserAccountService } from "../../../../framework/modules/identity/mod.ts"
import {
  type EventConsumer,
  type EventEnvelope,
} from "../../../../framework/modules/messaging/mod.ts"
import {
  ProcessCommunicationJobTypes,
  type ProcessJobRenewInput,
  ProcessService,
} from "../../process/mod.ts"
import {
  escalationCapability,
  SituationEscalatedEvent,
  SituationEventPayload,
  SituationsCapabilities,
  SituationType,
} from "../../situations/mod.ts"
import { CommunicationAttemptLog } from "./attempt-log.ts"
import { CommunicationCapabilities } from "./capabilities.ts"
import {
  CommunicationNotFound,
  CommunicationStateFailure,
  EscalationAlreadyResolved,
  EscalationNotWaiting,
} from "./errors.ts"
import {
  EscalationAttemptInput,
  EscalationEmail,
  EscalationFinishInput,
  type EscalationOutcome,
  type EscalationReason,
  EscalationResolution,
  ResolveEscalationEmailInput,
  ListEscalationEmailsInput,
} from "./escalation-contract.ts"
import { escalationEmail } from "./escalation-email.ts"

const deliveryWindowMs = 24 * 60 * 60 * 1_000

/** The wait before attempts two to five. There is no sixth: the message then waits for an operator. */
const backoffMinutes = [5, 30, 120, 480] as const

const SendPayload = Schema.Struct({ communicationId: Uuid, attempt: Schema.Int })
const EscalatedPayload = Schema.Struct({ ...SituationEventPayload.fields, type: SituationType })

type Row = typeof escalationMessages.$inferSelect

type ResolutionRow = typeof escalationResolutions.$inferSelect

type Outcome = Schema.Schema.Type<typeof EscalationOutcome>

type Settled = { readonly status: string; readonly reason: EscalationReason | null }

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

/** An outcome after which nothing is sent again without an operator. */
const settledBy = {
  accepted: { status: "accepted", reason: null },
  permanent: { status: "failed", reason: "permanent" },
  unknown: { status: "reconciling", reason: "provider-unknown" },
} as const satisfies Record<string, Settled>

/** The statuses nothing moves a message out of, and that leave its delivery to an operator. */
const waitingStatuses = ["failed", "reconciling"] as const

const resolutionOfMessage = and(
  eq(escalationResolutions.tenantId, escalationMessages.tenantId),
  eq(escalationResolutions.messageId, escalationMessages.id),
)

const isWaiting = and(
  inArray(escalationMessages.status, waitingStatuses),
  isNull(escalationResolutions.id),
)

const resolutionOf = (row: ResolutionRow) => ({
  resolution: row.resolution,
  resolvedBy: row.resolvedBy,
  resolvedAt: row.createdAt.toISOString(),
})

const undecodable = (cause: Schema.SchemaError) =>
  new DatabaseFailure({ operation: "communication.escalation.decode", cause })

const decodeResolution = (row: ResolutionRow) =>
  Schema.decodeUnknownEffect(EscalationResolution)(resolutionOf(row)).pipe(
    Effect.mapError(undecodable),
  )

const submissionOf = (
  row: Row,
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
 * Sends situation escalations by e-mail (ADR-0141). The database holds the message, its attempts,
 * and the bounds; the caller sends between `start` and `finish`, outside any transaction.
 */
export const makeEscalationEmailService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)
  const jobs = yield* DurableJobEnqueuer
  const process = yield* ProcessService
  const accounts = yield* UserAccountService
  const attempts = yield* CommunicationAttemptLog

  const databaseNow = database
    .query((db) => db.execute(sql`select now()::text as now`), "communication.escalation.clock")
    .pipe(Effect.map((rows) => new Date(String(rows[0]?.["now"]))))

  /** Where each recipient is reached, or why they are not. Identity owns the address. */
  const addressesOf = (recipientIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      // An identity id is a UUID; a holder with any other id has no account to read.
      const known = yield* accounts.getByIds(recipientIds.filter(Schema.is(Uuid)))
      const byId = new Map(known.map((account) => [account.id, account]))

      return recipientIds.map((recipientId) => {
        const account = byId.get(recipientId)

        const skip = (reason: EscalationReason) =>
          ({ recipientId, recipientAddress: null, status: "skipped", reason }) as const

        if (account === undefined) return skip("no-account")

        if (account.status !== "active") return skip("account-disabled")

        if (!isSmtpAsciiMailbox(account.email)) return skip("address-invalid")

        return {
          recipientId,
          recipientAddress: account.email,
          status: "queued",
          reason: null,
        } as const
      })
    })

  const enqueueAttempt = (tenantId: string, communicationId: string, attempt: number, at?: Date) =>
    jobs.enqueue({
      tenantId,
      jobType: ProcessCommunicationJobTypes.escalationSend,
      idempotencyKey: `${communicationId}:${attempt}`,
      priority: 0,
      payload: { communicationId, attempt },
      correlationId: communicationId,
      fenceScope: `communication.escalation:${communicationId}`,
      scheduledAt: at?.toISOString() ?? null,
    })

  const queueMessages = (event: EventEnvelope) =>
    Effect.gen(function* () {
      const facts = yield* Schema.decodeUnknownEffect(EscalatedPayload)(event.payload)

      const holders = yield* authorization.listCapabilityHolders({
        tenantId: event.tenantId,
        legalEntityId: facts.legalEntityId ?? null,
        capability: escalationCapability(facts.escalationLevel),
      })

      if (holders.length === 0) return 0

      const recipients = yield* addressesOf([...new Set(holders)])
      const content = escalationEmail(facts)

      const queued = yield* database.query(
        (db) =>
          db
            .insert(escalationMessages)
            .values(
              recipients.map((recipient) => ({
                ...recipient,
                ...content,
                tenantId: event.tenantId,
                eventId: event.eventId,
                situationId: facts.situationId,
                escalationLevel: facts.escalationLevel,
                artifactId: uuidv7(),
                escalatedAt: new Date(event.occurredAt),
              })),
            )
            .onConflictDoNothing()
            .returning({ id: escalationMessages.id, status: escalationMessages.status }),
        "communication.escalation.queue",
      )

      yield* Effect.forEach(
        queued.filter((message) => message.status === "queued"),
        (message) => enqueueAttempt(event.tenantId, message.id, 1),
        { discard: true },
      )

      return queued.length
    })

  /**
   * Queues the messages of one escalation event. The event delivery calls it, so it takes no
   * principal; a message leaves only through `start`, which needs the send capability.
   */
  const queue = Effect.fn("EscalationEmailService.queue")(queueMessages)

  /** Locks the lease and then the message, so a worker that lost its lease changes nothing. */
  const lockMessage = (lease: Schema.Schema.Type<typeof ProcessJobRenewInput>) =>
    Effect.gen(function* () {
      const job = yield* process.lockFencedJob(lease)
      const payload = yield* Schema.decodeUnknownEffect(SendPayload)(job.payload)

      const [row] = yield* database.query(
        (db) =>
          db
            .select()
            .from(escalationMessages)
            .where(
              and(
                eq(escalationMessages.tenantId, lease.tenantId),
                eq(escalationMessages.id, payload.communicationId),
              ),
            )
            .for("update"),
        "communication.escalation.lock",
      )

      if (
        row === undefined ||
        job.jobType !== ProcessCommunicationJobTypes.escalationSend ||
        job.fenceScope !== `communication.escalation:${row.id}`
      ) {
        return yield* Effect.fail(
          new CommunicationStateFailure({ reason: "escalation job identity mismatch" }),
        )
      }

      return { row, attempt: payload.attempt }
    })

  const setStatus = (row: Row, next: Settled) =>
    database.query(
      (db) =>
        db
          .update(escalationMessages)
          .set({ status: next.status, reason: next.reason })
          .where(
            and(eq(escalationMessages.tenantId, row.tenantId), eq(escalationMessages.id, row.id)),
          ),
      "communication.escalation.settle",
    )

  const appendAttempt = (
    row: Row,
    outcome: Outcome,
    code: string | null,
    completedAt: Date | null,
  ) =>
    row.attemptId === null || row.startedAt === null
      ? Effect.fail(new CommunicationStateFailure({ reason: "escalation has no attempt" }))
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
  const abandon = (row: Row) =>
    Effect.gen(function* () {
      const unknown = {
        providerId: "unreported",
        kind: "unknown",
        providerMessageId: null,
      } as const

      yield* appendAttempt(row, unknown, "lease-expired", null)
      yield* setStatus(row, { status: "reconciling", reason: "lease-expired" })
    })

  /** Commits the attempt before the provider is called, or ends a job that has nothing to send. */
  const start = Effect.fn("EscalationEmailService.start")(function* (
    input: Schema.Codec.Encoded<typeof EscalationAttemptInput>,
  ) {
    const decoded = yield* authorized(
      EscalationAttemptInput,
      CommunicationCapabilities.communicationSend,
    )(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { row, attempt } = yield* lockMessage(decoded)
        const now = yield* databaseNow
        const overdue = now.getTime() >= row.escalatedAt.getTime() + deliveryWindowMs

        if (row.status === "sending" && row.attemptCount === attempt) yield* abandon(row)
        else if (row.status === "queued" && overdue)
          yield* setStatus(row, { status: "failed", reason: "deadline-passed" })

        if (
          row.status !== "queued" ||
          overdue ||
          row.attemptCount + 1 !== attempt ||
          row.recipientAddress === null
        ) {
          yield* process.completeFencedJob(decoded)

          return null
        }

        const attemptId = uuidv7()

        yield* database.query(
          (db) =>
            db
              .update(escalationMessages)
              .set({ status: "sending", attemptId, attemptCount: attempt, startedAt: now })
              .where(
                and(
                  eq(escalationMessages.tenantId, row.tenantId),
                  eq(escalationMessages.id, row.id),
                ),
              ),
          "communication.escalation.start",
        )

        return submissionOf(row, row.recipientAddress, attemptId, decoded.sender)
      }),
      "communication.escalation.start_transaction",
    )
  })

  /** Queues the next attempt, or says why there is none. */
  const retry = (row: Row, now: Date) =>
    Effect.gen(function* () {
      const minutes = backoffMinutes[row.attemptCount - 1]

      if (minutes === undefined) {
        return { status: "failed", reason: "attempts-exhausted" } as const
      }

      // Jitter keeps one provider outage from bringing every message back at the same instant.
      const jitter = 1 + (yield* Random.next) * 0.2
      const at = new Date(now.getTime() + minutes * 60_000 * jitter)

      if (at.getTime() >= row.escalatedAt.getTime() + deliveryWindowMs) {
        return { status: "failed", reason: "deadline-passed" } as const
      }

      yield* enqueueAttempt(row.tenantId, row.id, row.attemptCount + 1, at)

      return { status: "queued", reason: null } as const
    })

  const finish = Effect.fn("EscalationEmailService.finish")(function* (
    input: Schema.Codec.Encoded<typeof EscalationFinishInput>,
  ) {
    const decoded = yield* authorized(
      EscalationFinishInput,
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

        yield* setStatus(row, next)
        yield* process.completeFencedJob(decoded)

        return next
      }),
      "communication.escalation.finish_transaction",
    )
  })

  /** A message names a situation and who answers for it, which Situations decides who may read. */
  const mayReadSituations = (
    scope: Pick<typeof ListEscalationEmailsInput.Type, "principal" | "tenantId">,
  ) =>
    authorization.authorize({
      principal: scope.principal,
      tenantId: scope.tenantId,
      capability: SituationsCapabilities.situationRead,
    })

  /** What became of escalation e-mails, skipped and unresolved ones included, oldest first. */
  const list = Effect.fn("EscalationEmailService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListEscalationEmailsInput>,
  ) {
    const decoded = yield* authorized(
      ListEscalationEmailsInput,
      CommunicationCapabilities.communicationRead,
    )(input)

    yield* mayReadSituations(decoded)

    const { situationId, status, waiting, cursor, limit = 50 } = decoded

    const rows = yield* database.query(
      (db) =>
        db
          .select({ message: escalationMessages, resolution: escalationResolutions })
          .from(escalationMessages)
          .leftJoin(escalationResolutions, resolutionOfMessage)
          .where(
            and(
              eq(escalationMessages.tenantId, decoded.tenantId),
              situationId === undefined
                ? undefined
                : eq(escalationMessages.situationId, situationId),
              status === undefined ? undefined : eq(escalationMessages.status, status),
              waiting === true ? isWaiting : undefined,
              cursor === undefined ? undefined : gt(escalationMessages.id, cursor),
            ),
          )
          .orderBy(asc(escalationMessages.id))
          .limit(limit + 1),
      "communication.escalation.list",
    )

    const page = rows.slice(0, limit)

    const emails = yield* Effect.forEach(page, ({ message, resolution }) =>
      Effect.gen(function* () {
        const log = yield* attempts.list(message.tenantId, message.id)

        return yield* Schema.decodeUnknownEffect(EscalationEmail)({
          communicationId: message.id,
          tenantId: message.tenantId,
          situationId: message.situationId,
          escalationLevel: message.escalationLevel,
          recipientId: message.recipientId,
          status: message.status,
          reason: message.reason,
          escalatedAt: message.escalatedAt.toISOString(),
          attempts: log,
          resolution: resolution === null ? null : resolutionOf(resolution),
        }).pipe(Effect.mapError(undecodable))
      }),
    )

    const [waitingRow] = yield* database.query(
      (db) =>
        db
          .select({ count: count() })
          .from(escalationMessages)
          .leftJoin(escalationResolutions, resolutionOfMessage)
          .where(and(eq(escalationMessages.tenantId, decoded.tenantId), isWaiting)),
      "communication.escalation.waiting",
    )

    return {
      emails,
      nextCursor: rows.length > limit ? (page.at(-1)?.message.id ?? null) : null,
      waitingCount: waitingRow?.count ?? 0,
    }
  })

  /**
   * Records what an operator found or did about a message that was not sent or not confirmed. It
   * sends nothing, and the message keeps its status and attempts.
   */
  const resolve = Effect.fn("EscalationEmailService.resolve")(function* (
    input: Schema.Codec.Encoded<typeof ResolveEscalationEmailInput>,
  ) {
    const decoded = yield* authorized(
      ResolveEscalationEmailInput,
      CommunicationCapabilities.communicationSend,
    )(input)

    yield* mayReadSituations(decoded)

    const { tenantId, communicationId, resolution } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // The lock makes a second operator wait and then see the first one's decision.
        const [message] = yield* database.query(
          (db) =>
            db
              .select({ status: escalationMessages.status })
              .from(escalationMessages)
              .where(
                and(
                  eq(escalationMessages.tenantId, tenantId),
                  eq(escalationMessages.id, communicationId),
                ),
              )
              .for("update"),
          "communication.escalation.resolve_lock",
        )

        if (message === undefined) {
          return yield* Effect.fail(new CommunicationNotFound({ communicationId }))
        }

        const [recorded] = yield* database.query(
          (db) =>
            db
              .select()
              .from(escalationResolutions)
              .where(
                and(
                  eq(escalationResolutions.tenantId, tenantId),
                  eq(escalationResolutions.messageId, communicationId),
                ),
              ),
          "communication.escalation.resolution",
        )

        if (recorded !== undefined) {
          return recorded.resolution === resolution
            ? yield* decodeResolution(recorded)
            : yield* Effect.fail(new EscalationAlreadyResolved({ communicationId }))
        }

        // Only an unconfirmed message can turn out to have arrived; a failed one was never taken.
        const decidable =
          message.status === "reconciling" ||
          (message.status === "failed" && resolution !== "delivered")

        if (!decidable) return yield* Effect.fail(new EscalationNotWaiting({ communicationId }))

        const inserted = yield* database.query(
          (db) =>
            db
              .insert(escalationResolutions)
              .values({
                tenantId,
                messageId: communicationId,
                resolution,
                resolvedBy: decoded.principal.userAccountId,
                sessionId: decoded.principal.sessionId,
              })
              .returning(),
          "communication.escalation.resolve",
        )

        return yield* decodeResolution(inserted[0]!)
      }),
      "communication.escalation.resolve_transaction",
    )
  })

  return { queue, start, finish, list, resolve }
})

export type EscalationEmailService = Effect.Success<typeof makeEscalationEmailService>

export const EscalationEmailService = Context.Service<EscalationEmailService>(
  "tumaata/EscalationEmailService",
)

/** Queues the e-mails of a situation escalation. Older events are past their delivery window. */
export const escalationEmailConsumer = {
  consumerId: "communication.situation-escalated.v1",
  events: [SituationEscalatedEvent],
  replayWindowMs: deliveryWindowMs,
  handle: (event) => Effect.flatMap(EscalationEmailService, (emails) => emails.queue(event)),
} satisfies EventConsumer<unknown, EscalationEmailService>

export const EscalationEmailLive = Layer.effect(EscalationEmailService, makeEscalationEmailService)
