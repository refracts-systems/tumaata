import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"

// An extension owns its own schema and migration chain, and never imports core tables or keeps
// a foreign key into them: tenant and legal entity are plain identifiers (ADR-0136).
const id = () =>
  uuid("id")
    .default(sql`uuidv7()`)
    .primaryKey()

const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()

export const helpdeskSchema = pgSchema("helpdesk")

export const ticketStatus = helpdeskSchema.enum("ticket_status", [
  "open",
  "in_progress",
  "waiting",
  "resolved",
  "closed",
])

export const ticketPriority = helpdeskSchema.enum("ticket_priority", [
  "critical",
  "high",
  "normal",
  "low",
])

/** How far a problem reaches, and how soon it hurts; the two give the priority (ADR-0190). */
export const ticketLevel = helpdeskSchema.enum("ticket_level", ["high", "medium", "low"])

export const ticketEventKind = helpdeskSchema.enum("ticket_event_kind", [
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

export const handoverStatus = helpdeskSchema.enum("handover_status", [
  "sent",
  "accepted",
  "returned",
])

export const incidentStatus = helpdeskSchema.enum("incident_status", ["open", "resolved"])

/** Several tickets that share one cause (ADR-0132). */
export const incidents = helpdeskSchema.table(
  "incidents",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    title: text("title").notNull(),
    status: incidentStatus("status").notNull().default("open"),
    createdBy: text("created_by").notNull(),
    resolution: text("resolution"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("incidents_tenant_id_id_key").on(table.tenantId, table.id),
    check("incidents_title_check", sql`${table.title} ~ '[^[:space:]]'`),
    check(
      "incidents_resolved_check",
      sql`(${table.status} = 'open' and ${table.resolvedAt} is null) or
      (${table.status} = 'resolved' and ${table.resolvedAt} is not null)`,
    ),
  ],
)

/** What a search reads of a ticket; the expression of its index. */
export const ticketSearchText = (table: {
  readonly number: AnyPgColumn
  readonly title: AnyPgColumn
}) => sql`(${table.number} || ' ' || ${table.title})`

/** A piece of work that has no document: numbered per legal entity, with a due instant. */
export const tickets = helpdeskSchema.table(
  "tickets",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    number: text("number").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    category: text("category").notNull().default("general"),
    priority: ticketPriority("priority").notNull().default("normal"),
    impact: ticketLevel("impact"),
    urgency: ticketLevel("urgency"),
    // Which tier works on it: 1 takes it first, 3 is the last (ADR-0190).
    tier: smallint("tier").notNull().default(1),
    status: ticketStatus("status").notNull().default("open"),
    requester: text("requester").notNull(),
    assignee: text("assignee"),
    // When the resolution promise runs out, as the ticket's clock says now (ADR-0198).
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    resolution: text("resolution"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    incidentId: uuid("incident_id"),
    // The customer the work is for, whose agreement gives the promise (ADR-0198).
    customerId: uuid("customer_id"),
    // A document the work is about, for context; never an approval (ADR-0132).
    subjectType: text("subject_type"),
    subjectId: uuid("subject_id"),
    // The outside application that made it, and what it calls the letter or message behind it (ADR-0317).
    sourceApplicationId: uuid("source_application_id"),
    sourceReference: text("source_reference"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    // One letter gives one ticket; without a reference nothing is compared.
    unique("tickets_source_key").on(
      table.tenantId,
      table.sourceApplicationId,
      table.sourceReference,
    ),
    check(
      "tickets_source_check",
      sql`${table.sourceReference} is null or ${table.sourceApplicationId} is not null`,
    ),
    unique("tickets_tenant_id_id_key").on(table.tenantId, table.id),
    unique("tickets_legal_entity_number_key").on(table.tenantId, table.legalEntityId, table.number),
    index("tickets_queue_idx")
      .on(table.tenantId, table.dueAt)
      .where(sql`${table.status} in ('open', 'in_progress', 'waiting')`),
    index("tickets_requester_idx").on(table.tenantId, table.requester),
    index("tickets_incident_idx").on(table.tenantId, table.incidentId),
    index("tickets_subject_idx")
      .on(table.tenantId, table.subjectId)
      .where(sql`${table.subjectId} is not null`),
    index("tickets_search_idx").using("gin", sql`system.search_vector(${ticketSearchText(table)})`),
    check("tickets_title_check", sql`${table.title} ~ '[^[:space:]]'`),
    check(
      "tickets_resolved_check",
      sql`(${table.status} in ('open', 'in_progress', 'waiting') and ${table.resolvedAt} is null) or
      (${table.status} in ('resolved', 'closed') and ${table.resolvedAt} is not null)`,
    ),
    check(
      "tickets_subject_check",
      sql`(${table.subjectType} is null) = (${table.subjectId} is null)`,
    ),
    check("tickets_tier_check", sql`${table.tier} between 1 and 3`),
    check(
      "tickets_impact_urgency_check",
      sql`(${table.impact} is null) = (${table.urgency} is null)`,
    ),
    // An approval is decided in Approvals and never becomes a ticket.
    check(
      "tickets_subject_not_approval_check",
      sql`${table.subjectType} is null or ${table.subjectType} !~ '^approvals[.]'`,
    ),
    foreignKey({
      columns: [table.tenantId, table.incidentId],
      foreignColumns: [incidents.tenantId, incidents.id],
      name: "tickets_incident_fkey",
    }),
  ],
)

/** What happened to a ticket, one row per change; the database refuses to edit it (ADR-0190). */
export const ticketEvents = helpdeskSchema.table(
  "ticket_events",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    ticketId: uuid("ticket_id").notNull(),
    kind: ticketEventKind("kind").notNull(),
    actor: text("actor").notNull(),
    // The ticket as the change left it.
    status: ticketStatus("status").notNull(),
    assignee: text("assignee"),
    tier: smallint("tier").notNull().default(1),
    note: text("note"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("ticket_events_ticket_idx").on(table.tenantId, table.ticketId, table.occurredAt),
    foreignKey({
      columns: [table.tenantId, table.ticketId],
      foreignColumns: [tickets.tenantId, tickets.id],
      name: "ticket_events_ticket_fkey",
    }),
  ],
)

/** What the requester and the agents wrote to each other; never edited (ADR-0198). */
export const ticketMessages = helpdeskSchema.table(
  "ticket_messages",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    ticketId: uuid("ticket_id").notNull(),
    author: text("author").notNull(),
    toRequester: boolean("to_requester").notNull(),
    body: text("body").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("ticket_messages_tenant_id_id_key").on(table.tenantId, table.id),
    index("ticket_messages_ticket_idx").on(table.tenantId, table.ticketId, table.sentAt),
    check("ticket_messages_body_check", sql`${table.body} ~ '[^[:space:]]'`),
    foreignKey({
      columns: [table.tenantId, table.ticketId],
      foreignColumns: [tickets.tenantId, tickets.id],
      name: "ticket_messages_ticket_fkey",
    }),
  ],
)

export const clockMetric = helpdeskSchema.enum("clock_metric", ["first_response", "resolution"])

export const targetSource = helpdeskSchema.enum("target_source", [
  "agreement",
  "category",
  "priority",
  "default",
])

/** What a legal entity promises for a priority, and for a category when it promises more (ADR-0198). */
export const serviceTargets = helpdeskSchema.table(
  "service_targets",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    category: text("category"),
    priority: ticketPriority("priority").notNull(),
    firstResponseMinutes: integer("first_response_minutes"),
    resolutionMinutes: integer("resolution_minutes").notNull(),
    setBy: text("set_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("service_targets_promise_key")
      .on(table.tenantId, table.legalEntityId, table.category, table.priority)
      .nullsNotDistinct(),
    check(
      "service_targets_minutes_check",
      sql`${table.resolutionMinutes} > 0 and (${table.firstResponseMinutes} is null or ${table.firstResponseMinutes} > 0)`,
    ),
  ],
)

export const allowancePeriod = helpdeskSchema.enum("allowance_period", ["month", "agreement"])

/**
 * What a legal entity promised one customer for a period (ADR-0198 decision 5). The terms are never
 * edited; only its last day can be made earlier, once. The migration refuses two that overlap.
 */
export const serviceAgreements = helpdeskSchema.table(
  "service_agreements",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    customerId: uuid("customer_id").notNull(),
    reference: text("reference").notNull(),
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    endsOn: date("ends_on", { mode: "string" }),
    /** Hours of its own; null for those of the legal entity. */
    hours: jsonb("hours"),
    /** Working time that the price includes, each month or once; null when it says nothing (ADR-0232). */
    allowanceMinutes: integer("allowance_minutes"),
    allowancePer: allowancePeriod("allowance_per"),
    signedBy: text("signed_by").notNull(),
    endedBy: text("ended_by"),
    endReason: text("end_reason"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("service_agreements_tenant_id_id_key").on(table.tenantId, table.id),
    check(
      "service_agreements_allowance_check",
      sql`(${table.allowanceMinutes} is null) = (${table.allowancePer} is null) and
      (${table.allowanceMinutes} is null or ${table.allowanceMinutes} > 0)`,
    ),
    check("service_agreements_reference_check", sql`${table.reference} ~ '[^[:space:]]'`),
    check("service_agreements_period_check", sql`${table.endsOn} >= ${table.startsOn}`),
    check(
      "service_agreements_ended_check",
      sql`(${table.endedBy} is null) = (${table.endReason} is null) and
      (${table.endedBy} is null or ${table.endsOn} is not null)`,
    ),
  ],
)

/** The promises of an agreement, by priority and, when it promises more, by category. */
export const serviceAgreementTargets = helpdeskSchema.table(
  "service_agreement_targets",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    agreementId: uuid("agreement_id").notNull(),
    category: text("category"),
    priority: ticketPriority("priority").notNull(),
    firstResponseMinutes: integer("first_response_minutes"),
    resolutionMinutes: integer("resolution_minutes").notNull(),
  },
  (table) => [
    unique("service_agreement_targets_promise_key")
      .on(table.tenantId, table.agreementId, table.category, table.priority)
      .nullsNotDistinct(),
    check(
      "service_agreement_targets_minutes_check",
      sql`${table.resolutionMinutes} > 0 and (${table.firstResponseMinutes} is null or ${table.firstResponseMinutes} > 0)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.agreementId],
      foreignColumns: [serviceAgreements.tenantId, serviceAgreements.id],
      name: "service_agreement_targets_agreement_fkey",
    }),
  ],
)

/** A clock of a ticket: what was promised, by which hours, and when it ended (ADR-0198). */
export const ticketClocks = helpdeskSchema.table(
  "ticket_clocks",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    ticketId: uuid("ticket_id").notNull(),
    metric: clockMetric("metric").notNull(),
    /** 1, and one more each time the ticket reopens. */
    cycle: smallint("cycle").notNull(),
    /** Null when nothing was promised: the clock still measures. */
    targetMinutes: integer("target_minutes"),
    targetSource: targetSource("target_source").notNull(),
    /** The agreement the target comes from. */
    agreementId: uuid("agreement_id"),
    /** Since when the target counts; a shorter one is not breached before it was given. */
    targetSince: timestamp("target_since", { withTimezone: true }).notNull(),
    /** The hours the clock started with, complete, so later ones do not change it. */
    hours: jsonb("hours").notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** A breach under an earlier target; it stays when the target changes. */
    breachedAt: timestamp("breached_at", { withTimezone: true }),
  },
  (table) => [
    unique("ticket_clocks_tenant_id_id_key").on(table.tenantId, table.id),
    unique("ticket_clocks_cycle_key").on(table.tenantId, table.ticketId, table.metric, table.cycle),
    check("ticket_clocks_target_check", sql`${table.targetMinutes} > 0`),
    check(
      "ticket_clocks_agreement_check",
      sql`(${table.targetSource}::text = 'agreement') = (${table.agreementId} is not null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.agreementId],
      foreignColumns: [serviceAgreements.tenantId, serviceAgreements.id],
      name: "ticket_clocks_agreement_fkey",
    }),
    index("ticket_clocks_finished_idx").on(table.tenantId, table.finishedAt),
    foreignKey({
      columns: [table.tenantId, table.ticketId],
      foreignColumns: [tickets.tenantId, tickets.id],
      name: "ticket_clocks_ticket_fkey",
    }),
  ],
)

export const segmentMode = helpdeskSchema.enum("segment_mode", ["running", "paused"])

export const segmentCause = helpdeskSchema.enum("segment_cause", [
  "started",
  "asked",
  "answered",
  "review_due",
  "resumed",
  "reprioritized",
])

/** A stretch of a clock that runs or stands still, and why; only its end is ever filled in. */
export const clockSegments = helpdeskSchema.table(
  "clock_segments",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    clockId: uuid("clock_id").notNull(),
    position: smallint("position").notNull(),
    mode: segmentMode("mode").notNull(),
    cause: segmentCause("cause").notNull(),
    actor: text("actor").notNull(),
    note: text("note"),
    /** The message that asked the requester, or their answer. */
    messageId: uuid("message_id"),
    /** When a pause ends by itself. */
    reviewAt: timestamp("review_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    unique("clock_segments_position_key").on(table.tenantId, table.clockId, table.position),
    uniqueIndex("clock_segments_open_key")
      .on(table.tenantId, table.clockId)
      .where(sql`${table.endedAt} is null`),
    check("clock_segments_order_check", sql`${table.endedAt} >= ${table.startedAt}`),
    // A clock stands still only with a message to the requester and a time to look again.
    check(
      "clock_segments_evidence_check",
      sql`${table.mode} = 'running' or
      (${table.messageId} is not null and ${table.reviewAt} is not null and ${table.note} is not null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.clockId],
      foreignColumns: [ticketClocks.tenantId, ticketClocks.id],
      name: "clock_segments_clock_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.messageId],
      foreignColumns: [ticketMessages.tenantId, ticketMessages.id],
      name: "clock_segments_message_fkey",
    }),
  ],
)

/** Tickets one agent hands to the next at the end of a shift (ADR-0190). */
export const shiftHandovers = helpdeskSchema.table(
  "shift_handovers",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    sender: text("sender").notNull(),
    recipient: text("recipient").notNull(),
    status: handoverStatus("status").notNull().default("sent"),
    // Why it was returned.
    reason: text("reason"),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (table) => [
    unique("shift_handovers_tenant_id_id_key").on(table.tenantId, table.id),
    index("shift_handovers_recipient_idx").on(table.tenantId, table.recipient, table.sentAt),
    index("shift_handovers_sender_idx").on(table.tenantId, table.sender, table.sentAt),
    check("shift_handovers_people_check", sql`${table.sender} <> ${table.recipient}`),
    check(
      "shift_handovers_decided_check",
      sql`(${table.status} = 'sent') = (${table.decidedAt} is null)`,
    ),
    check(
      "shift_handovers_reason_check",
      sql`(${table.status} = 'returned') = (${table.reason} is not null)`,
    ),
  ],
)

export const shiftHandoverTickets = helpdeskSchema.table(
  "shift_handover_tickets",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    handoverId: uuid("handover_id").notNull(),
    ticketId: uuid("ticket_id").notNull(),
    note: text("note").notNull(),
    // True until the recipient answers; a ticket waits in one handover at a time.
    waiting: boolean("waiting").notNull().default(true),
  },
  (table) => [
    unique("shift_handover_tickets_handover_ticket_key").on(
      table.tenantId,
      table.handoverId,
      table.ticketId,
    ),
    uniqueIndex("shift_handover_tickets_open_key")
      .on(table.tenantId, table.ticketId)
      .where(sql`${table.waiting}`),
    foreignKey({
      columns: [table.tenantId, table.handoverId],
      foreignColumns: [shiftHandovers.tenantId, shiftHandovers.id],
      name: "shift_handover_tickets_handover_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.ticketId],
      foreignColumns: [tickets.tenantId, tickets.id],
      name: "shift_handover_tickets_ticket_fkey",
    }),
  ],
)

/**
 * Time one person worked on a ticket (ADR-0232). The database lets a row be withdrawn once and refuses
 * every other change.
 */
export const timeEntries = helpdeskSchema.table(
  "time_entries",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    ticketId: uuid("ticket_id").notNull(),
    worker: text("worker").notNull(),
    workedOn: date("worked_on", { mode: "string" }).notNull(),
    minutes: integer("minutes").notNull(),
    note: text("note").notNull(),
    /** Why the customer does not use up time for it; null when they do. */
    freeBecause: text("free_because"),
    createdAt: createdAt(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    withdrawnBy: text("withdrawn_by"),
    withdrawnBecause: text("withdrawn_because"),
  },
  (table) => [
    index("time_entries_ticket_idx").on(table.tenantId, table.ticketId, table.workedOn),
    check("time_entries_minutes_check", sql`${table.minutes} between 1 and 1440`),
    check("time_entries_note_check", sql`${table.note} ~ '[^[:space:]]'`),
    check("time_entries_free_check", sql`${table.freeBecause} ~ '[^[:space:]]'`),
    check(
      "time_entries_withdrawn_check",
      sql`num_nonnulls(${table.withdrawnAt}, ${table.withdrawnBy}, ${table.withdrawnBecause}) in (0, 3) and
      (${table.withdrawnBecause} is null or ${table.withdrawnBecause} ~ '[^[:space:]]')`,
    ),
    foreignKey({
      columns: [table.tenantId, table.ticketId],
      foreignColumns: [tickets.tenantId, tickets.id],
      name: "time_entries_ticket_fkey",
    }),
  ],
)

/**
 * The customer returns opened from a ticket (ADR-0286). Sales owns a return; the row keeps its id and the
 * number, which never change, and nothing of its state.
 */
export const ticketReturns = helpdeskSchema.table(
  "ticket_returns",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    ticketId: uuid("ticket_id").notNull(),
    returnId: uuid("return_id").notNull(),
    number: text("number").notNull(),
    openedBy: text("opened_by").notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    // A return comes from one ticket.
    unique("ticket_returns_return_key").on(table.tenantId, table.returnId),
    index("ticket_returns_ticket_idx").on(table.tenantId, table.ticketId, table.openedAt),
    foreignKey({
      columns: [table.tenantId, table.ticketId],
      foreignColumns: [tickets.tenantId, tickets.id],
      name: "ticket_returns_ticket_fkey",
    }),
  ],
)
