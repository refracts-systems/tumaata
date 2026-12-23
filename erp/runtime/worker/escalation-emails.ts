import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import {
  type EmailSubmission,
  EmailTransport,
  SenderIdentity,
  Uuid,
} from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import { AuthorizationService } from "../../../framework/modules/authorization/mod.ts"
import {
  CommunicationCapabilities,
  EscalationEmailService,
} from "../../modules/communication/mod.ts"
import { ProcessCommunicationJobTypes, ProcessService } from "../../modules/process/mod.ts"

export const EscalationEmailsInput = Schema.Struct({
  tenantId: Uuid,
  workerId: Schema.String.check(Schema.isPattern(/\S/)),
  /** A service account granted the communication send capability. */
  principal: Principal,
  sender: SenderIdentity,
})

type Input = Schema.Schema.Type<typeof EscalationEmailsInput>

type Lease = {
  readonly tenantId: string
  readonly workerId: string
  readonly jobId: string
  readonly leaseToken: string
  readonly leaseGeneration: string
}

/** Calls the provider once. Anything it does not confirm or refuse may have been sent: unknown. */
const submit = (submission: EmailSubmission) =>
  Effect.gen(function* () {
    const transport = yield* EmailTransport
    const unknown = { kind: "unknown", providerMessageId: null } as const

    return yield* transport.send(submission).pipe(
      Effect.map((receipt) =>
        receipt.status === "accepted" &&
        receipt.attemptId === submission.attemptId &&
        receipt.communicationId === submission.message.communicationId
          ? {
              kind: "accepted" as const,
              providerId: receipt.providerId,
              providerMessageId: receipt.providerMessageId,
            }
          : { ...unknown, providerId: receipt.providerId },
      ),
      Effect.catchTags({
        CommunicationTransportFailure: (failure) =>
          Effect.succeed({
            kind: failure.kind,
            providerId: failure.providerId,
            providerMessageId: null,
          }),
        SchemaError: () => Effect.succeed({ ...unknown, providerId: "unreported" }),
      }),
    )
  })

const runSend = (input: Input, lease: Lease) =>
  Effect.gen(function* () {
    const process = yield* ProcessService
    const emails = yield* EscalationEmailService
    const owned = { ...lease, principal: input.principal }
    const submission = yield* emails.start({ ...owned, sender: input.sender })

    if (submission === null) return

    const heartbeat = Effect.forever(
      Effect.sleep("1 minute").pipe(Effect.andThen(process.renewJob(lease)), Effect.asVoid),
    )

    const outcome = yield* Effect.raceAllFirst([submit(submission), heartbeat])

    yield* emails.finish({ ...owned, attemptId: submission.attemptId, outcome })
  })

/** Claims one send job and runs it; false when none is due. */
const runNext = (input: Input) =>
  Effect.gen(function* () {
    const process = yield* ProcessService
    const { tenantId, workerId } = input

    const job = yield* process.claimJob({
      tenantId,
      workerId,
      jobType: ProcessCommunicationJobTypes.escalationSend,
    })

    if (job === null) return false

    const lease = {
      tenantId,
      workerId,
      jobId: job.jobId,
      leaseToken: job.leaseToken!,
      leaseGeneration: job.leaseGeneration,
    }

    const outcome = yield* Effect.result(runSend(input, lease))

    if (Result.isFailure(outcome)) {
      yield* Effect.logError("escalation e-mail job failed", outcome.failure._tag)
      yield* process.failJob({ ...lease, error: outcome.failure._tag, retryAfterMs: 60_000 })
    }

    return true
  })

/**
 * One pass of the escalation e-mail worker (ADR-0141): makes the attempts that are due. The event
 * delivery queues the messages of new escalations (ADR-0182). The transport is injected; no
 * production entry point composes one until a deployment chooses its provider.
 */
export const runEscalationEmailsOnce = Effect.fn("EscalationEmails.runOnce")(function* (
  raw: Schema.Codec.Encoded<typeof EscalationEmailsInput>,
) {
  const input = yield* Schema.decodeUnknownEffect(EscalationEmailsInput)(raw)
  const authorization = yield* AuthorizationService

  // Before any claim, so a worker without the right consumes no job.
  yield* authorization.authorize({
    principal: input.principal,
    tenantId: input.tenantId,
    capability: CommunicationCapabilities.communicationSend,
  })

  let ran = 0

  // Bounded, so one pass always ends and the next picks up the rest.
  while (ran < 500 && (yield* runNext(input))) ran += 1

  return { ran }
})
