import * as Schema from "effect/Schema"

const NonEmptyString = Schema.String.check(Schema.isPattern(/\S/))
const Uuid = Schema.String.check(Schema.isUUID())

export class CommunicationNotFound extends Schema.TaggedError<CommunicationNotFound>()(
  "CommunicationNotFound",
  { communicationId: Uuid },
) {}

/** The caller approved a different rendering than the one that would be sent. */
export class CommunicationPreviewStale extends Schema.TaggedError<CommunicationPreviewStale>()(
  "CommunicationPreviewStale",
  { communicationId: Uuid, previewedArtifactId: Uuid, currentArtifactId: Uuid },
) {}

/** Another decision is already recorded for the message, and a recorded decision never changes. */
export class EscalationAlreadyResolved extends Schema.TaggedError<EscalationAlreadyResolved>()(
  "EscalationAlreadyResolved",
  { communicationId: Uuid },
) {}

/** The message was sent, skipped, or is still being tried, so there is nothing to decide. */
export class EscalationNotWaiting extends Schema.TaggedError<EscalationNotWaiting>()(
  "EscalationNotWaiting",
  { communicationId: Uuid },
) {}

/** Only a confirmed order that kept what it said is sent; a draft or cancelled one is not. */
export class PurchaseOrderNotSendable extends Schema.TaggedError<PurchaseOrderNotSendable>()(
  "PurchaseOrderNotSendable",
  { purchaseOrderId: Uuid },
) {}

/** The contact is not the supplier's, or has no address the mail profile accepts. */
export class SupplierContactUnavailable extends Schema.TaggedError<SupplierContactUnavailable>()(
  "SupplierContactUnavailable",
  { purchaseOrderId: Uuid, contactId: Uuid },
) {}

/** What would be sent now is not what was reviewed. */
export class PurchaseOrderEmailChanged extends Schema.TaggedError<PurchaseOrderEmailChanged>()(
  "PurchaseOrderEmailChanged",
  { purchaseOrderId: Uuid, contactId: Uuid },
) {}

/** This deployment sends no e-mail, so a request would wait for a worker that is not there. */
export class EmailSendingInactive extends Schema.TaggedError<EmailSendingInactive>()(
  "EmailSendingInactive",
  {},
) {}

/** The order is already on its way to this address. */
export class PurchaseOrderEmailInProgress extends Schema.TaggedError<PurchaseOrderEmailInProgress>()(
  "PurchaseOrderEmailInProgress",
  { purchaseOrderId: Uuid, contactId: Uuid },
) {}

/** An earlier e-mail to this address may have arrived; a person decides whether to send again. */
export class PurchaseOrderEmailUnconfirmed extends Schema.TaggedError<PurchaseOrderEmailUnconfirmed>()(
  "PurchaseOrderEmailUnconfirmed",
  { purchaseOrderId: Uuid, emailId: Uuid },
) {}

/** The id names another e-mail. */
export class PurchaseOrderEmailIdInUse extends Schema.TaggedError<PurchaseOrderEmailIdInUse>()(
  "PurchaseOrderEmailIdInUse",
  { tenantId: Uuid, emailId: Uuid },
) {}

export class CommunicationStateFailure extends Schema.TaggedError<CommunicationStateFailure>()(
  "CommunicationStateFailure",
  { reason: NonEmptyString },
) {}

/** The run id names a run with other messages. */
export class ReminderRunIdInUse extends Schema.TaggedError<ReminderRunIdInUse>()(
  "ReminderRunIdInUse",
  { tenantId: Uuid, runId: Uuid },
) {}

export class ReminderRunNotFound extends Schema.TaggedError<ReminderRunNotFound>()(
  "ReminderRunNotFound",
  { tenantId: Uuid, runId: Uuid },
) {}

/** No hold with this id applies any more. */
export class ReminderHoldNotFound extends Schema.TaggedError<ReminderHoldNotFound>()(
  "ReminderHoldNotFound",
  { tenantId: Uuid, holdId: Uuid },
) {}

/** The customer, legal entity, or open invoice that reminders should follow does not exist here. */
export class ReminderSubjectNotFound extends Schema.TaggedError<ReminderSubjectNotFound>()(
  "ReminderSubjectNotFound",
  { tenantId: Uuid, subjectId: Uuid },
) {}
