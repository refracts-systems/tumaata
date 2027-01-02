import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  type DatabaseFailure,
  InstantString,
  TrimmedText,
  Uuid,
} from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  RuleChangeNote,
} from "../../../framework/modules/authorization/mod.ts"
import type { ServiceAgreements } from "./agreement-contract.ts"
import type { TicketReturns } from "./return-contract.ts"
import type { TicketTime } from "./time-contract.ts"
import type {
  HandoverAlreadyDecided,
  HandoverNotFound,
  HandoverRecipientRefused,
  HandoverTicketRefused,
  IncidentInvalidState,
  IncidentNotFound,
  TicketAlreadyInIncident,
  TicketAskRefused,
  TicketAssigneeRefused,
  TicketCustomerRefused,
  TicketInvalidState,
  TicketNotFound,
  TicketSourceRefused,
  TicketSubjectRefused,
  TicketTierInvalid,
} from "./errors.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }

export const TicketPriority = Schema.Literals(["critical", "high", "normal", "low"])

export type TicketPriority = Schema.Schema.Type<typeof TicketPriority>

/** How far a problem reaches (impact) or how soon it hurts (urgency). */
export const TicketLevel = Schema.Literals(["high", "medium", "low"])

export type TicketLevel = Schema.Schema.Type<typeof TicketLevel>

/** The priority of each pair, first by impact and then by urgency (ADR-0190 decision 2). */
export const ticketPriorityOf: Readonly<
  Record<TicketLevel, Readonly<Record<TicketLevel, TicketPriority>>>
> = {
  high: { high: "critical", medium: "high", low: "normal" },
  medium: { high: "high", medium: "normal", low: "low" },
  low: { high: "normal", medium: "low", low: "low" },
}

/** Tier 1 takes a ticket first; a harder one is raised to tier 2 and then 3 (ADR-0190). */
export const TicketTier = Schema.Literals([1, 2, 3])

export type TicketTier = Schema.Schema.Type<typeof TicketTier>

export const TicketStatus = Schema.Literals([
  "open",
  "in_progress",
  "waiting",
  "resolved",
  "closed",
])

/** Working days to resolve a ticket when the legal entity set no target (ADR-0132). */
export const slaWorkingDays: Readonly<Record<TicketPriority, number>> = {
  critical: 1,
  high: 2,
  normal: 5,
  low: 10,
}

export const Ticket = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  legalEntityId: Uuid,
  number: Schema.String,
  title: Schema.String,
  description: Schema.String,
  category: Schema.String,
  priority: TicketPriority,
  /** What the priority was derived from; null when the caller named a priority. */
  impact: Schema.NullOr(TicketLevel),
  urgency: Schema.NullOr(TicketLevel),
  tier: TicketTier,
  status: TicketStatus,
  requester: Schema.String,
  assignee: Schema.NullOr(Schema.String),
  /** When the resolution promise runs out; a pause counts until its time to look again. */
  dueAt: InstantString,
  /** True while the ticket is unresolved and past its due instant. */
  breached: Schema.Boolean,
  resolution: Schema.NullOr(Schema.String),
  resolvedAt: Schema.NullOr(InstantString),
  incidentId: Schema.NullOr(Uuid),
  /** The customer the work is for. */
  customerId: Schema.NullOr(Uuid),
  subjectType: Schema.NullOr(Schema.String),
  subjectId: Schema.NullOr(Uuid),
  /** The outside application that made it, or null for a ticket made in tumaata. */
  source: Schema.NullOr(
    Schema.Struct({ applicationId: Uuid, reference: Schema.NullOr(Schema.String) }),
  ),
  createdAt: InstantString,
})

export type Ticket = Schema.Schema.Type<typeof Ticket>

export const TicketEventKind = Schema.Literals([
  "created",
  "assigned",
  "transitioned",
  "resolved",
  "closed",
  "reopened",
  "linked",
  "raised",
  "returned",
  "handed_over",
  "reprioritized",
  "asked",
  "answered",
  "return_opened",
])

export type TicketEventKind = Schema.Schema.Type<typeof TicketEventKind>

/** One change of a ticket: who made it, when, and the status, assignee, and tier it left. */
export const TicketEvent = Schema.Struct({
  id: Uuid,
  kind: TicketEventKind,
  actor: Schema.String,
  status: TicketStatus,
  assignee: Schema.NullOr(Schema.String),
  tier: TicketTier,
  /** Null too when a note between agents is not for the caller. */
  note: Schema.NullOr(Schema.String),
  occurredAt: InstantString,
})

export type TicketEvent = Schema.Schema.Type<typeof TicketEvent>

export const CreateTicketInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  title: TrimmedText(200),
  description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(5000))),
  category: Schema.optionalKey(TrimmedText(60)),
  priority: Schema.optionalKey(TicketPriority),
  /** Both or neither, and never beside a priority: the two give it. */
  impact: Schema.optionalKey(TicketLevel),
  urgency: Schema.optionalKey(TicketLevel),
  /** The customer the work is for; an agreement with them gives the promise. */
  customerId: Schema.optionalKey(Uuid),
  /** A document the work is about, for context. An approval is refused. */
  subjectType: Schema.optionalKey(Schema.String),
  subjectId: Schema.optionalKey(Uuid),
  /**
   * What an outside application calls the thing that this is made from, such as the `Message-ID` of a
   * letter. The same one again answers with the first ticket (ADR-0317).
   */
  sourceReference: Schema.optionalKey(TrimmedText(1_000)),
}).check(
  Schema.makeFilter(
    ({ priority, impact, urgency }) =>
      (impact === undefined) === (urgency === undefined) &&
      (priority === undefined || impact === undefined),
    { message: "Give impact and urgency together, or a priority" },
  ),
)

const Prioritized = {
  priority: Schema.optionalKey(TicketPriority),
  impact: Schema.optionalKey(TicketLevel),
  urgency: Schema.optionalKey(TicketLevel),
}

/** Gives a ticket another priority, or another impact and urgency, and says why. */
export const ReprioritizeTicketInput = Schema.Struct({
  ...ScopedInput,
  ticketId: Uuid,
  ...Prioritized,
  note: TrimmedText(2000),
}).check(
  Schema.makeFilter(
    ({ priority, impact, urgency }) =>
      (impact === undefined) === (urgency === undefined) &&
      (priority === undefined) !== (impact === undefined),
    { message: "Give impact and urgency together, or a priority" },
  ),
)

export const TicketMessage = Schema.Struct({
  id: Uuid,
  author: Schema.String,
  /** False when the requester wrote it. */
  toRequester: Schema.Boolean,
  body: Schema.String,
  sentAt: InstantString,
})

export type TicketMessage = Schema.Schema.Type<typeof TicketMessage>

const MessageBody = TrimmedText(5000)

export const SendMessageInput = Schema.Struct({ ...ScopedInput, ticketId: Uuid, body: MessageBody })

/** Asks the requester for something the work waits for. */
export const AskRequesterInput = Schema.Struct({
  ...ScopedInput,
  ticketId: Uuid,
  body: MessageBody,
  /** What the work waits for, in short; the requester reads it too. */
  reason: TrimmedText(500),
  /** When the clock goes on without an answer: ahead, and at most 30 days. */
  reviewAt: InstantString,
})

export const ClockMetric = Schema.Literals(["first_response", "resolution"])

export type ClockMetric = Schema.Schema.Type<typeof ClockMetric>

export const TargetSource = Schema.Literals(["agreement", "category", "priority", "default"])

export type TargetSource = Schema.Schema.Type<typeof TargetSource>

export const ClockSegment = Schema.Struct({
  mode: Schema.Literals(["running", "paused"]),
  cause: Schema.Literals([
    "started",
    "asked",
    "answered",
    "review_due",
    "resumed",
    "reprioritized",
  ]),
  actor: Schema.String,
  note: Schema.NullOr(Schema.String),
  messageId: Schema.NullOr(Uuid),
  reviewAt: Schema.NullOr(InstantString),
  startedAt: InstantString,
  /** Null for the one that goes on now. */
  endedAt: Schema.NullOr(InstantString),
  /** Working minutes used in it so far; none in a pause. */
  usedMinutes: Schema.Int,
})

/** A clock of a ticket, with every stretch it ran or stood still (ADR-0198). */
export const TicketClock = Schema.Struct({
  metric: ClockMetric,
  /** 1, and one more each time the ticket reopened. */
  cycle: Schema.Int,
  state: Schema.Literals(["running", "paused", "finished"]),
  /** Working minutes promised; null when nothing was promised. */
  targetMinutes: Schema.NullOr(Schema.Int),
  targetSource: TargetSource,
  /** The agreement the target comes from. */
  agreementId: Schema.NullOr(Uuid),
  usedMinutes: Schema.Int,
  /** Whole percents of the target, which go past 100. */
  usedPercent: Schema.NullOr(Schema.Int),
  dueAt: Schema.NullOr(InstantString),
  finishedAt: Schema.NullOr(InstantString),
  breachedAt: Schema.NullOr(InstantString),
  /** When 50%, 75%, and 100% of the target were used, or will be if nothing changes. */
  thresholds: Schema.Array(
    Schema.Struct({ percent: Schema.Int, at: InstantString, reached: Schema.Boolean }),
  ),
  timeZone: Schema.String,
  segments: Schema.Array(ClockSegment),
})

export type TicketClock = Schema.Schema.Type<typeof TicketClock>

const PromisedMinutes = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 525_600 }))

export const ServiceTarget = Schema.Struct({
  /** Null for every category that has no target of its own. */
  category: Schema.NullOr(TrimmedText(60)),
  priority: TicketPriority,
  /** Working minutes to the first answer; null promises none. */
  firstResponseMinutes: Schema.NullOr(PromisedMinutes),
  /** Working minutes to the resolution. */
  resolutionMinutes: PromisedMinutes,
})

export type ServiceTarget = Schema.Schema.Type<typeof ServiceTarget>

export const ServiceTargets = Schema.Array(ServiceTarget).check(
  Schema.isMaxLength(500),
  Schema.makeFilter(
    (targets) =>
      new Set(targets.map(({ category, priority }) => JSON.stringify([category, priority])))
        .size === targets.length,
    { expected: "each category and priority at most once" },
  ),
)

/** Replaces the targets of a legal entity. */
export const SetTargetsInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  targets: ServiceTargets,
  ...RuleChangeNote,
})

export const GetTargetsInput = Schema.Struct({ ...ScopedInput, legalEntityId: Uuid })

export const TicketQueryInput = Schema.Struct({ ...ScopedInput, ticketId: Uuid })

export const ListTicketsInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Schema.optionalKey(Uuid),
  assignee: Schema.optionalKey(Schema.String),
  tier: Schema.optionalKey(TicketTier),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const AssignTicketInput = Schema.Struct({
  ...ScopedInput,
  ticketId: Uuid,
  assignee: Schema.String.check(Schema.isPattern(/\S/)),
})

/** Moves an assigned ticket between in progress and waiting. */
export const TransitionTicketInput = Schema.Struct({
  ...ScopedInput,
  ticketId: Uuid,
  to: Schema.Literals(["in_progress", "waiting"]),
})

/** Moves a ticket one tier up with what was tried, or one tier down with why. */
export const MoveTicketTierInput = Schema.Struct({
  ...ScopedInput,
  ticketId: Uuid,
  note: TrimmedText(2000),
})

export const ResolveTicketInput = Schema.Struct({
  ...ScopedInput,
  ticketId: Uuid,
  resolution: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(5000)),
})

export const HandoverStatus = Schema.Literals(["sent", "accepted", "returned"])

/** A ticket in a handover, with what the next agent does first. */
export const HandoverTicket = Schema.Struct({ ticketId: Uuid, note: TrimmedText(2000) })

export const Handover = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  sender: Schema.String,
  recipient: Schema.String,
  status: HandoverStatus,
  /** Why the recipient returned it. */
  reason: Schema.NullOr(Schema.String),
  sentAt: InstantString,
  decidedAt: Schema.NullOr(InstantString),
  tickets: Schema.Array(HandoverTicket),
})

export type Handover = Schema.Schema.Type<typeof Handover>

export const CreateHandoverInput = Schema.Struct({
  ...ScopedInput,
  recipient: Schema.String.check(Schema.isPattern(/\S/)),
  tickets: Schema.Array(HandoverTicket).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
})

export const HandoverInput = Schema.Struct({ ...ScopedInput, handoverId: Uuid })

export const ReturnHandoverInput = Schema.Struct({
  ...ScopedInput,
  handoverId: Uuid,
  reason: TrimmedText(2000),
})

export const ListHandoversInput = Schema.Struct({
  ...ScopedInput,
  status: Schema.optionalKey(HandoverStatus),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const Incident = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  title: Schema.String,
  status: Schema.Literals(["open", "resolved"]),
  createdBy: Schema.String,
  createdAt: InstantString,
  resolution: Schema.NullOr(Schema.String),
  resolvedAt: Schema.NullOr(InstantString),
  ticketIds: Schema.Array(Uuid),
})

export type Incident = Schema.Schema.Type<typeof Incident>

export const CreateIncidentInput = Schema.Struct({ ...ScopedInput, title: TrimmedText(200) })

export const LinkTicketInput = Schema.Struct({ ...ScopedInput, incidentId: Uuid, ticketId: Uuid })

export const ResolveIncidentInput = Schema.Struct({
  ...ScopedInput,
  incidentId: Uuid,
  resolution: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(5000)),
})

export const ListIncidentsInput = Schema.Struct({
  ...ScopedInput,
  status: Schema.optionalKey(Schema.Literals(["open", "resolved"])),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const HelpdeskScopeInput = Schema.Struct(ScopedInput)

/** With a legal entity, also those who may work only its tickets. */
export const ListAgentsInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Schema.optionalKey(Uuid),
})

export const GetIncidentInput = Schema.Struct({ ...ScopedInput, incidentId: Uuid })

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface HelpdeskService extends ServiceAgreements, TicketReturns, TicketTime {
  readonly createTicket: (
    input: Schema.Codec.Encoded<typeof CreateTicketInput>,
  ) => Effect.Effect<
    Ticket,
    TicketCustomerRefused | TicketSourceRefused | TicketSubjectRefused | CommonFailure
  >
  readonly getTicket: (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) => Effect.Effect<Ticket, TicketNotFound | CommonFailure>
  /** Every change of a ticket the caller may read, oldest first. */
  readonly listEvents: (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) => Effect.Effect<ReadonlyArray<TicketEvent>, TicketNotFound | CommonFailure>
  /** The caller's tickets: those they asked for or are assigned. */
  readonly listMine: (
    input: Schema.Codec.Encoded<typeof ListTicketsInput>,
  ) => Effect.Effect<ReadonlyArray<Ticket>, CommonFailure>
  /** Every unresolved ticket, soonest due first; needs `helpdesk.ticket.read`. */
  readonly queue: (
    input: Schema.Codec.Encoded<typeof ListTicketsInput>,
  ) => Effect.Effect<ReadonlyArray<Ticket>, CommonFailure>
  /** Who may work a ticket: holders of `helpdesk.ticket.resolve`, for whoever may assign one. */
  readonly listAgents: (
    input: Schema.Codec.Encoded<typeof ListAgentsInput>,
  ) => Effect.Effect<ReadonlyArray<string>, CommonFailure>
  /** The categories tickets already use; a category is free text, for whoever may create one. */
  readonly listCategories: (
    input: Schema.Codec.Encoded<typeof HelpdeskScopeInput>,
  ) => Effect.Effect<ReadonlyArray<string>, CommonFailure>
  /** Gives the ticket to someone `listAgents` names. */
  readonly assign: (
    input: Schema.Codec.Encoded<typeof AssignTicketInput>,
  ) => Effect.Effect<
    Ticket,
    TicketAssigneeRefused | TicketNotFound | TicketInvalidState | CommonFailure
  >
  readonly transition: (
    input: Schema.Codec.Encoded<typeof TransitionTicketInput>,
  ) => Effect.Effect<Ticket, TicketNotFound | TicketInvalidState | CommonFailure>
  /** Raises a ticket to the next tier, whose queue it joins without an assignee. */
  readonly raise: (
    input: Schema.Codec.Encoded<typeof MoveTicketTierInput>,
  ) => Effect.Effect<
    Ticket,
    TicketTierInvalid | TicketNotFound | TicketInvalidState | CommonFailure
  >
  /** Returns a ticket to the tier below, whose queue it joins without an assignee. */
  readonly returnTicket: (
    input: Schema.Codec.Encoded<typeof MoveTicketTierInput>,
  ) => Effect.Effect<
    Ticket,
    TicketTierInvalid | TicketNotFound | TicketInvalidState | CommonFailure
  >
  readonly reprioritize: (
    input: Schema.Codec.Encoded<typeof ReprioritizeTicketInput>,
  ) => Effect.Effect<Ticket, TicketNotFound | TicketInvalidState | CommonFailure>
  /** What the requester and the agents wrote to each other, oldest first. */
  readonly listMessages: (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) => Effect.Effect<ReadonlyArray<TicketMessage>, TicketNotFound | CommonFailure>
  /** From the requester, or from the assignee or a resolver to the requester. */
  readonly sendMessage: (
    input: Schema.Codec.Encoded<typeof SendMessageInput>,
  ) => Effect.Effect<TicketMessage, TicketNotFound | TicketInvalidState | CommonFailure>
  /** Sends a question and stops the resolution clock until an answer or the time to look again. */
  readonly askRequester: (
    input: Schema.Codec.Encoded<typeof AskRequesterInput>,
  ) => Effect.Effect<Ticket, TicketAskRefused | TicketNotFound | TicketInvalidState | CommonFailure>
  /** The clocks of a ticket the caller may read; none for one last changed before clocks were. */
  readonly listClocks: (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) => Effect.Effect<ReadonlyArray<TicketClock>, TicketNotFound | CommonFailure>
  readonly getTargets: (
    input: Schema.Codec.Encoded<typeof GetTargetsInput>,
  ) => Effect.Effect<ReadonlyArray<ServiceTarget>, CommonFailure>
  /** A clock that already runs keeps its target. */
  readonly setTargets: (
    input: Schema.Codec.Encoded<typeof SetTargetsInput>,
  ) => Effect.Effect<ReadonlyArray<ServiceTarget>, CommonFailure>
  readonly resolve: (
    input: Schema.Codec.Encoded<typeof ResolveTicketInput>,
  ) => Effect.Effect<Ticket, TicketNotFound | TicketInvalidState | CommonFailure>
  /** Closes a resolved ticket; its requester or a resolver may. */
  readonly close: (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) => Effect.Effect<Ticket, TicketNotFound | TicketInvalidState | CommonFailure>
  /** Reopens a resolved ticket, by its requester or a resolver. */
  readonly reopen: (
    input: Schema.Codec.Encoded<typeof TicketQueryInput>,
  ) => Effect.Effect<Ticket, TicketNotFound | TicketInvalidState | CommonFailure>
  /** Offers tickets the caller holds to another agent; the caller keeps them until it is accepted. */
  readonly createHandover: (
    input: Schema.Codec.Encoded<typeof CreateHandoverInput>,
  ) => Effect.Effect<Handover, HandoverRecipientRefused | HandoverTicketRefused | CommonFailure>
  /** The recipient takes every ticket the sender still holds. */
  readonly acceptHandover: (
    input: Schema.Codec.Encoded<typeof HandoverInput>,
  ) => Effect.Effect<Handover, HandoverNotFound | HandoverAlreadyDecided | CommonFailure>
  /** The recipient refuses with a reason; the sender keeps the tickets. */
  readonly returnHandover: (
    input: Schema.Codec.Encoded<typeof ReturnHandoverInput>,
  ) => Effect.Effect<Handover, HandoverNotFound | HandoverAlreadyDecided | CommonFailure>
  /** The handovers the caller sent or received, newest first. */
  readonly listHandovers: (
    input: Schema.Codec.Encoded<typeof ListHandoversInput>,
  ) => Effect.Effect<ReadonlyArray<Handover>, CommonFailure>
  readonly createIncident: (
    input: Schema.Codec.Encoded<typeof CreateIncidentInput>,
  ) => Effect.Effect<Incident, IncidentNotFound | CommonFailure>
  readonly linkTicket: (
    input: Schema.Codec.Encoded<typeof LinkTicketInput>,
  ) => Effect.Effect<
    Incident,
    | IncidentNotFound
    | IncidentInvalidState
    | TicketNotFound
    | TicketAlreadyInIncident
    | CommonFailure
  >
  /** Resolves the incident and every ticket of it that is still unresolved, in one step. */
  readonly resolveIncident: (
    input: Schema.Codec.Encoded<typeof ResolveIncidentInput>,
  ) => Effect.Effect<Incident, IncidentNotFound | IncidentInvalidState | CommonFailure>
  /** Open incidents first, newest first within each; needs `helpdesk.ticket.read`. */
  readonly listIncidents: (
    input: Schema.Codec.Encoded<typeof ListIncidentsInput>,
  ) => Effect.Effect<ReadonlyArray<Incident>, CommonFailure>
  readonly getIncident: (
    input: Schema.Codec.Encoded<typeof GetIncidentInput>,
  ) => Effect.Effect<Incident, IncidentNotFound | CommonFailure>
}

export const HelpdeskService = Context.Service<HelpdeskService>("tumaata/HelpdeskService")
