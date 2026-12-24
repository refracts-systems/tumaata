import { sql } from "drizzle-orm"
import {
  boolean,
  check,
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
    // A document the work is about, for context; never an approval (ADR-0132).
    subjectType: text("subject_type"),
    subjectId: uuid("subject_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("tickets_tenant_id_id_key").on(table.tenantId, table.id),
    unique("tickets_legal_entity_number_key").on(table.tenantId, table.legalEntityId, table.number),
    index("tickets_queue_idx")
      .on(table.tenantId, table.dueAt)
      .where(sql`${table.status} in ('open', 'in_progress', 'waiting')`),
    index("tickets_requester_idx").on(table.tenantId, table.requester),
    index("tickets_incident_idx").on(table.tenantId, table.incidentId),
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
