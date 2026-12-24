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

/**
 * delivered: an unconfirmed message did arrive. informed: the recipient was told another way.
 * closed: nothing more is needed, for example because the situation was taken.
 */
export const EscalationResolutionKind = Schema.Literals(["delivered", "informed", "closed"])

export const EscalationResolution = Schema.Struct({
  resolution: EscalationResolutionKind,
  resolvedBy: Schema.String,
  resolvedAt: InstantString,
})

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
  /** Set once an operator decided what became of a failed or unconfirmed message. */
  resolution: Schema.NullOr(EscalationResolution),
})

export const EscalationEmailPage = Schema.Struct({
  emails: Schema.Array(EscalationEmail),
  nextCursor: Schema.NullOr(Uuid),
  /** Every e-mail of the tenant that waits for an operator, whatever the filters and page. */
  waitingCount: Schema.Int,
})

export type EscalationEmail = Schema.Schema.Type<typeof EscalationEmail>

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
  /** Only the messages that wait for an operator: failed or unconfirmed, and not yet resolved. */
  waiting: Schema.optionalKey(Schema.Boolean),
  cursor: Schema.optionalKey(Uuid),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
})

export const ResolveEscalationEmailInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  communicationId: Uuid,
  resolution: EscalationResolutionKind,
})
