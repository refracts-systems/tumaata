import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  foreignKey,
  index,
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
    // When the SLA runs out, counted in working days from creation (ADR-0132).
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
