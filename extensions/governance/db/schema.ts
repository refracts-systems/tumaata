import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  check,
  foreignKey,
  index,
  pgSchema,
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

const instant = (name: string) => timestamp(name, { withTimezone: true })
const written = (column: AnyPgColumn) => sql`${column} ~ '[^[:space:]]'`

export const governanceSchema = pgSchema("governance")

export const decisionStatus = governanceSchema.enum("decision_status", [
  "requested",
  "approved",
  "rejected",
  "withdrawn",
])

export const readTarget = governanceSchema.enum("read_target", ["note", "decision", "read_log"])

export const readOutcome = governanceSchema.enum("read_outcome", ["read", "denied"])

/** What a search reads of a decision; the expression of its index. */
export const decisionSearchText = (table: {
  readonly number: AnyPgColumn
  readonly title: AnyPgColumn
}) => sql`(${table.number} || ' ' || ${table.title})`

/** What the directors were asked and what they answered; fixed once decided (ADR-0134). */
export const decisionRecords = governanceSchema.table(
  "decision_records",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    number: text("number").notNull(),
    title: text("title").notNull(),
    request: text("request").notNull(),
    reason: text("reason").notNull(),
    ifApproved: text("if_approved").notNull(),
    ifRejected: text("if_rejected").notNull(),
    status: decisionStatus("status").notNull().default("requested"),
    requestedBy: text("requested_by").notNull(),
    requestedAt: instant("requested_at").defaultNow().notNull(),
    // Who decided it, or withdrew it.
    closedBy: text("closed_by"),
    closedAt: instant("closed_at"),
    supersedesId: uuid("supersedes_id"),
  },
  (table) => [
    unique("decision_records_tenant_id_id_key").on(table.tenantId, table.id),
    unique("decision_records_number_key").on(table.tenantId, table.legalEntityId, table.number),
    index("decision_records_status_idx").on(table.tenantId, table.status, table.requestedAt),
    index("decision_records_search_idx").using(
      "gin",
      sql`system.search_vector(${decisionSearchText(table)})`,
    ),
    check("decision_records_title_check", written(table.title)),
    check("decision_records_request_check", written(table.request)),
    check("decision_records_reason_check", written(table.reason)),
    check("decision_records_if_approved_check", written(table.ifApproved)),
    check("decision_records_if_rejected_check", written(table.ifRejected)),
    check(
      "decision_records_closed_check",
      sql`(${table.status} = 'requested') = (${table.closedAt} is null) and
      (${table.closedAt} is null) = (${table.closedBy} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.supersedesId],
      foreignColumns: [table.tenantId, table.id],
      name: "decision_records_supersedes_fkey",
    }),
  ],
)

/** A note that only the people on its list may read (ADR-0134). */
export const restrictedNotes = governanceSchema.table(
  "restricted_notes",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    author: text("author").notNull(),
    subjectType: text("subject_type"),
    subjectId: uuid("subject_id"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    unique("restricted_notes_tenant_id_id_key").on(table.tenantId, table.id),
    check("restricted_notes_title_check", written(table.title)),
    check("restricted_notes_body_check", written(table.body)),
    check(
      "restricted_notes_subject_check",
      sql`(${table.subjectType} is null) = (${table.subjectId} is null)`,
    ),
  ],
)

/** Who is or was on a note's list. Taking someone off closes the row and keeps it. */
export const noteReaders = governanceSchema.table(
  "note_readers",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    noteId: uuid("note_id").notNull(),
    userAccountId: text("user_account_id").notNull(),
    addedBy: text("added_by").notNull(),
    addedAt: instant("added_at").defaultNow().notNull(),
    removedBy: text("removed_by"),
    removedAt: instant("removed_at"),
  },
  (table) => [
    uniqueIndex("note_readers_current_key")
      .on(table.tenantId, table.noteId, table.userAccountId)
      .where(sql`${table.removedAt} is null`),
    index("note_readers_user_idx")
      .on(table.tenantId, table.userAccountId)
      .where(sql`${table.removedAt} is null`),
    check(
      "note_readers_removed_check",
      sql`(${table.removedAt} is null) = (${table.removedBy} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.noteId],
      foreignColumns: [restrictedNotes.tenantId, restrictedNotes.id],
      name: "note_readers_note_fkey",
    }),
  ],
)

/** Every attempt to open a note, a decision, or this log. */
export const readLog = governanceSchema.table(
  "read_log",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    reader: text("reader").notNull(),
    target: readTarget("target").notNull(),
    // Null when the log itself was read.
    targetId: uuid("target_id"),
    outcome: readOutcome("outcome").notNull(),
    occurredAt: instant("occurred_at").defaultNow().notNull(),
  },
  (table) => [
    index("read_log_tenant_idx").on(table.tenantId, table.occurredAt),
    index("read_log_target_idx").on(table.tenantId, table.targetId, table.occurredAt),
    check(
      "read_log_target_check",
      sql`(${table.target} = 'read_log') = (${table.targetId} is null)`,
    ),
  ],
)
