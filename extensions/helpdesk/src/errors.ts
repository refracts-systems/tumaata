import * as Schema from "effect/Schema"

const Uuid = Schema.String.check(Schema.isUUID())

export class TicketNotFound extends Schema.TaggedError<TicketNotFound>()("TicketNotFound", {
  tenantId: Uuid,
  ticketId: Uuid,
}) {}

export class TicketInvalidState extends Schema.TaggedError<TicketInvalidState>()(
  "TicketInvalidState",
  {
    tenantId: Uuid,
    ticketId: Uuid,
    status: Schema.Literals(["open", "in_progress", "waiting", "resolved", "closed"]),
  },
) {}

/** A ticket is never about an approval: approvals are decided in Approvals (ADR-0132). */
export class TicketSubjectRefused extends Schema.TaggedError<TicketSubjectRefused>()(
  "TicketSubjectRefused",
  { tenantId: Uuid, subjectType: Schema.String },
) {}

/** Only an application names a source, and one source has one ticket, which this caller may not see. */
export class TicketSourceRefused extends Schema.TaggedError<TicketSourceRefused>()(
  "TicketSourceRefused",
  { tenantId: Uuid, reason: Schema.Literals(["not_an_application", "has_a_ticket"]) },
) {}

/** A ticket goes only to a person who may work it: a holder of `helpdesk.ticket.resolve`. */
export class TicketAssigneeRefused extends Schema.TaggedError<TicketAssigneeRefused>()(
  "TicketAssigneeRefused",
  { tenantId: Uuid, ticketId: Uuid, assignee: Schema.String },
) {}

/** The requester cannot be asked: they are the one asking, or the time to look again is not ahead. */
export class TicketAskRefused extends Schema.TaggedError<TicketAskRefused>()("TicketAskRefused", {
  tenantId: Uuid,
  ticketId: Uuid,
  reason: Schema.Literals(["own_ticket", "review_time"]),
}) {}

/** A ticket or an agreement is for a party with an active relationship in the legal entity. */
export class TicketCustomerRefused extends Schema.TaggedError<TicketCustomerRefused>()(
  "TicketCustomerRefused",
  { tenantId: Uuid, customerId: Uuid },
) {}

export class ServiceAgreementNotFound extends Schema.TaggedError<ServiceAgreementNotFound>()(
  "ServiceAgreementNotFound",
  { tenantId: Uuid, agreementId: Uuid },
) {}

/** A customer has at most one agreement on a day. */
export class ServiceAgreementOverlaps extends Schema.TaggedError<ServiceAgreementOverlaps>()(
  "ServiceAgreementOverlaps",
  {
    tenantId: Uuid,
    customerId: Uuid,
    startsOn: Schema.String,
    endsOn: Schema.NullOr(Schema.String),
  },
) {}

/** The new last day is before the first or not earlier than before, or it was changed already. */
export class ServiceAgreementPeriodInvalid extends Schema.TaggedError<ServiceAgreementPeriodInvalid>()(
  "ServiceAgreementPeriodInvalid",
  {
    tenantId: Uuid,
    agreementId: Uuid,
    startsOn: Schema.String,
    endsOn: Schema.NullOr(Schema.String),
  },
) {}

/** There is no tier above 3 or below 1. */
export class TicketTierInvalid extends Schema.TaggedError<TicketTierInvalid>()(
  "TicketTierInvalid",
  { tenantId: Uuid, ticketId: Uuid, tier: Schema.Literals([1, 2, 3]) },
) {}

export class IncidentNotFound extends Schema.TaggedError<IncidentNotFound>()("IncidentNotFound", {
  tenantId: Uuid,
  incidentId: Uuid,
}) {}

export class IncidentInvalidState extends Schema.TaggedError<IncidentInvalidState>()(
  "IncidentInvalidState",
  { tenantId: Uuid, incidentId: Uuid },
) {}

/** A ticket belongs to one incident only. */
export class TicketAlreadyInIncident extends Schema.TaggedError<TicketAlreadyInIncident>()(
  "TicketAlreadyInIncident",
  { tenantId: Uuid, ticketId: Uuid, incidentId: Uuid },
) {}

/** Only the recipient answers a handover; for anyone else it does not exist. */
export class HandoverNotFound extends Schema.TaggedError<HandoverNotFound>()("HandoverNotFound", {
  tenantId: Uuid,
  handoverId: Uuid,
}) {}

export class HandoverAlreadyDecided extends Schema.TaggedError<HandoverAlreadyDecided>()(
  "HandoverAlreadyDecided",
  { tenantId: Uuid, handoverId: Uuid, status: Schema.Literals(["accepted", "returned"]) },
) {}

/** A shift goes to another person who may resolve tickets. */
export class HandoverRecipientRefused extends Schema.TaggedError<HandoverRecipientRefused>()(
  "HandoverRecipientRefused",
  { tenantId: Uuid, recipient: Schema.String },
) {}

/** Tickets the sender does not hold, that are finished, or that wait in another handover. */
export class HandoverTicketRefused extends Schema.TaggedError<HandoverTicketRefused>()(
  "HandoverTicketRefused",
  { tenantId: Uuid, ticketIds: Schema.Array(Uuid) },
) {}

/** Unknown, or of a ticket or a person that the caller may not correct. */
export class TimeEntryNotFound extends Schema.TaggedError<TimeEntryNotFound>()(
  "TimeEntryNotFound",
  { tenantId: Uuid, entryId: Uuid },
) {}

/** Work that has not happened yet, or an id that names other work. */
export class TimeEntryRefused extends Schema.TaggedError<TimeEntryRefused>()("TimeEntryRefused", {
  tenantId: Uuid,
  entryId: Uuid,
  reason: Schema.Literals(["future", "id_in_use"]),
}) {}

/** The delivery or the return belongs somewhere else than the ticket (ADR-0286). */
export class TicketReturnRefused extends Schema.TaggedError<TicketReturnRefused>()(
  "TicketReturnRefused",
  {
    tenantId: Uuid,
    ticketId: Uuid,
    reason: Schema.Literals(["other_customer", "other_legal_entity", "other_ticket"]),
  },
) {}
