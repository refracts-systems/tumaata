import * as Effect from "effect/Effect"

import {
  CommunicationCapabilities,
  EscalationEmailService,
} from "../../modules/communication/mod.ts"
import { ProcessCommunicationJobTypes } from "../../modules/process/mod.ts"
import { runEmailsOnce } from "./email-delivery.ts"

/**
 * One pass of the escalation e-mail worker (ADR-0141). The event delivery queues the messages of new
 * escalations (ADR-0182).
 */
export const runEscalationEmailsOnce = Effect.fn("EscalationEmails.runOnce")(
  (input: Parameters<typeof runEmailsOnce>[1]) =>
    runEmailsOnce(
      {
        name: "escalation",
        jobType: ProcessCommunicationJobTypes.escalationSend,
        capabilities: [CommunicationCapabilities.communicationSend],
        emails: EscalationEmailService,
      },
      input,
    ),
)
