import * as Context from "effect/Context"
import * as Schema from "effect/Schema"

import { DeliveryAttempt, SenderIdentity, Uuid } from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import { ProcessJobRenewInput } from "../../process/mod.ts"

/** Whether this deployment runs the worker that sends e-mail (ADR-0204). Off unless it is told so. */
export const EmailSending = Context.Reference<boolean>("tumaata/EmailSending", {
  defaultValue: () => false,
})

/** The leased send job of one attempt. */
export const EmailAttemptInput = Schema.Struct({
  ...ProcessJobRenewInput.fields,
  principal: Principal,
  sender: SenderIdentity,
})

export const EmailOutcome = Schema.Struct({
  providerId: DeliveryAttempt.fields.providerId,
  kind: Schema.Literals(["accepted", "temporary", "rate_limited", "permanent", "unknown"]),
  providerMessageId: DeliveryAttempt.fields.providerMessageId,
})

export const EmailFinishInput = Schema.Struct({
  ...ProcessJobRenewInput.fields,
  principal: Principal,
  attemptId: Uuid,
  outcome: EmailOutcome,
})
