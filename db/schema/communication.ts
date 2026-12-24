import { sql } from "drizzle-orm"
import {
  boolean,
  bigint,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgSchema,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"

import { tenants } from "./auth.ts"
import { createdAt, id, json, updatedAt } from "./common.ts"
import { legalEntities, parties } from "./party.ts"

export const communicationSchema = pgSchema("communication")

/** Frozen invoice email preview; Billing remains the owner of the attached PDF. */
export const invoiceMessages = communicationSchema.table(
  "invoice_messages",
  {
    id: id(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    invoiceId: uuid("invoice_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestedBy: text("requested_by").notNull(),
    documentArtifactId: uuid("document_artifact_id").notNull(),
    documentHash: text("document_hash").notNull(),
    snapshot: json("snapshot").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("invoice_messages_tenant_id_id_key").on(table.tenantId, table.id),
    unique("invoice_messages_request_key").on(table.tenantId, table.idempotencyKey),
    check(
      "invoice_messages_key_check",
      sql`${table.idempotencyKey} ~ '[^[:space:]]' and char_length(${table.idempotencyKey}) <= 256 and
      ${table.requestedBy} ~ '[^[:space:]]' and char_length(${table.requestedBy}) <= 256`,
    ),
    check("invoice_messages_document_hash_check", sql`${table.documentHash} ~ '^[0-9a-f]{64}$'`),
    check(
      "invoice_messages_snapshot_check",
      sql`(jsonb_typeof(${table.snapshot}) = 'object' and
      octet_length(${table.snapshot}::text) <= 262144 and
      ${table.snapshot}->'intent'->>'communicationId' = ${table.id}::text and
      ${table.snapshot}->'intent'->>'tenantId' = ${table.tenantId}::text and
      ${table.snapshot}->'intent'->>'intentType' = 'invoice-issued' and
      ${table.snapshot}->'intent'->>'idempotencyKey' = ${table.idempotencyKey} and
      ${table.snapshot}->'intent'->'subject'->>'owner' = 'billing' and
      ${table.snapshot}->'intent'->'subject'->>'type' = 'customer_invoice' and
      ${table.snapshot}->'intent'->'subject'->>'id' = ${table.invoiceId}::text and
      ${table.snapshot}->'intent'->'sourceEvent' = 'null'::jsonb and
      ${table.snapshot}->'artifact'->>'tenantId' = ${table.tenantId}::text and
      ${table.snapshot}->'artifact'->>'communicationId' = ${table.id}::text and
      ${table.snapshot}->'preparedEmail'->>'communicationId' = ${table.id}::text and
      ${table.snapshot}->'preparedEmail'->>'artifactId' = ${table.snapshot}->'artifact'->>'artifactId' and
      ${table.snapshot}->'preparedEmail'->'attachments'->0->>'documentArtifactId' = ${table.documentArtifactId}::text) is true`,
    ),
    check(
      "invoice_messages_content_check",
      sql`(jsonb_typeof(${table.snapshot}->'preparedEmail'->'attachments') = 'array' and
      case when jsonb_typeof(${table.snapshot}->'preparedEmail'->'attachments') = 'array'
        then jsonb_array_length(${table.snapshot}->'preparedEmail'->'attachments') = 1
        else false end and
      ${table.snapshot}->'preparedEmail'->'attachments' = ${table.snapshot}->'artifact'->'attachments' and
      ${table.snapshot}->'preparedEmail'->'to' = ${table.snapshot}->'recipients'->'to' and
      ${table.snapshot}->'preparedEmail'->'cc' = ${table.snapshot}->'recipients'->'cc' and
      ${table.snapshot}->'preparedEmail'->'bcc' = ${table.snapshot}->'recipients'->'bcc' and
      ${table.snapshot}->'recipients'->'audience' = ${table.snapshot}->'intent'->'audience' and
      ${table.snapshot}->'preparedEmail'->>'subject' = ${table.snapshot}->'artifact'->>'subject' and
      ${table.snapshot}->'preparedEmail'->>'html' = ${table.snapshot}->'artifact'->>'html' and
      ${table.snapshot}->'preparedEmail'->>'text' = ${table.snapshot}->'artifact'->>'text' and
      ${table.snapshot}->'artifact'->>'htmlHash' = encode(sha256(convert_to(${table.snapshot}->'artifact'->>'html', 'UTF8')), 'hex') and
      ${table.snapshot}->'artifact'->>'textHash' = encode(sha256(convert_to(${table.snapshot}->'artifact'->>'text', 'UTF8')), 'hex')) is true`,
    ),
  ],
)

/** One initial delivery per invoice artifact and resolved recipient. */
export const invoiceDeliveries = communicationSchema.table(
  "invoice_deliveries",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    communicationId: uuid("communication_id").notNull(),
    documentArtifactId: uuid("document_artifact_id").notNull(),
    recipientHash: text("recipient_hash").notNull(),
    jobId: uuid("job_id").notNull(),
    requestedBy: text("requested_by").notNull(),
    status: text("status").notNull().default("queued"),
    attemptId: uuid("attempt_id"),
    smtpMessageId: text("smtp_message_id"),
    attemptGeneration: bigint("attempt_generation", { mode: "string" }).notNull().default("0"),
    leaseGeneration: bigint("lease_generation", { mode: "string" }).notNull().default("0"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    unique("invoice_deliveries_tenant_id_id_key").on(table.tenantId, table.id),
    unique("invoice_deliveries_attempt_identity_key").on(table.tenantId, table.id, table.attemptId),
    unique("invoice_deliveries_communication_key").on(table.tenantId, table.communicationId),
    unique("invoice_deliveries_document_recipient_key").on(
      table.tenantId,
      table.documentArtifactId,
      table.recipientHash,
    ),
    unique("invoice_deliveries_job_key").on(table.tenantId, table.jobId),
    index("invoice_deliveries_recovery_queue_idx").on(table.tenantId, table.status, table.id),
    foreignKey({
      columns: [table.tenantId, table.communicationId],
      foreignColumns: [invoiceMessages.tenantId, invoiceMessages.id],
      name: "invoice_deliveries_message_fkey",
    }),
    check(
      "invoice_deliveries_recipient_hash_check",
      sql`${table.recipientHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "invoice_deliveries_requester_check",
      sql`${table.requestedBy} ~ '[^[:space:]]' and char_length(${table.requestedBy}) <= 256`,
    ),
    check(
      "invoice_deliveries_state_check",
      sql`(${table.status} = 'queued' and ${table.attemptId} is null and ${table.startedAt} is null and ${table.attemptGeneration} = 0 and ${table.leaseGeneration} = 0) or
      (${table.status} in ('sending', 'reconciling', 'accepted', 'failed') and ${table.attemptId} is not null and ${table.startedAt} is not null and ${table.attemptGeneration} > 0 and ${table.leaseGeneration} >= ${table.attemptGeneration})`,
    ),
    check(
      "invoice_deliveries_message_id_check",
      sql`${table.smtpMessageId} is null or (${table.attemptId} is not null and ${table.smtpMessageId} ~ ('^<' || ${table.attemptId}::text || '@[a-z0-9.-]+>$'))`,
    ),
  ],
)

/** One authorized resume per exhausted preflight generation. */
export const invoicePreflightResumes = communicationSchema.table(
  "invoice_preflight_resumes",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    deliveryId: uuid("delivery_id").notNull(),
    jobGeneration: bigint("job_generation", { mode: "string" }).notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    actorId: text("actor_id").notNull(),
    sessionId: text("session_id").notNull(),
    reason: text("reason").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.deliveryId],
      foreignColumns: [invoiceDeliveries.tenantId, invoiceDeliveries.id],
      name: "invoice_preflight_resumes_delivery_fkey",
    }),
    unique("invoice_preflight_resumes_request_key").on(table.tenantId, table.idempotencyKey),
    unique("invoice_preflight_resumes_generation_key").on(
      table.tenantId,
      table.deliveryId,
      table.jobGeneration,
    ),
    check("invoice_preflight_resumes_generation_check", sql`${table.jobGeneration} > 0`),
    check(
      "invoice_preflight_resumes_text_check",
      sql`${table.idempotencyKey} ~ '[^[:space:]]' and char_length(${table.idempotencyKey}) <= 256 and
      ${table.actorId} ~ '[^[:space:]]' and char_length(${table.actorId}) <= 256 and
      ${table.sessionId} ~ '[^[:space:]]' and char_length(${table.sessionId}) <= 256 and
      ${table.reason} ~ '[^[:space:]]' and char_length(${table.reason}) <= 1000`,
    ),
  ],
)

/** Operator-reported observations are evidence of review, not verified provider facts. */
export const invoiceRecoveryObservations = communicationSchema.table(
  "invoice_recovery_observations",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    deliveryId: uuid("delivery_id").notNull(),
    attemptId: uuid("attempt_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    observerId: text("observer_id").notNull(),
    sessionId: text("session_id").notNull(),
    observation: text("observation").notNull(),
    referenceId: uuid("reference_id"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("invoice_recovery_observations_request_key").on(table.tenantId, table.idempotencyKey),
    index("invoice_recovery_observations_delivery_idx").on(
      table.tenantId,
      table.deliveryId,
      table.id,
    ),
    foreignKey({
      columns: [table.tenantId, table.deliveryId, table.attemptId],
      foreignColumns: [
        invoiceDeliveries.tenantId,
        invoiceDeliveries.id,
        invoiceDeliveries.attemptId,
      ],
      name: "invoice_recovery_observations_attempt_fkey",
    }),
    check(
      "invoice_recovery_observations_identity_check",
      sql`${table.idempotencyKey} ~ '[^[:space:]]' and char_length(${table.idempotencyKey}) <= 256 and
      ${table.observerId} ~ '[^[:space:]]' and char_length(${table.observerId}) <= 256 and
      ${table.sessionId} ~ '[^[:space:]]' and char_length(${table.sessionId}) <= 256`,
    ),
    check(
      "invoice_recovery_observations_value_check",
      sql`(${table.observation} = 'inconclusive' or
        (${table.observation} in ('provider_accepted_reported', 'provider_not_accepted_reported', 'sender_stopped_reported') and ${table.referenceId} is not null))`,
    ),
  ],
)

/** Every delivery attempt of a communication, appended and never changed (ADR-0138). */
export const deliveryAttempts = communicationSchema.table(
  "delivery_attempts",
  {
    attemptId: uuid("attempt_id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    communicationId: uuid("communication_id").notNull(),
    attemptNumber: integer("attempt_number").notNull(),
    providerId: text("provider_id").notNull(),
    status: text("status").notNull(),
    providerMessageId: text("provider_message_id"),
    smtpMessageId: text("smtp_message_id"),
    providerEvidenceId: uuid("provider_evidence_id"),
    failureCode: text("failure_code"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    unique("delivery_attempts_number_key").on(
      table.tenantId,
      table.communicationId,
      table.attemptNumber,
    ),
    check("delivery_attempts_number_check", sql`${table.attemptNumber} > 0`),
    check(
      "delivery_attempts_message_id_check",
      sql`${table.smtpMessageId} is null or ${table.smtpMessageId} ~ ('^<' || ${table.attemptId}::text || '@[a-z0-9.-]+>$')`,
    ),
    check(
      "delivery_attempts_status_check",
      sql`${table.status} in ('planned', 'sending', 'accepted', 'delivered', 'bounced', 'rejected', 'complained', 'failed', 'unknown')`,
    ),
  ],
)

/** One e-mail per escalation level and recipient of a situation, frozen when it is queued. */
export const escalationMessages = communicationSchema.table(
  "escalation_messages",
  {
    id: id(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    eventId: uuid("event_id").notNull(),
    situationId: uuid("situation_id").notNull(),
    escalationLevel: integer("escalation_level").notNull(),
    recipientId: text("recipient_id").notNull(),
    /** The identity address when the message was queued; null only when the recipient is skipped. */
    recipientAddress: text("recipient_address"),
    artifactId: uuid("artifact_id").notNull(),
    subject: text("subject").notNull(),
    html: text("html").notNull(),
    text: text("text").notNull(),
    escalatedAt: timestamp("escalated_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    /** Why the message was skipped, failed, or waits for reconciliation. */
    reason: text("reason"),
    attemptCount: integer("attempt_count").notNull().default(0),
    attemptId: uuid("attempt_id"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    unique("escalation_messages_tenant_key").on(table.tenantId, table.id),
    unique("escalation_messages_recipient_key").on(
      table.tenantId,
      table.situationId,
      table.escalationLevel,
      table.recipientId,
    ),
    index("escalation_messages_status_idx").on(table.tenantId, table.status, table.id),
    check("escalation_messages_level_check", sql`${table.escalationLevel} in (1, 2)`),
    check("escalation_messages_recipient_check", sql`${table.recipientId} ~ '[^[:space:]]'`),
    check(
      "escalation_messages_content_check",
      sql`${table.subject} ~ '[^[:space:]]' and ${table.html} ~ '[^[:space:]]' and ${table.text} ~ '[^[:space:]]'`,
    ),
    check("escalation_messages_attempt_count_check", sql`${table.attemptCount} between 0 and 5`),
    check(
      "escalation_messages_status_check",
      sql`${table.status} in ('queued', 'sending', 'accepted', 'skipped', 'failed', 'reconciling')`,
    ),
    check(
      "escalation_messages_address_check",
      sql`(${table.status} = 'skipped') = (${table.recipientAddress} is null)`,
    ),
    check(
      "escalation_messages_reason_check",
      sql`(${table.status} in ('skipped', 'failed', 'reconciling')) = (${table.reason} is not null)`,
    ),
    check(
      "escalation_messages_attempt_check",
      sql`(${table.attemptCount} = 0) = (${table.attemptId} is null) and
      (${table.attemptId} is null) = (${table.startedAt} is null) and
      (${table.status} not in ('sending', 'accepted', 'reconciling') or ${table.attemptCount} > 0)`,
    ),
  ],
)

/** A purchase order sent to a contact of its supplier, frozen as it was reviewed (ADR-0189). */
export const purchaseOrderMessages = communicationSchema.table(
  "purchase_order_messages",
  {
    /** Chosen by the client, so a retried request sends once. */
    id: uuid("id").notNull(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    purchaseOrderId: uuid("purchase_order_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    recipientAddress: text("recipient_address").notNull(),
    artifactId: uuid("artifact_id").notNull(),
    subject: text("subject").notNull(),
    html: text("html").notNull(),
    text: text("text").notNull(),
    /** Names what the person reviewed. */
    contentHash: text("content_hash").notNull(),
    /** The unconfirmed message this one repeats, and why a person accepted that. */
    resendOf: uuid("resend_of"),
    resendReason: text("resend_reason"),
    requestedBy: text("requested_by").notNull(),
    status: text("status").notNull(),
    /** Why the message failed or waits for a person. */
    reason: text("reason"),
    attemptCount: integer("attempt_count").notNull().default(0),
    attemptId: uuid("attempt_id"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ name: "purchase_order_messages_pkey", columns: [table.tenantId, table.id] }),
    unique("purchase_order_messages_resend_key").on(table.tenantId, table.resendOf),
    foreignKey({
      columns: [table.tenantId, table.resendOf],
      foreignColumns: [table.tenantId, table.id],
      name: "purchase_order_messages_resend_fkey",
    }),
    check(
      "purchase_order_messages_resend_check",
      sql`(${table.resendOf} is null) = (${table.resendReason} is null) and
      (${table.resendReason} is null or ${table.resendReason} ~ '[^[:space:]]')`,
    ),
    index("purchase_order_messages_order_idx").on(table.tenantId, table.purchaseOrderId, table.id),
    uniqueIndex("purchase_order_messages_in_progress_key")
      .on(table.tenantId, table.purchaseOrderId, table.recipientAddress)
      .where(sql`${table.status} in ('queued', 'sending')`),
    check(
      "purchase_order_messages_content_check",
      sql`${table.recipientAddress} ~ '^[^[:space:]@]+@[^[:space:]@]+$' and
      ${table.subject} ~ '[^[:space:]]' and ${table.html} ~ '[^[:space:]]' and
      ${table.text} ~ '[^[:space:]]' and ${table.contentHash} ~ '^[0-9a-f]{64}$' and
      ${table.requestedBy} ~ '[^[:space:]]'`,
    ),
    check(
      "purchase_order_messages_attempt_count_check",
      sql`${table.attemptCount} between 0 and 5`,
    ),
    check(
      "purchase_order_messages_status_check",
      sql`${table.status} in ('queued', 'sending', 'accepted', 'failed', 'reconciling')`,
    ),
    check(
      "purchase_order_messages_reason_check",
      sql`(${table.status} in ('failed', 'reconciling')) = (${table.reason} is not null)`,
    ),
    check(
      "purchase_order_messages_attempt_check",
      sql`(${table.attemptCount} = 0) = (${table.attemptId} is null) and
      (${table.attemptId} is null) = (${table.startedAt} is null) and
      (${table.status} not in ('sending', 'accepted', 'reconciling') or ${table.attemptCount} > 0)`,
    ),
  ],
)

/** What an operator decided about a message that could not be sent or confirmed; one per message. */
export const escalationResolutions = communicationSchema.table(
  "escalation_resolutions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    messageId: uuid("message_id").notNull(),
    resolution: text("resolution").notNull(),
    resolvedBy: text("resolved_by").notNull(),
    sessionId: text("session_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("escalation_resolutions_message_key").on(table.tenantId, table.messageId),
    foreignKey({
      columns: [table.tenantId, table.messageId],
      foreignColumns: [escalationMessages.tenantId, escalationMessages.id],
      name: "escalation_resolutions_message_fkey",
    }),
    check(
      "escalation_resolutions_value_check",
      sql`${table.resolution} in ('delivered', 'informed', 'closed')`,
    ),
    check(
      "escalation_resolutions_actor_check",
      sql`${table.resolvedBy} ~ '[^[:space:]]' and ${table.sessionId} ~ '[^[:space:]]'`,
    ),
  ],
)

/** Whether a user wants e-mail of a kind; a user without a row wants it (ADR-0201). */
export const emailPreferences = communicationSchema.table(
  "email_preferences",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    userAccountId: text("user_account_id").notNull(),
    kind: text("kind").notNull(),
    wanted: boolean("wanted").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({
      name: "email_preferences_pkey",
      columns: [table.tenantId, table.userAccountId, table.kind],
    }),
    check("email_preferences_kind_check", sql`${table.kind} in ('situation_escalation')`),
  ],
)

/** From which severity on a kind of e-mail goes to everybody, whatever they chose. */
export const emailRequirements = communicationSchema.table(
  "email_requirements",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    kind: text("kind").notNull(),
    /** Null when every user decides alone. */
    requiredFrom: text("required_from", { enum: ["low", "medium", "high"] }),
    setBy: text("set_by").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ name: "email_requirements_pkey", columns: [table.tenantId, table.kind] }),
    check("email_requirements_kind_check", sql`${table.kind} in ('situation_escalation')`),
    check(
      "email_requirements_severity_check",
      sql`${table.requiredFrom} in ('low', 'medium', 'high')`,
    ),
  ],
)

/** When a legal entity reminds its customers (ADR-0201); without a row the default applies. */
export const reminderPolicies = communicationSchema.table(
  "reminder_policies",
  {
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    /** Days after the due date from which each level applies. */
    levelFromDays: integer("level_from_days").array().notNull(),
    intervalDays: integer("interval_days").notNull(),
    setBy: text("set_by").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({
      name: "reminder_policies_pkey",
      columns: [table.tenantId, table.legalEntityId],
    }),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "reminder_policies_legal_entity_fkey",
    }),
    check(
      "reminder_policies_value_check",
      sql`cardinality(${table.levelFromDays}) between 1 and 3 and ${table.intervalDays} between 1 and 365`,
    ),
  ],
)

/** A customer, or one invoice, that somebody does not want reminded for now. */
export const reminderHolds = communicationSchema.table(
  "reminder_holds",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    partyId: uuid("party_id").notNull(),
    /** Null when it holds everything of the customer. */
    invoiceId: uuid("invoice_id"),
    kind: text("kind").notNull(),
    /** The day reminders start again; null until somebody releases it. */
    until: date("until"),
    reason: text("reason").notNull(),
    setBy: text("set_by").notNull(),
    createdAt: createdAt(),
    releasedBy: text("released_by"),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "reminder_holds_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "reminder_holds_party_fkey",
    }),
    uniqueIndex("reminder_holds_customer_key")
      .on(table.tenantId, table.legalEntityId, table.partyId)
      .where(sql`${table.invoiceId} is null and ${table.releasedAt} is null`),
    uniqueIndex("reminder_holds_invoice_key")
      .on(table.tenantId, table.invoiceId)
      .where(sql`${table.invoiceId} is not null and ${table.releasedAt} is null`),
    check(
      "reminder_holds_kind_check",
      sql`${table.kind} in ('disputed', 'promised', 'postponed') and
      (${table.kind} <> 'promised' or ${table.until} is not null) and ${table.reason} ~ '[^[:space:]]'`,
    ),
    check(
      "reminder_holds_release_check",
      sql`(${table.releasedBy} is null) = (${table.releasedAt} is null)`,
    ),
  ],
)

/** Reminders that a person reviewed and started together. */
export const reminderRuns = communicationSchema.table(
  "reminder_runs",
  {
    /** Chosen by the client, so a retried request starts one run. */
    id: uuid("id").notNull(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    asOf: date("as_of").notNull(),
    /** Names what the person reviewed. */
    contentHash: text("content_hash").notNull(),
    startedBy: text("started_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ name: "reminder_runs_pkey", columns: [table.tenantId, table.id] }),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "reminder_runs_legal_entity_fkey",
    }),
    index("reminder_runs_legal_entity_idx").on(table.tenantId, table.legalEntityId, table.id),
  ],
)

/** One reminder to one customer. Its content is written again right before each attempt. */
export const reminderMessages = communicationSchema.table(
  "reminder_messages",
  {
    id: uuid("id").notNull(),
    tenantId: uuid("tenant_id").notNull(),
    runId: uuid("run_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    partyId: uuid("party_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    recipientAddress: text("recipient_address").notNull(),
    artifactId: uuid("artifact_id").notNull(),
    level: smallint("level"),
    /** Null until the first attempt. */
    subject: text("subject"),
    html: text("html"),
    text: text("text"),
    status: text("status").notNull(),
    /** Why it was not sent, failed, or waits for a person. */
    reason: text("reason"),
    attemptCount: integer("attempt_count").notNull().default(0),
    attemptId: uuid("attempt_id"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ name: "reminder_messages_pkey", columns: [table.tenantId, table.id] }),
    unique("reminder_messages_customer_key").on(table.tenantId, table.runId, table.partyId),
    foreignKey({
      columns: [table.tenantId, table.runId],
      foreignColumns: [reminderRuns.tenantId, reminderRuns.id],
      name: "reminder_messages_run_fkey",
    }),
    index("reminder_messages_party_idx").on(table.tenantId, table.legalEntityId, table.partyId),
    uniqueIndex("reminder_messages_in_progress_key")
      .on(table.tenantId, table.legalEntityId, table.partyId)
      .where(sql`${table.status} in ('queued', 'sending')`),
    check("reminder_messages_attempt_count_check", sql`${table.attemptCount} between 0 and 5`),
    check(
      "reminder_messages_status_check",
      sql`${table.status} in ('queued', 'sending', 'accepted', 'skipped', 'failed', 'reconciling')`,
    ),
    check(
      "reminder_messages_reason_check",
      sql`(${table.status} in ('skipped', 'failed', 'reconciling')) = (${table.reason} is not null)`,
    ),
    check(
      "reminder_messages_attempt_check",
      sql`(${table.attemptCount} = 0) = (${table.attemptId} is null) and
      (${table.attemptId} is null) = (${table.startedAt} is null) and
      (${table.status} not in ('sending', 'accepted', 'reconciling') or
        (${table.attemptCount} > 0 and num_nulls(${table.level}, ${table.subject}, ${table.html}, ${table.text}) = 0))`,
    ),
  ],
)

/** The invoices a person kept in a reminder, and what became of each. */
export const reminderItems = communicationSchema.table(
  "reminder_items",
  {
    tenantId: uuid("tenant_id").notNull(),
    messageId: uuid("message_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    /** Null when it was no longer overdue when the run started. */
    number: text("number"),
    dueDate: date("due_date"),
    /** What the message says of it; null while it is not sent or when it was left out. */
    amount: numeric("amount", { precision: 24, scale: 2 }),
    level: smallint("level"),
    leftOut: text("left_out"),
  },
  (table) => [
    primaryKey({
      name: "reminder_items_pkey",
      columns: [table.tenantId, table.messageId, table.invoiceId],
    }),
    index("reminder_items_invoice_idx").on(table.tenantId, table.invoiceId),
    foreignKey({
      columns: [table.tenantId, table.messageId],
      foreignColumns: [reminderMessages.tenantId, reminderMessages.id],
      name: "reminder_items_message_fkey",
    }),
    check(
      "reminder_items_left_out_check",
      sql`${table.leftOut} in ('held', 'too-early', 'no-longer-overdue') and ${table.amount} is null or
      ${table.leftOut} is null and (${table.amount} is null) = (${table.level} is null)`,
    ),
  ],
)
