import * as Schema from "effect/Schema"

import { DeliveryAttempt, InstantString, Uuid } from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"

const Sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))

const OrderScope = { principal: Principal, tenantId: Uuid, purchaseOrderId: Uuid }

export const PreviewPurchaseOrderEmailInput = Schema.Struct({ ...OrderScope, contactId: Uuid })

/** The e-mail as it would be sent now. The sender is a setting of the worker that sends it. */
export const PurchaseOrderEmailPreview = Schema.Struct({
  purchaseOrderId: Uuid,
  contactId: Uuid,
  to: Schema.String,
  subject: Schema.String,
  html: Schema.String,
  text: Schema.String,
  /** Covers all of the above; a send names it to say what was reviewed. */
  contentHash: Sha256,
})

export const SendPurchaseOrderEmailInput = Schema.Struct({
  ...PreviewPurchaseOrderEmailInput.fields,
  /** Chosen by the client, so a retried request sends once. */
  emailId: Uuid,
  previewedContentHash: Sha256,
  /** Names the earlier e-mail that may have arrived, and says why it is sent again all the same. */
  resend: Schema.optionalKey(
    Schema.Struct({ emailId: Uuid, reason: Schema.String.check(Schema.isPattern(/\S/)) }),
  ),
})

export const ListPurchaseOrderEmailsInput = Schema.Struct(OrderScope)

/**
 * queued: an attempt is scheduled. accepted: the provider took it. failed: it was not sent.
 * reconciling: it may have been sent, and nothing sends it again by itself.
 */
export const PurchaseOrderEmailStatus = Schema.Literals([
  "queued",
  "sending",
  "accepted",
  "failed",
  "reconciling",
])

export const PurchaseOrderEmail = Schema.Struct({
  emailId: Uuid,
  tenantId: Uuid,
  purchaseOrderId: Uuid,
  contactId: Uuid,
  to: Schema.String,
  subject: Schema.String,
  status: PurchaseOrderEmailStatus,
  reason: Schema.NullOr(
    Schema.Literals([
      "permanent",
      "attempts-exhausted",
      "deadline-passed",
      "provider-unknown",
      "lease-expired",
      "order-not-confirmed",
    ]),
  ),
  /** The unconfirmed e-mail this one repeats, and why a person accepted that. */
  resend: Schema.NullOr(Schema.Struct({ emailId: Uuid, reason: Schema.String })),
  requestedBy: Schema.String,
  requestedAt: InstantString,
  attempts: Schema.Array(DeliveryAttempt),
})

export type PurchaseOrderEmail = Schema.Schema.Type<typeof PurchaseOrderEmail>
