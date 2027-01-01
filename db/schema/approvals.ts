import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"

import { tenants } from "./auth.ts"
import { teams } from "./authorization.ts"
import { createdAt, id, money, updatedAt } from "./common.ts"

/** One condition of a policy step; Approvals validates it before it is stored. */
type MeasureTest =
  | { readonly measure: string; readonly above: string; readonly upTo: string | null }
  | { readonly measure: string; readonly oneOf: ReadonlyArray<string> }

export const approvalsSchema = pgSchema("approvals")

export const approvalStatus = approvalsSchema.enum("approval_status", [
  "pending",
  "approved",
  "rejected",
  "withdrawn",
])

/** How many of the people who may decide a step have to: one of them, or all of them. */
const approvalAgreements = ["one", "all"] as const

/** Everyone who holds a capability is not a fixed list, so "all" needs a resolver. */
const agreementCheck = (table: {
  readonly agreement: AnyPgColumn
  readonly resolver: AnyPgColumn
}) =>
  sql`${table.agreement} = 'one' or (${table.agreement} = 'all' and ${table.resolver} is not null)`

/** The policy of a subject type; its steps decide who approves which amounts (ADR-0128). */
export const approvalPolicies = approvalsSchema.table(
  "approval_policies",
  {
    tenantId: uuid("tenant_id").notNull(),
    subjectType: text("subject_type").notNull(),
    // Also told when a resolver names nobody, beside who may configure the policy (ADR-0174).
    exceptionTeamId: uuid("exception_team_id"),
    exceptionTeamSetBy: text("exception_team_set_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.subjectType] }),
    check("approval_policies_subject_type_check", sql`${table.subjectType} ~ '^[a-z][a-z0-9_.]*$'`),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "approval_policies_tenant_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.exceptionTeamId],
      foreignColumns: [teams.tenantId, teams.id],
      name: "approval_policies_exception_team_fkey",
    }),
  ],
)

/**
 * One step of a policy: amounts above `above` and up to `upTo` need a holder of the capability
 * (ADR-0128) in the document's legal entity (ADR-0187). A step scope is refused, so it is always null.
 */
export const approvalPolicySteps = approvalsSchema.table(
  "approval_policy_steps",
  {
    tenantId: uuid("tenant_id").notNull(),
    subjectType: text("subject_type").notNull(),
    // The entity whose own table this step is in; null for the general table (ADR-0302).
    legalEntityId: uuid("legal_entity_id"),
    stepNumber: integer("step_number").notNull(),
    // What `above` and `upTo` are in. Null where no currency was known when they were set (ADR-0302).
    currency: text("currency"),
    // Null covers every amount (ADR-0195).
    above: numeric("above", { precision: 24, scale: 2 }),
    upTo: numeric("up_to", { precision: 24, scale: 2 }),
    // What else must hold, by measure; every one of them.
    tests: jsonb("tests").$type<ReadonlyArray<MeasureTest>>().notNull().default([]),
    approverCapability: text("approver_capability").notNull(),
    scopeLegalEntityId: uuid("scope_legal_entity_id"),
    // Narrows who may decide the step to the resolver's answer; null leaves every holder (ADR-0174).
    resolver: text("resolver"),
    // Whether one of them decides the step or everyone the resolver names must agree (ADR-0195).
    agreement: text("agreement", { enum: approvalAgreements }).notNull().default("one"),
    // How long it may wait, in working days of the document's legal entity (ADR-0218).
    withinDays: integer("within_days").notNull().default(2),
    createdAt: createdAt(),
  },
  (table) => [
    unique("approval_policy_steps_table_key")
      .on(table.tenantId, table.subjectType, table.legalEntityId, table.stepNumber)
      .nullsNotDistinct(),
    check(
      "approval_policy_steps_currency_check",
      sql`${table.currency} is null or (${table.currency} ~ '^[A-Z]{3}$' and ${table.above} is not null)`,
    ),
    check("approval_policy_steps_agreement_check", agreementCheck(table)),
    check("approval_policy_steps_within_days_check", sql`${table.withinDays} between 1 and 60`),
    check("approval_policy_steps_number_check", sql`${table.stepNumber} >= 1`),
    check("approval_policy_steps_above_check", sql`${table.above} >= 0`),
    check(
      "approval_policy_steps_range_check",
      sql`${table.upTo} is null or (${table.above} is not null and ${table.upTo} > ${table.above})`,
    ),
    foreignKey({
      columns: [table.tenantId, table.subjectType],
      foreignColumns: [approvalPolicies.tenantId, approvalPolicies.subjectType],
      name: "approval_policy_steps_policy_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * A policy version that names a resolver and waits to be used: it never changes, and it replaces the
 * steps above only when it is activated (ADR-0174). A closed draft was activated or replaced.
 */
export const approvalPolicyDrafts = approvalsSchema.table(
  "approval_policy_drafts",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    subjectType: text("subject_type").notNull(),
    /** The entity whose own table this would become; null for the general table (ADR-0302). */
    legalEntityId: uuid("legal_entity_id"),
    steps: jsonb("steps").notNull(),
    /** Null for a draft older than ADR-0277. */
    reason: text("reason"),
    reference: text("reference"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: text("closed_by"),
  },
  (table) => [
    unique("approval_policy_drafts_tenant_id_id_key").on(table.tenantId, table.id),
    uniqueIndex("approval_policy_drafts_open_key")
      .on(table.tenantId, table.subjectType)
      .where(sql`${table.closedAt} is null and ${table.legalEntityId} is null`),
    uniqueIndex("approval_policy_drafts_entity_open_key")
      .on(table.tenantId, table.subjectType, table.legalEntityId)
      .where(sql`${table.closedAt} is null and ${table.legalEntityId} is not null`),
    check(
      "approval_policy_drafts_close_check",
      sql`(${table.closedAt} is null) = (${table.closedBy} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.subjectType],
      foreignColumns: [approvalPolicies.tenantId, approvalPolicies.subjectType],
      name: "approval_policy_drafts_policy_fkey",
    }).onDelete("cascade"),
  ],
)

/** What a draft would have done with the tenant's own recent requests. Rows are only added. */
export const approvalPolicySimulations = approvalsSchema.table(
  "approval_policy_simulations",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    draftId: uuid("draft_id").notNull(),
    requests: integer("requests").notNull(),
    steps: jsonb("steps").notNull(),
    simulatedBy: text("simulated_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("approval_policy_simulations_draft_id_key").on(table.tenantId, table.draftId, table.id),
    check("approval_policy_simulations_requests_check", sql`${table.requests} >= 0`),
    foreignKey({
      columns: [table.tenantId, table.draftId],
      foreignColumns: [approvalPolicyDrafts.tenantId, approvalPolicyDrafts.id],
      name: "approval_policy_simulations_draft_fkey",
    }).onDelete("cascade"),
  ],
)

/** Who put a draft into use, relying on which simulation of that same draft. */
export const approvalPolicyActivations = approvalsSchema.table(
  "approval_policy_activations",
  {
    tenantId: uuid("tenant_id").notNull(),
    draftId: uuid("draft_id").notNull(),
    simulationId: uuid("simulation_id").notNull(),
    activatedBy: text("activated_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.draftId] }),
    foreignKey({
      columns: [table.tenantId, table.draftId, table.simulationId],
      foreignColumns: [
        approvalPolicySimulations.tenantId,
        approvalPolicySimulations.draftId,
        approvalPolicySimulations.id,
      ],
      name: "approval_policy_activations_simulation_fkey",
    }).onDelete("cascade"),
  ],
)

export const approvalRequests = approvalsSchema.table(
  "approval_requests",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: uuid("subject_id").notNull(),
    // The entity of the document. Null needs an approver with a tenant-wide grant (ADR-0187).
    legalEntityId: uuid("legal_entity_id"),
    // In the currency of the limits it was compared with (ADR-0302).
    amount: money("amount"),
    // Of `amount`; null where the owner stated none and none was known.
    currency: text("currency"),
    // What the document says, when that is in another currency, and the rate that turned it into `amount`.
    documentAmount: numeric("document_amount", { precision: 24, scale: 2 }),
    documentCurrency: text("document_currency"),
    exchangeRate: numeric("exchange_rate", { precision: 28, scale: 10 }),
    rateDate: date("rate_date", { mode: "string" }),
    // Who else took part in the document, as its owner named them; they decide nothing (ADR-0195).
    contributors: text("contributors").array().notNull().default([]),
    // The other measures the owner stated, frozen with the request (ADR-0195).
    measures: jsonb("measures").$type<Readonly<Record<string, string>>>().notNull().default({}),
    reason: text("reason").notNull(),
    status: approvalStatus("status").notNull().default("pending"),
    requestedBy: text("requested_by").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    // When the requester took it back; the subject may then be submitted again (ADR-0174).
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    // When its decision stopped counting because the document changed after it (ADR-0293).
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    // When the owner of the document first acted on the decision; it stands from then on (ADR-0276).
    actedOnAt: timestamp("acted_on_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    unique("approval_requests_tenant_id_id_key").on(table.tenantId, table.id),
    uniqueIndex("approval_requests_subject_key")
      .on(table.tenantId, table.subjectType, table.subjectId)
      .where(sql`${table.withdrawnAt} is null and ${table.supersededAt} is null`),
    check(
      "approval_requests_superseded_check",
      sql`${table.supersededAt} is null or ${table.actedOnAt} is not null`,
    ),
    check(
      "approval_requests_withdrawn_check",
      sql`(${table.status}::text = 'withdrawn') = (${table.withdrawnAt} is not null)`,
    ),
    check(
      "approval_requests_acted_on_check",
      sql`${table.actedOnAt} is null or ${table.decidedAt} is not null`,
    ),
    check("approval_requests_amount_check", sql`${table.amount} >= 0`),
    check("approval_requests_currency_check", sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      "approval_requests_conversion_check",
      sql`num_nulls(${table.documentAmount}, ${table.documentCurrency}, ${table.exchangeRate}, ${table.rateDate}) = 4 or
      (num_nulls(${table.currency}, ${table.documentAmount}, ${table.documentCurrency}, ${table.exchangeRate}, ${table.rateDate}) = 0
      and ${table.documentCurrency} ~ '^[A-Z]{3}$' and ${table.documentCurrency} <> ${table.currency}
      and ${table.documentAmount} >= 0 and ${table.exchangeRate} > 0)`,
    ),
    check(
      "approval_requests_decision_check",
      sql`(${table.status}::text in ('pending', 'withdrawn') and ${table.decidedBy} is null and ${table.decidedAt} is null) or
      (${table.status}::text in ('approved', 'rejected') and ${table.decidedBy} is not null and ${table.decidedAt} is not null)`,
    ),
    // Separation of duties: the requester never decides their own request.
    check(
      "approval_requests_separation_of_duties_check",
      sql`${table.decidedBy} is null or (${table.decidedBy} <> ${table.requestedBy} and
      ${table.decidedBy} <> all (${table.contributors}))`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "approval_requests_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * The steps of one request, copied from the policy when it was submitted, so a later policy change
 * never changes a request in flight (ADR-0128). A step is decided once, in order.
 */
export const approvalRequestSteps = approvalsSchema.table(
  "approval_request_steps",
  {
    tenantId: uuid("tenant_id").notNull(),
    requestId: uuid("request_id").notNull(),
    stepNumber: integer("step_number").notNull(),
    approverCapability: text("approver_capability").notNull(),
    scopeLegalEntityId: uuid("scope_legal_entity_id"),
    resolver: text("resolver"),
    agreement: text("agreement", { enum: approvalAgreements }).notNull().default("one"),
    withinDays: integer("within_days").notNull().default(2),
    // Set once, when its turn comes, so a later change of the calendar does not move it (ADR-0218).
    dueAt: timestamp("due_at", { withTimezone: true }),
    requestedBy: text("requested_by").notNull(),
    status: approvalStatus("status").notNull().default("pending"),
    decidedBy: text("decided_by"),
    // The delegator when the step was decided through a delegation.
    onBehalfOf: text("on_behalf_of"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionReason: text("decision_reason"),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.requestId, table.stepNumber] }),
    index("approval_request_steps_due_idx")
      .on(table.tenantId, table.dueAt)
      .where(sql`${table.decidedAt} is null`),
    check("approval_request_steps_within_days_check", sql`${table.withinDays} between 1 and 60`),
    check("approval_request_steps_number_check", sql`${table.stepNumber} >= 1`),
    check("approval_request_steps_agreement_check", agreementCheck(table)),
    check(
      "approval_request_steps_decision_check",
      sql`(${table.status}::text in ('pending', 'withdrawn') and ${table.decidedBy} is null and ${table.onBehalfOf} is null and ${table.decidedAt} is null) or
      (${table.status}::text in ('approved', 'rejected') and ${table.decidedBy} is not null and ${table.decidedAt} is not null)`,
    ),
    check(
      "approval_request_steps_reason_check",
      sql`${table.decisionReason} is null or ${table.decidedBy} is not null`,
    ),
    // Separation of duties at every step, also through a delegation.
    check(
      "approval_request_steps_separation_of_duties_check",
      sql`(${table.decidedBy} is null or ${table.decidedBy} <> ${table.requestedBy}) and
      (${table.onBehalfOf} is null or ${table.onBehalfOf} <> ${table.requestedBy})`,
    ),
    // One person decides at most one step of a request.
    uniqueIndex("approval_request_steps_decider_key")
      .on(table.tenantId, table.requestId, table.decidedBy)
      .where(sql`${table.decidedBy} is not null`),
    foreignKey({
      columns: [table.tenantId, table.requestId],
      foreignColumns: [approvalRequests.tenantId, approvalRequests.id],
      name: "approval_request_steps_request_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * Who agreed so far in a step that needs everyone it names (ADR-0195). `member` is the person the
 * agreement counts for: the one who gave it, or the delegator. Rows are added, and leave only when their
 * giver takes them back (ADR-0276).
 */
export const approvalStepAgreements = approvalsSchema.table(
  "approval_step_agreements",
  {
    tenantId: uuid("tenant_id").notNull(),
    requestId: uuid("request_id").notNull(),
    stepNumber: integer("step_number").notNull(),
    member: text("member").notNull(),
    decidedBy: text("decided_by").notNull(),
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.requestId, table.stepNumber, table.member] }),
    // One person agrees once in a request, for themselves or for one other person.
    unique("approval_step_agreements_decider_key").on(
      table.tenantId,
      table.requestId,
      table.decidedBy,
    ),
    foreignKey({
      columns: [table.tenantId, table.requestId, table.stepNumber],
      foreignColumns: [
        approvalRequestSteps.tenantId,
        approvalRequestSteps.requestId,
        approvalRequestSteps.stepNumber,
      ],
      name: "approval_step_agreements_step_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * Whom a resolver named for a step when the request was submitted, and again after each re-run; the
 * newest row counts (ADR-0174). Rows are only added.
 */
export const approvalStepResolutions = approvalsSchema.table(
  "approval_step_resolutions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    requestId: uuid("request_id").notNull(),
    stepNumber: integer("step_number").notNull(),
    resolver: text("resolver").notNull(),
    members: text("members").array().notNull(),
    resolvedBy: text("resolved_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("approval_step_resolutions_step_idx").on(
      table.tenantId,
      table.requestId,
      table.stepNumber,
    ),
    foreignKey({
      columns: [table.tenantId, table.requestId, table.stepNumber],
      foreignColumns: [
        approvalRequestSteps.tenantId,
        approvalRequestSteps.requestId,
        approvalRequestSteps.stepNumber,
      ],
      name: "approval_step_resolutions_step_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * One capability handed to another user for a range of days (ADR-0128). Rows are created and
 * revoked, never edited otherwise or deleted.
 */
export const approvalDelegations = approvalsSchema.table(
  "approval_delegations",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    delegator: text("delegator").notNull(),
    delegate: text("delegate").notNull(),
    capability: text("capability").notNull(),
    validFrom: date("valid_from", { mode: "string" }).notNull(),
    validTo: date("valid_to", { mode: "string" }).notNull(),
    reason: text("reason").notNull(),
    createdAt: createdAt(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: text("revoked_by"),
  },
  (table) => [
    unique("approval_delegations_tenant_id_id_key").on(table.tenantId, table.id),
    index("approval_delegations_delegate_idx").on(table.tenantId, table.delegate, table.capability),
    check("approval_delegations_not_self_check", sql`${table.delegator} <> ${table.delegate}`),
    check("approval_delegations_range_check", sql`${table.validTo} >= ${table.validFrom}`),
    check(
      "approval_delegations_revocation_check",
      sql`(${table.revokedAt} is null) = (${table.revokedBy} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "approval_delegations_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * What somebody who can decide a step asks the requester before deciding (ADR-0257). A question ends once: with
 * the answer, or without one when it is taken back, the step is decided, or the request ends.
 */
export const approvalQuestions = approvalsSchema.table(
  "approval_questions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    requestId: uuid("request_id").notNull(),
    stepNumber: integer("step_number").notNull(),
    askedBy: text("asked_by").notNull(),
    question: text("question").notNull(),
    createdAt: createdAt(),
    /** By the person who asked for the approval; nobody else can answer. */
    answer: text("answer"),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    closedAs: text("closed_as", { enum: ["taken_back", "decided", "withdrawn", "reopened"] }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("approval_questions_open_key")
      .on(table.tenantId, table.requestId)
      .where(sql`${table.answeredAt} is null and ${table.closedAt} is null`),
    index("approval_questions_request_idx").on(table.tenantId, table.requestId),
    check(
      "approval_questions_text_check",
      sql`${table.question} ~ '[^[:space:]]' and (${table.answer} is null or ${table.answer} ~ '[^[:space:]]')`,
    ),
    check(
      "approval_questions_end_check",
      sql`(${table.answer} is null) = (${table.answeredAt} is null) and
        (${table.closedAs} is null) = (${table.closedAt} is null) and
        (${table.answeredAt} is null or ${table.closedAt} is null) and
        coalesce(${table.closedAs} in ('taken_back', 'decided', 'withdrawn', 'reopened'), true)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.requestId, table.stepNumber],
      foreignColumns: [
        approvalRequestSteps.tenantId,
        approvalRequestSteps.requestId,
        approvalRequestSteps.stepNumber,
      ],
      name: "approval_questions_step_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * A decision that its own approver took back before anything used it (ADR-0276). The step then waits again
 * and this row keeps what it said. Rows are only added.
 */
export const approvalTakenBackDecisions = approvalsSchema.table(
  "approval_taken_back_decisions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    requestId: uuid("request_id").notNull(),
    stepNumber: integer("step_number").notNull(),
    decision: text("decision", { enum: ["approved", "rejected"] }).notNull(),
    decidedBy: text("decided_by").notNull(),
    onBehalfOf: text("on_behalf_of"),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull(),
    decisionReason: text("decision_reason"),
    /** When it was taken back, by the person who decided. */
    createdAt: createdAt(),
  },
  (table) => [
    index("approval_taken_back_decisions_request_idx").on(table.tenantId, table.requestId),
    check(
      "approval_taken_back_decisions_decision_check",
      sql`${table.decision} in ('approved', 'rejected')`,
    ),
    foreignKey({
      columns: [table.tenantId, table.requestId, table.stepNumber],
      foreignColumns: [
        approvalRequestSteps.tenantId,
        approvalRequestSteps.requestId,
        approvalRequestSteps.stepNumber,
      ],
      name: "approval_taken_back_decisions_step_fkey",
    }).onDelete("cascade"),
  ],
)
