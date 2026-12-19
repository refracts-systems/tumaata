import * as Schema from "effect/Schema"

import {
  DeliveryAttempt,
  InstantString,
  SenderIdentity,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import { ProcessJobRenewInput } from "../../process/mod.ts"

/**
 * queued: an attempt is scheduled. accepted: the provider took it. skipped: the recipient has no
 * usable address. failed and reconciling wait for an operator; only reconciling may have been sent.
 */
export const EscalationEmailStatus = Schema.Literals([
  "queued",
  "sending",
  "accepted",
  "skipped",
  "failed",
  "reconciling",
])

const Reason = Schema.Literals([
  "no-account",
  "account-disabled",
  "address-invalid",
  "permanent",
  "attempts-exhausted",
  "deadline-passed",
  "provider-unknown",
  "lease-expired",
])

export type EscalationReason = Schema.Schema.Type<typeof Reason>

export const EscalationEmail = Schema.Struct({
  communicationId: Uuid,
  tenantId: Uuid,
  situationId: Uuid,
  escalationLevel: Schema.Int,
  recipientId: Schema.String,
  status: EscalationEmailStatus,
  reason: Schema.NullOr(Reason),
  escalatedAt: InstantString,
  attempts: Schema.Array(DeliveryAttempt),
})

export type EscalationEmail = Schema.Schema.Type<typeof EscalationEmail>

export const EscalationNotifyInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  eventId: Uuid,
})

/** The leased send job of one attempt. */
export const EscalationAttemptInput = Schema.Struct({
  ...ProcessJobRenewInput.fields,
  principal: Principal,
  sender: SenderIdentity,
})

export const EscalationOutcome = Schema.Struct({
  providerId: DeliveryAttempt.fields.providerId,
  kind: Schema.Literals(["accepted", "temporary", "rate_limited", "permanent", "unknown"]),
  providerMessageId: DeliveryAttempt.fields.providerMessageId,
})

export const EscalationFinishInput = Schema.Struct({
  ...ProcessJobRenewInput.fields,
  principal: Principal,
  attemptId: Uuid,
  outcome: EscalationOutcome,
})

export const ListEscalationEmailsInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  situationId: Schema.optionalKey(Uuid),
  status: Schema.optionalKey(EscalationEmailStatus),
})
