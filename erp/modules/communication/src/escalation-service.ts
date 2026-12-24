import { and, asc, count, eq, gt, inArray, isNull } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { escalationMessages, escalationResolutions } from "../../../../db/schema/communication.ts"
import {
  Database,
  DatabaseFailure,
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
import { ProcessCommunicationJobTypes } from "../../process/mod.ts"
import {
  escalationCapability,
  SituationEscalatedEvent,
  SituationEventPayload,
  SituationsCapabilities,
  SituationType,
} from "../../situations/mod.ts"
import { CommunicationAttemptLog } from "./attempt-log.ts"
import { CommunicationCapabilities } from "./capabilities.ts"
import { CommunicationNotFound, EscalationAlreadyResolved, EscalationNotWaiting } from "./errors.ts"
import {
  EscalationEmail,
  type EscalationReason,
  EscalationResolution,
  ResolveEscalationEmailInput,
  ListEscalationEmailsInput,
} from "./escalation-contract.ts"
import { deliveryWindowMs, makeEmailDelivery } from "./email-delivery.ts"
import type { EmailSeverity } from "./email-preference-contract.ts"
import { usersWithoutEmail } from "./email-preferences.ts"
import { escalationEmail } from "./escalation-email.ts"

const EscalatedPayload = Schema.Struct({ ...SituationEventPayload.fields, type: SituationType })

type ResolutionRow = typeof escalationResolutions.$inferSelect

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

/**
 * Sends situation escalations by e-mail (ADR-0141). The database holds the message, its attempts,
 * and the bounds; the caller sends between `start` and `finish`, outside any transaction.
 */
export const makeEscalationEmailService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)
  const accounts = yield* UserAccountService
  const attempts = yield* CommunicationAttemptLog

  const messageKey = (tenantId: string, id: string) =>
    and(eq(escalationMessages.tenantId, tenantId), eq(escalationMessages.id, id))

  const delivery = yield* makeEmailDelivery({
    jobType: ProcessCommunicationJobTypes.escalationSend,
    fencePrefix: "communication.escalation",
    lock: (tenantId, id) =>
      database
        .query(
          (db) =>
            db.select().from(escalationMessages).where(messageKey(tenantId, id)).for("update"),
          "communication.escalation.lock",
        )
        .pipe(
          Effect.map(([row]) => (row === undefined ? undefined : { ...row, due: row.escalatedAt })),
        ),
    recheck: (email) => Effect.succeed({ email }),
    change: (tenantId, id, next) =>
      database
        .query(
          (db) => db.update(escalationMessages).set(next).where(messageKey(tenantId, id)),
          "communication.escalation.change",
        )
        .pipe(Effect.asVoid),
  })

  /** Where each recipient is reached, or why they are not. Identity owns the address. */
  const addressesOf = (
    tenantId: string,
    severity: EmailSeverity,
    recipientIds: ReadonlyArray<string>,
  ) =>
    Effect.gen(function* () {
      const off = yield* usersWithoutEmail(
        database,
        { tenantId, severity, kind: "situation_escalation" },
        recipientIds,
      )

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

        if (off.has(recipientId)) return skip("turned-off")

        return {
          recipientId,
          recipientAddress: account.email,
          status: "queued",
          reason: null,
        } as const
      })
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

      const recipients = yield* addressesOf(event.tenantId, facts.severity, [...new Set(holders)])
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
        (message) => delivery.enqueue(event.tenantId, message.id),
        { discard: true },
      )

      return queued.length
    })

  /**
   * Queues the messages of one escalation event. The event delivery calls it, so it takes no
   * principal; a message leaves only through `start`, which needs the send capability.
   */
  const queue = Effect.fn("EscalationEmailService.queue")(queueMessages)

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

  return { queue, start: delivery.start, finish: delivery.finish, list, resolve }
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
