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
import {
  AuthorizationService,
  type CapabilityType,
} from "../../../framework/modules/authorization/mod.ts"
import { type EscalationEmailService } from "../../modules/communication/mod.ts"
import { type ProcessCommunicationJobTypes, ProcessService } from "../../modules/process/mod.ts"

export const EmailWorkerInput = Schema.Struct({
  tenantId: Uuid,
  workerId: Schema.String.check(Schema.isPattern(/\S/)),
  /** A service account granted the communication send capability. */
  principal: Principal,
  sender: SenderIdentity,
})

type Input = Schema.Schema.Type<typeof EmailWorkerInput>

/** One kind of stored e-mail that Communication delivers. */
interface EmailKind<E, R> {
  readonly name: string
  readonly jobType: (typeof ProcessCommunicationJobTypes)[keyof typeof ProcessCommunicationJobTypes]
  /** What the worker's account needs, asked before it claims a job. */
  readonly capabilities: ReadonlyArray<CapabilityType>
  readonly emails: Effect.Effect<
    {
      readonly start: (
        input: Parameters<EscalationEmailService["start"]>[0],
      ) => Effect.Effect<EmailSubmission | null, E>
      readonly finish: (
        input: Parameters<EscalationEmailService["finish"]>[0],
      ) => Effect.Effect<unknown, E>
    },
    never,
    R
  >
}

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
          // The stored attempt keeps only the kind; the reason tells an operator what to fix.
          Effect.logWarning("e-mail not accepted", failure.kind, failure.reason).pipe(
            Effect.as({
              kind: failure.kind,
              providerId: failure.providerId,
              providerMessageId: null,
            }),
          ),
        SchemaError: () => Effect.succeed({ ...unknown, providerId: "unreported" }),
      }),
    )
  })

const runSend = <E, R>(kind: EmailKind<E, R>, input: Input, lease: Lease) =>
  Effect.gen(function* () {
    const process = yield* ProcessService
    const emails = yield* kind.emails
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
const runNext = <E extends { readonly _tag: string }, R>(kind: EmailKind<E, R>, input: Input) =>
  Effect.gen(function* () {
    const process = yield* ProcessService
    const { tenantId, workerId } = input

    const job = yield* process.claimJob({
      tenantId,
      workerId,
      jobType: kind.jobType,
    })

    if (job === null) return false

    const lease = {
      tenantId,
      workerId,
      jobId: job.jobId,
      leaseToken: job.leaseToken!,
      leaseGeneration: job.leaseGeneration,
    }

    const outcome = yield* Effect.result(runSend(kind, input, lease))

    if (Result.isFailure(outcome)) {
      yield* Effect.logError(`${kind.name} e-mail job failed`, outcome.failure._tag)
      yield* process.failJob({ ...lease, error: outcome.failure._tag, retryAfterMs: 60_000 })
    }

    return true
  })

/**
 * One pass over the stored e-mails of one kind: makes the attempts that are due. The transport is
 * injected; `email-main.ts` composes the relay of the deployment (ADR-0204).
 */
export const runEmailsOnce = Effect.fnUntraced(function* <E extends { readonly _tag: string }, R>(
  kind: EmailKind<E, R>,
  raw: Schema.Codec.Encoded<typeof EmailWorkerInput>,
) {
  const input = yield* Schema.decodeUnknownEffect(EmailWorkerInput)(raw)
  const authorization = yield* AuthorizationService

  // Before any claim, so a worker without the right consumes no job.
  yield* Effect.forEach(
    kind.capabilities,
    (capability) =>
      authorization.authorize({
        principal: input.principal,
        tenantId: input.tenantId,
        capability,
      }),
    { discard: true },
  )

  let ran = 0

  // Bounded, so one pass always ends and the next picks up the rest.
  while (ran < 500 && (yield* runNext(kind, input))) ran += 1

  return { ran }
})
