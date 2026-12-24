import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  CommunicationTransportFailure,
  type EmailSubmission,
  EmailTransport,
  uuidv7,
} from "../../framework/foundation/mod.ts"

type Reply = "accepted" | "temporary" | "permanent" | "unknown" | "mismatched"

export type EmailReplySetting = { now: Reply }

/** A provider that answers as told and remembers what it was asked to send. */
export const makeEmailProvider = (reply: EmailReplySetting) => {
  const sent: Array<EmailSubmission> = []

  const layer = Layer.succeed(EmailTransport, {
    send: (input) => {
      sent.push(input)

      if (reply.now !== "accepted" && reply.now !== "mismatched") {
        return Effect.fail(
          new CommunicationTransportFailure({
            providerId: "fake",
            kind: reply.now,
            reason: "told to fail",
            cause: null,
          }),
        )
      }

      return Effect.succeed({
        communicationId: input.message.communicationId,
        attemptId: reply.now === "mismatched" ? uuidv7() : input.attemptId,
        providerId: "fake",
        status: "accepted" as const,
        providerMessageId: "fake-1",
        observedAt: "2026-12-19T00:00:00.000Z",
      })
    },
  })

  return { sent, layer }
}
