import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  inet,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"

import { tenants } from "./auth.ts"
import { createdAt, id, updatedAt } from "./common.ts"
import { userAccounts } from "./identity.ts"

export const authorizationSchema = pgSchema("authorization")

export const tenantMemberships = authorizationSchema.table(
  "tenant_memberships",
  {
    userAccountId: uuid("user_account_id").notNull(),
    tenantId: uuid("tenant_id").notNull(),
    status: text("status", { enum: ["active", "suspended"] })
      .notNull()
      .default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.userAccountId, table.tenantId] }),
    check("tenant_memberships_status_check", sql`${table.status} in ('active', 'suspended')`),
    foreignKey({
      columns: [table.userAccountId],
      foreignColumns: [userAccounts.id],
      name: "tenant_memberships_user_account_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "tenant_memberships_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

export const memberships = authorizationSchema.table(
  "memberships",
  {
    userAccountId: uuid("user_account_id").notNull(),
    tenantId: uuid("tenant_id").notNull(),
    capability: text("capability").notNull(),
    /** Who granted it (ADR-0185); null for the setup of a tenant and for grants made before that. */
    grantedBy: uuid("granted_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.userAccountId, table.tenantId, table.capability] }),
    foreignKey({
      columns: [table.userAccountId],
      foreignColumns: [userAccounts.id],
      name: "memberships_user_account_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "memberships_tenant_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userAccountId, table.tenantId],
      foreignColumns: [tenantMemberships.userAccountId, tenantMemberships.tenantId],
      name: "memberships_tenant_membership_fkey",
    }).onDelete("cascade"),
  ],
)

/** A tenant's named bundle of capabilities (ADR-0170). It grants nothing until it is given. */
export const roles = authorizationSchema.table(
  "roles",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /** The template it was copied from and the version an administrator last compared it with (ADR-0199). */
    templateKey: text("template_key"),
    templateVersion: integer("template_version"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: text("removed_by"),
  },
  (table) => [
    unique("roles_tenant_id_id_key").on(table.tenantId, table.id),
    uniqueIndex("roles_name_key")
      .on(table.tenantId, sql`lower(${table.name})`)
      .where(sql`${table.removedAt} is null`),
    check(
      "roles_template_check",
      sql`(${table.templateKey} is null) = (${table.templateVersion} is null)`,
    ),
    check("roles_name_check", sql`${table.name} ~ '\\S'`),
    check("roles_removal_check", sql`(${table.removedAt} is null) = (${table.removedBy} is null)`),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "roles_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/** A capability in a role, with who added and removed it; a removed one is kept as history. */
export const roleCapabilities = authorizationSchema.table(
  "role_capabilities",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    roleId: uuid("role_id").notNull(),
    capability: text("capability").notNull(),
    addedBy: text("added_by").notNull(),
    createdAt: createdAt(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: text("removed_by"),
  },
  (table) => [
    uniqueIndex("role_capabilities_key")
      .on(table.tenantId, table.roleId, table.capability)
      .where(sql`${table.removedAt} is null`),
    check(
      "role_capabilities_removal_check",
      sql`(${table.removedAt} is null) = (${table.removedBy} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.roleId],
      foreignColumns: [roles.tenantId, roles.id],
      name: "role_capabilities_role_fkey",
    }).onDelete("cascade"),
  ],
)

/** Two capabilities one person should not hold together; a removed rule is kept as history (ADR-0191). */
export const dutyRules = authorizationSchema.table(
  "duty_rules",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    firstCapability: text("first_capability").notNull(),
    secondCapability: text("second_capability").notNull(),
    risk: text("risk").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: text("removed_by"),
  },
  (table) => [
    unique("duty_rules_tenant_id_id_key").on(table.tenantId, table.id),
    uniqueIndex("duty_rules_pair_key")
      .on(table.tenantId, table.firstCapability, table.secondCapability)
      .where(sql`${table.removedAt} is null`),
    check("duty_rules_pair_check", sql`${table.firstCapability} <> ${table.secondCapability}`),
    check("duty_rules_risk_check", sql`${table.risk} ~ '\\S'`),
    check(
      "duty_rules_removal_check",
      sql`(${table.removedAt} is null) = (${table.removedBy} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "duty_rules_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * Lets one person hold both duties of a rule for a time, in the whole tenant or in one legal entity
 * (ADR-0199). After its last day (UTC, inclusive) the conflict is open again and the grants stay.
 */
export const dutyExceptions = authorizationSchema.table(
  "duty_exceptions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    ruleId: uuid("rule_id").notNull(),
    userAccountId: uuid("user_account_id").notNull(),
    legalEntityId: uuid("legal_entity_id"),
    /** Who answers for the risk while the exception holds. */
    owner: uuid("owner").notNull(),
    reason: text("reason").notNull(),
    validTo: date("valid_to", { mode: "string" }).notNull(),
    givenBy: text("given_by").notNull(),
    createdAt: createdAt(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedBy: text("ended_by"),
  },
  (table) => [
    index("duty_exceptions_rule_idx")
      .on(table.tenantId, table.ruleId, table.userAccountId)
      .where(sql`${table.endedAt} is null`),
    check("duty_exceptions_reason_check", sql`${table.reason} ~ '\\S'`),
    check(
      "duty_exceptions_end_check",
      sql`(${table.endedAt} is null) = (${table.endedBy} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.ruleId],
      foreignColumns: [dutyRules.tenantId, dutyRules.id],
      name: "duty_exceptions_rule_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userAccountId, table.tenantId],
      foreignColumns: [tenantMemberships.userAccountId, tenantMemberships.tenantId],
      name: "duty_exceptions_member_fkey",
    }).onDelete("cascade"),
  ],
)

/** A tenant's flat set of members that receives role grants (ADR-0171). It holds no other team. */
export const teams = authorizationSchema.table(
  "teams",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    name: text("name").notNull(),
    owner: text("owner").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: text("removed_by"),
  },
  (table) => [
    unique("teams_tenant_id_id_key").on(table.tenantId, table.id),
    uniqueIndex("teams_name_key")
      .on(table.tenantId, sql`lower(${table.name})`)
      .where(sql`${table.removedAt} is null`),
    check("teams_name_check", sql`${table.name} ~ '\\S'`),
    check("teams_removal_check", sql`(${table.removedAt} is null) = (${table.removedBy} is null)`),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "teams_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * A member in a team, until a day (UTC, inclusive) or until removed. Removing the tenant membership
 * removes it, so a member who returns is in no team.
 */
export const teamMemberships = authorizationSchema.table(
  "team_memberships",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    teamId: uuid("team_id").notNull(),
    userAccountId: uuid("user_account_id").notNull(),
    validTo: date("valid_to", { mode: "string" }),
    addedBy: text("added_by").notNull(),
    createdAt: createdAt(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: text("removed_by"),
  },
  (table) => [
    index("team_memberships_user_idx")
      .on(table.tenantId, table.userAccountId)
      .where(sql`${table.removedAt} is null`),
    index("team_memberships_team_idx").on(table.tenantId, table.teamId),
    // Nobody adds themselves to a team (ADR-0171 decision 4).
    check("team_memberships_not_self_check", sql`${table.addedBy} <> ${table.userAccountId}::text`),
    check(
      "team_memberships_removal_check",
      sql`(${table.removedAt} is null) = (${table.removedBy} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.teamId],
      foreignColumns: [teams.tenantId, teams.id],
      name: "team_memberships_team_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userAccountId, table.tenantId],
      foreignColumns: [tenantMemberships.userAccountId, tenantMemberships.tenantId],
      name: "team_memberships_tenant_membership_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * A role given to a member or a team, until a day (UTC, inclusive) or until revoked. It covers the
 * whole tenant, or one legal entity when it names one (ADR-0187).
 * Removing the membership removes its grants, so a member who returns starts without them.
 */
export const roleGrants = authorizationSchema.table(
  "role_grants",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    roleId: uuid("role_id").notNull(),
    userAccountId: uuid("user_account_id"),
    teamId: uuid("team_id"),
    /** Party owns legal entities; it confirms that this one exists before the grant is stored. */
    legalEntityId: uuid("legal_entity_id"),
    /** Only this warehouse of that legal entity; Inventory says which entity it belongs to (ADR-0199). */
    warehouseId: uuid("warehouse_id"),
    validTo: date("valid_to", { mode: "string" }),
    /** Emergency access: a grant to one person that ends at a moment, not at the end of a day (ADR-0199). */
    emergency: boolean("emergency").notNull().default(false),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    reason: text("reason").notNull(),
    grantedBy: text("granted_by").notNull(),
    createdAt: createdAt(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: text("revoked_by"),
  },
  (table) => [
    index("role_grants_user_idx")
      .on(table.tenantId, table.userAccountId)
      .where(sql`${table.revokedAt} is null`),
    index("role_grants_role_idx").on(table.tenantId, table.roleId),
    index("role_grants_team_idx")
      .on(table.tenantId, table.teamId)
      .where(sql`${table.revokedAt} is null`),
    check(
      "role_grants_recipient_check",
      sql`num_nonnulls(${table.userAccountId}, ${table.teamId}) = 1`,
    ),
    unique("role_grants_tenant_id_id_key").on(table.tenantId, table.id),
    check(
      "role_grants_warehouse_check",
      sql`${table.warehouseId} is null or ${table.legalEntityId} is not null`,
    ),
    check(
      "role_grants_emergency_check",
      sql`(${table.endsAt} is not null) = ${table.emergency} and
      (not ${table.emergency} or (${table.userAccountId} is not null and ${table.validTo} is null
      and ${table.endsAt} <= ${table.createdAt} + interval '72 hours'))`,
    ),
    check("role_grants_reason_check", sql`${table.reason} ~ '\\S'`),
    // Nobody gives a role to themselves (ADR-0170 decision 4).
    check("role_grants_not_self_check", sql`${table.grantedBy} <> ${table.userAccountId}::text`),
    check(
      "role_grants_revocation_check",
      sql`(${table.revokedAt} is null) = (${table.revokedBy} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.roleId],
      foreignColumns: [roles.tenantId, roles.id],
      name: "role_grants_role_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.teamId],
      foreignColumns: [teams.tenantId, teams.id],
      name: "role_grants_team_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userAccountId, table.tenantId],
      foreignColumns: [tenantMemberships.userAccountId, tenantMemberships.tenantId],
      name: "role_grants_tenant_membership_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * The first and the last day (UTC) a person used a capability that they hold in an ordinary way
 * (ADR-0225). It says nothing about when, how often, or on what.
 */
export const capabilityUses = authorizationSchema.table(
  "capability_uses",
  {
    tenantId: uuid("tenant_id").notNull(),
    userAccountId: uuid("user_account_id").notNull(),
    capability: text("capability").notNull(),
    firstUsedOn: date("first_used_on", { mode: "string" }).notNull(),
    lastUsedOn: date("last_used_on", { mode: "string" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.userAccountId, table.capability] }),
    check("capability_uses_days_check", sql`${table.lastUsedOn} >= ${table.firstUsedOn}`),
    foreignKey({
      columns: [table.userAccountId, table.tenantId],
      foreignColumns: [tenantMemberships.userAccountId, tenantMemberships.tenantId],
      name: "capability_uses_member_fkey",
    }).onDelete("cascade"),
  ],
)

/** What a person did with emergency access: a capability that only the emergency grant gave them. */
export const emergencyUses = authorizationSchema.table(
  "emergency_uses",
  {
    tenantId: uuid("tenant_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    capability: text("capability").notNull(),
    firstUsedAt: timestamp("first_used_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.grantId, table.capability] }),
    foreignKey({
      columns: [table.tenantId, table.grantId],
      foreignColumns: [roleGrants.tenantId, roleGrants.id],
      name: "emergency_uses_grant_fkey",
    }).onDelete("cascade"),
  ],
)

/** Each request that a person could make only because of emergency access, for its review (ADR-0245). */
export const emergencyActions = authorizationSchema.table(
  "emergency_actions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    capability: text("capability").notNull(),
    /** One request can use several capabilities, and ask for each more than once. */
    requestId: uuid("request_id").notNull(),
    method: text("method").notNull(),
    /** Without the query, which can hold what somebody searched for. */
    path: text("path").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("emergency_actions_request_key").on(
      table.tenantId,
      table.grantId,
      table.requestId,
      table.capability,
    ),
    foreignKey({
      columns: [table.tenantId, table.grantId],
      foreignColumns: [roleGrants.tenantId, roleGrants.id],
      name: "emergency_actions_grant_fkey",
    }).onDelete("cascade"),
  ],
)

/** The look back at one emergency grant, by someone other than the person who had it. */
export const emergencyReviews = authorizationSchema.table(
  "emergency_reviews",
  {
    tenantId: uuid("tenant_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    justified: boolean("justified").notNull(),
    note: text("note").notNull(),
    reviewedBy: text("reviewed_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.grantId] }),
    check("emergency_reviews_note_check", sql`${table.note} ~ '\\S'`),
    foreignKey({
      columns: [table.tenantId, table.grantId],
      foreignColumns: [roleGrants.tenantId, roleGrants.id],
      name: "emergency_reviews_grant_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * An account that a tenant lets in through the emergency issuer (ADR-0239). The subject counts for this
 * tenant only, and only after the person it belongs to accepted it.
 */
export const emergencyAccounts = authorizationSchema.table(
  "emergency_accounts",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    userAccountId: uuid("user_account_id").notNull(),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    reason: text("reason").notNull(),
    designatedBy: text("designated_by").notNull(),
    createdAt: createdAt(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedBy: text("ended_by"),
  },
  (table) => [
    uniqueIndex("emergency_accounts_subject_key")
      .on(table.tenantId, table.issuer, table.subject)
      .where(sql`${table.endedAt} is null`),
    uniqueIndex("emergency_accounts_member_key")
      .on(table.tenantId, table.userAccountId)
      .where(sql`${table.endedAt} is null`),
    index("emergency_accounts_sign_in_idx")
      .on(table.issuer, table.subject)
      .where(sql`${table.endedAt} is null`),
    check(
      "emergency_accounts_text_check",
      sql`${table.issuer} ~ '\\S' and ${table.subject} ~ '\\S' and ${table.reason} ~ '\\S'`,
    ),
    check(
      "emergency_accounts_designated_by_check",
      sql`${table.designatedBy} <> ${table.userAccountId}::text`,
    ),
    check(
      "emergency_accounts_end_check",
      sql`(${table.endedAt} is null) = (${table.endedBy} is null)`,
    ),
    foreignKey({
      columns: [table.userAccountId, table.tenantId],
      foreignColumns: [tenantMemberships.userAccountId, tenantMemberships.tenantId],
      name: "emergency_accounts_member_fkey",
    }).onDelete("cascade"),
  ],
)

/** A time in which emergency accounts may sign in although the normal provider answers (ADR-0239). */
export const emergencyWindows = authorizationSchema.table(
  "emergency_windows",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    reason: text("reason").notNull(),
    openedBy: text("opened_by").notNull(),
    createdAt: createdAt(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: text("closed_by"),
  },
  (table) => [
    index("emergency_windows_tenant_idx").on(table.tenantId, table.endsAt),
    check("emergency_windows_reason_check", sql`${table.reason} ~ '\\S'`),
    check(
      "emergency_windows_ends_at_check",
      sql`${table.endsAt} > ${table.createdAt} and ${table.endsAt} <= ${table.createdAt} + interval '72 hours'`,
    ),
    check(
      "emergency_windows_close_check",
      sql`(${table.closedAt} is null) = (${table.closedBy} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "emergency_windows_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * Every sign-in through the emergency issuer: one row for each token and tenant, kept when the person
 * leaves. A trigger lets only the one review be added (ADR-0239).
 */
export const emergencySignIns = authorizationSchema.table(
  "emergency_sign_ins",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    emergencyAccountId: uuid("emergency_account_id").notNull(),
    userAccountId: uuid("user_account_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** The window that let it in; null when the normal provider did not answer. */
    windowId: uuid("window_id"),
    createdAt: createdAt(),
    justified: boolean("justified"),
    note: text("note"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("emergency_sign_ins_token_key").on(table.tenantId, table.tokenHash),
    index("emergency_sign_ins_review_idx")
      .on(table.tenantId)
      .where(sql`${table.reviewedAt} is null`),
    check(
      "emergency_sign_ins_review_check",
      sql`num_nonnulls(${table.justified}, ${table.note}, ${table.reviewedBy}, ${table.reviewedAt}) in (0, 4)
      and coalesce(${table.note}, 'x') ~ '\\S'`,
    ),
    check(
      "emergency_sign_ins_reviewed_by_check",
      sql`${table.reviewedBy} is null or ${table.reviewedBy} <> ${table.userAccountId}::text`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "emergency_sign_ins_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * Who changed the sign-in rules from tumaata, and to what. The rules themselves are the identity
 * provider's, which knows only that tumaata changed them (ADR-0241).
 */
/** Who needs a second factor to work in tumaata (ADR-0244). */
export const secondFactorScope = authorizationSchema.enum("second_factor_scope", [
  "nobody",
  "some",
  "everyone",
])

export const signInRuleChanges = authorizationSchema.table(
  "sign_in_rule_changes",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    secondFactor: secondFactorScope("second_factor").notNull(),
    /** Kept also while they do not count, so that turning the rule on again needs no typing. */
    teamIds: uuid("team_ids").array().notNull().default([]),
    roleIds: uuid("role_ids").array().notNull().default([]),
    trustedNetworks: text("trusted_networks").array().notNull().default([]),
    /** Failed attempts before the first pause, and before somebody has to open the account. */
    maxFailedAttempts: integer("max_failed_attempts"),
    lockAfter: integer("lock_after"),
    changedBy: text("changed_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("sign_in_rule_changes_tenant_idx").on(table.tenantId, table.id),
    check(
      "sign_in_rule_changes_attempts_check",
      sql`(${table.maxFailedAttempts} is null) = (${table.lockAfter} is null)
      and ${table.lockAfter} >= ${table.maxFailedAttempts}`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "sign_in_rule_changes_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * What a rule was, what it became, and why (ADR-0277). The owner of the rule names it and writes both
 * values; nobody changes a row afterwards.
 */
export const ruleChanges = authorizationSchema.table(
  "rule_changes",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    rule: text("rule").notNull(),
    subject: text("subject"),
    legalEntityId: uuid("legal_entity_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    reason: text("reason").notNull(),
    reference: text("reference"),
    changedBy: text("changed_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("rule_changes_tenant_idx").on(table.tenantId, table.id),
    check("rule_changes_rule_check", sql`${table.rule} ~ '^[a-z][a-z0-9_.]*$'`),
    check("rule_changes_reason_check", sql`${table.reason} ~ '[^[:space:]]'`),
    check("rule_changes_reference_check", sql`${table.reference} ~* '^https://'`),
    check("rule_changes_values_check", sql`${table.before} is distinct from ${table.after}`),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "rule_changes_tenant_id_fkey",
    }),
  ],
)

/**
 * How a person signed in, under the name that the access token carries. It belongs to the sign-in and not
 * to a tenant, so it has none (ADR-0244).
 */
export const signInSessions = authorizationSchema.table(
  "sign_in_sessions",
  {
    id: text("id").primaryKey(),
    /** The provider's own session, which its page for adding a second factor asks for. */
    providerSessionId: text("provider_session_id").notNull(),
    secondFactor: boolean("second_factor").notNull(),
    ipAddress: inet("ip_address"),
    signedInAt: timestamp("signed_in_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("sign_in_sessions_signed_in_at_idx").on(table.signedInAt)],
)

/** Failed attempts since the last sign-in of an account of the identity provider, which has no tenant. */
export const signInFailures = authorizationSchema.table(
  "sign_in_failures",
  {
    eventId: text("event_id").primaryKey(),
    subject: text("subject").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("sign_in_failures_subject_idx").on(table.subject, table.occurredAt)],
)

/** Whether an account of the identity provider is locked, until when, and which pause it had last. */
export const signInLocks = authorizationSchema.table(
  "sign_in_locks",
  {
    subject: text("subject").primaryKey(),
    /** Null for somebody that tumaata does not know. */
    userAccountId: uuid("user_account_id"),
    /** How many pauses there were since the last sign-in. */
    pauses: integer("pauses").notNull().default(0),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    /** Null while it is locked until somebody opens it. */
    opensAt: timestamp("opens_at", { withTimezone: true }),
    /** Who asked to open it; the process that holds the key does it. */
    openedBy: text("opened_by"),
    /** Failures up to here do not count, and locks up to here are over. */
    failuresFrom: timestamp("failures_from", { withTimezone: true }),
    locksFrom: timestamp("locks_from", { withTimezone: true }),
  },
  (table) => [
    index("sign_in_locks_user_account_id_idx").on(table.userAccountId),
    foreignKey({
      columns: [table.userAccountId],
      foreignColumns: [userAccounts.id],
      name: "sign_in_locks_user_account_id_fkey",
    }).onDelete("cascade"),
  ],
)

export const signInEventKind = authorizationSchema.enum("sign_in_event_kind", [
  "signed_in",
  "password_failed",
  "second_factor_failed",
  "locked",
  "unlocked",
])

/**
 * When a member signed in or failed to, copied from the identity provider without a password, token,
 * or address, and kept 90 days (ADR-0242).
 */
export const signInEvents = authorizationSchema.table(
  "sign_in_events",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    userAccountId: uuid("user_account_id").notNull(),
    kind: signInEventKind("kind").notNull(),
    /** The provider's own name for the event. */
    eventId: text("event_id").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("sign_in_events_event_key").on(table.tenantId, table.eventId),
    index("sign_in_events_tenant_idx").on(table.tenantId, table.occurredAt, table.id),
    index("sign_in_events_occurred_at_idx").on(table.occurredAt),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "sign_in_events_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

export const upkeepState = authorizationSchema.enum("upkeep_state", ["fine", "soon", "now"])

/**
 * What the sign-in system and the secrets of the whole deployment need, one row for each (ADR-0243). It
 * belongs to no tenant, and holds dates and versions, never a secret.
 */
export const upkeepChecks = authorizationSchema.table("upkeep_checks", {
  id: id(),
  subject: text("subject").notNull().unique("upkeep_checks_subject_key"),
  state: upkeepState("state").notNull(),
  current: text("current"),
  wanted: text("wanted"),
  reference: text("reference"),
  checkedAt: timestamp("checked_at", { withTimezone: true }).defaultNow().notNull(),
})

export const accessRequestAnswer = authorizationSchema.enum("access_request_answer", [
  "granted",
  "declined",
  "withdrawn",
])

/**
 * One person asking for one role in one place, and what became of it (ADR-0223). It gives nothing: the
 * grant that it may lead to does.
 */
export const accessRequests = authorizationSchema.table(
  "access_requests",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    roleId: uuid("role_id").notNull(),
    userAccountId: uuid("user_account_id").notNull(),
    /** Null for the whole tenant; a warehouse comes with its legal entity, as in a grant. */
    legalEntityId: uuid("legal_entity_id"),
    warehouseId: uuid("warehouse_id"),
    validTo: date("valid_to", { mode: "string" }),
    /** Asks for emergency access of so many hours instead (ADR-0245). */
    emergencyHours: integer("emergency_hours"),
    reason: text("reason").notNull(),
    createdAt: createdAt(),
    answer: accessRequestAnswer("answer"),
    note: text("note"),
    answeredBy: text("answered_by"),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    grantId: uuid("grant_id"),
  },
  (table) => [
    // One question at a time for the same role in the same place.
    unique("access_requests_tenant_id_id_key").on(table.tenantId, table.id),
    uniqueIndex("access_requests_waiting_key")
      .on(
        table.tenantId,
        table.userAccountId,
        table.roleId,
        sql`coalesce(${table.warehouseId}, ${table.legalEntityId}, ${table.tenantId})`,
        sql`(${table.emergencyHours} is not null)`,
      )
      .where(sql`${table.answeredAt} is null`),
    index("access_requests_user_idx").on(table.tenantId, table.userAccountId),
    check(
      "access_requests_emergency_check",
      sql`${table.emergencyHours} is null or (${table.emergencyHours} between 1 and 72 and ${table.validTo} is null)`,
    ),
    check("access_requests_reason_check", sql`${table.reason} ~ '\\S'`),
    check(
      "access_requests_warehouse_check",
      sql`${table.warehouseId} is null or ${table.legalEntityId} is not null`,
    ),
    check(
      "access_requests_answer_check",
      sql`num_nonnulls(${table.answer}, ${table.answeredBy}, ${table.answeredAt}) in (0, 3)
      and (${table.answer} is not null or num_nonnulls(${table.note}, ${table.grantId}) = 0)`,
    ),
    // Only the person who asked withdraws, and only somebody else grants or declines.
    check(
      "access_requests_answered_by_check",
      sql`${table.answer} is null
      or (${table.answer} = 'withdrawn') = (${table.answeredBy} = ${table.userAccountId}::text)`,
    ),
    check(
      "access_requests_grant_check",
      sql`(${table.grantId} is not null) = (coalesce(${table.answer}::text, '') = 'granted')`,
    ),
    check(
      "access_requests_decline_check",
      sql`coalesce(${table.answer}::text, '') <> 'declined' or coalesce(${table.note}, '') ~ '\\S'`,
    ),
    foreignKey({
      columns: [table.tenantId, table.roleId],
      foreignColumns: [roles.tenantId, roles.id],
      name: "access_requests_role_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.grantId],
      foreignColumns: [roleGrants.tenantId, roleGrants.id],
      name: "access_requests_grant_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userAccountId, table.tenantId],
      foreignColumns: [tenantMemberships.userAccountId, tenantMemberships.tenantId],
      name: "access_requests_member_fkey",
    }).onDelete("cascade"),
  ],
)

/** What a tenant allows for access; one without a row uses the defaults of the code. */
export const accessPolicies = authorizationSchema.table(
  "access_policies",
  {
    tenantId: uuid("tenant_id").primaryKey(),
    emergencyHours: integer("emergency_hours").notNull(),
    /** How many months after one access review the next is due. */
    reviewMonths: integer("review_months").notNull().default(3),
    updatedBy: text("updated_by").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("access_policies_emergency_hours_check", sql`${table.emergencyHours} between 1 and 72`),
    check("access_policies_review_months_check", sql`${table.reviewMonths} between 1 and 12`),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "access_policies_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/** A look at who has which access, taken at one moment; a tenant has one open at a time (ADR-0199). */
export const accessReviews = authorizationSchema.table(
  "access_reviews",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    /** The last day (UTC) for the managers; what nobody answered by then counts as not reviewed. */
    dueOn: date("due_on", { mode: "string" }).notNull(),
    openedBy: text("opened_by").notNull(),
    createdAt: createdAt(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: text("closed_by"),
  },
  (table) => [
    unique("access_reviews_tenant_id_id_key").on(table.tenantId, table.id),
    uniqueIndex("access_reviews_open_key")
      .on(table.tenantId)
      .where(sql`${table.closedAt} is null`),
    check(
      "access_reviews_close_check",
      sql`(${table.closedAt} is null) = (${table.closedBy} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "access_reviews_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * One way a person had access when the review was opened: a role grant, a team, or their direct grants.
 * It keeps the capabilities of that moment, so an answer always says what it was about.
 */
export const accessReviewItems = authorizationSchema.table(
  "access_review_items",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    reviewId: uuid("review_id").notNull(),
    userAccountId: uuid("user_account_id").notNull(),
    /** The person's manager then; null when an administrator has to answer. */
    reviewerId: uuid("reviewer_id"),
    roleGrantId: uuid("role_grant_id"),
    teamMembershipId: uuid("team_membership_id"),
    capabilities: text("capabilities").array().notNull(),
  },
  (table) => [
    unique("access_review_items_tenant_id_id_key").on(table.tenantId, table.id),
    index("access_review_items_review_idx").on(table.tenantId, table.reviewId),
    index("access_review_items_reviewer_idx").on(table.tenantId, table.reviewerId),
    // Neither means the person's direct grants.
    check(
      "access_review_items_source_check",
      sql`num_nonnulls(${table.roleGrantId}, ${table.teamMembershipId}) <= 1`,
    ),
    check("access_review_items_not_self_check", sql`${table.reviewerId} <> ${table.userAccountId}`),
    foreignKey({
      columns: [table.tenantId, table.reviewId],
      foreignColumns: [accessReviews.tenantId, accessReviews.id],
      name: "access_review_items_review_fkey",
    }).onDelete("cascade"),
  ],
)

/** What a reviewer said about an item, kept in order; keep and remove are final. */
export const accessReviewAnswers = authorizationSchema.table(
  "access_review_answers",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    itemId: uuid("item_id").notNull(),
    answer: text("answer", { enum: ["keep", "remove", "ask"] }).notNull(),
    note: text("note"),
    answeredBy: uuid("answered_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("access_review_answers_item_idx").on(table.tenantId, table.itemId),
    uniqueIndex("access_review_answers_final_key")
      .on(table.tenantId, table.itemId)
      .where(sql`${table.answer} <> 'ask'`),
    check("access_review_answers_answer_check", sql`${table.answer} in ('keep', 'remove', 'ask')`),
    // Somebody else has to know what the question is.
    check(
      "access_review_answers_note_check",
      sql`${table.answer} <> 'ask' or coalesce(${table.note}, '') ~ '\\S'`,
    ),
    foreignKey({
      columns: [table.tenantId, table.itemId],
      foreignColumns: [accessReviewItems.tenantId, accessReviewItems.id],
      name: "access_review_answers_item_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * An outside application that an administrator installed in a tenant (ADR-0311). It is no member, so no role,
 * team, or direct grant reaches it. A removed one stays, because records name it; installing it again makes
 * another row.
 */
export const applications = authorizationSchema.table(
  "applications",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    /** What the manifest calls itself, such as `kurir_cepat`. */
    name: text("name").notNull(),
    /** As it was approved, with the public keys that open the API now. */
    manifest: jsonb("manifest").notNull(),
    installedBy: uuid("installed_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: uuid("removed_by"),
  },
  (table) => [
    unique("applications_tenant_id_id_key").on(table.tenantId, table.id),
    uniqueIndex("applications_name_key")
      .on(table.tenantId, table.name)
      .where(sql`${table.removedAt} is null`),
    check("applications_name_check", sql`${table.name} ~ '^[a-z][a-z0-9_]*$'`),
    check(
      "applications_removal_check",
      sql`(${table.removedAt} is null) = (${table.removedBy} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "applications_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/** What an application may do now, in the whole tenant or in one legal entity, and the last day it did. */
export const applicationCapabilities = authorizationSchema.table(
  "application_capabilities",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    capability: text("capability").notNull(),
    legalEntityId: uuid("legal_entity_id"),
    /** Only for a person who agreed, and never further than that person may (ADR-0316). */
    forPeople: boolean("for_people").notNull().default(false),
    lastUsedOn: date("last_used_on", { mode: "string" }),
    createdAt: createdAt(),
  },
  (table) => [
    unique("application_capabilities_key")
      .on(
        table.tenantId,
        table.applicationId,
        table.capability,
        table.legalEntityId,
        table.forPeople,
      )
      .nullsNotDistinct(),
    foreignKey({
      columns: [table.tenantId, table.applicationId],
      foreignColumns: [applications.tenantId, applications.id],
      name: "application_capabilities_application_fkey",
    }).onDelete("cascade"),
  ],
)

/** How far an administrator lets one capability of an application go, and what it used today (ADR-0316). */
export const applicationLimits = authorizationSchema.table(
  "application_limits",
  {
    tenantId: uuid("tenant_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    capability: text("capability").notNull(),
    /** At most this many requests a day (UTC). */
    perDay: integer("per_day"),
    /** The last day it holds (UTC). */
    until: date("until", { mode: "string" }),
    countedOn: date("counted_on", { mode: "string" }),
    counted: integer("counted").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.applicationId, table.capability] }),
    check(
      "application_limits_some_check",
      sql`${table.perDay} is not null or ${table.until} is not null`,
    ),
    check("application_limits_per_day_check", sql`${table.perDay} > 0`),
    foreignKey({
      columns: [table.tenantId, table.applicationId],
      foreignColumns: [applications.tenantId, applications.id],
      name: "application_limits_application_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * Until when the requests of an application have used up its rate, so that one row and one statement decide
 * for every API instance (ADR-0316).
 */
export const applicationRates = authorizationSchema.table(
  "application_rates",
  {
    tenantId: uuid("tenant_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    usedUntil: timestamp("used_until", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.applicationId] }),
    foreignKey({
      columns: [table.tenantId, table.applicationId],
      foreignColumns: [applications.tenantId, applications.id],
      name: "application_rates_application_fkey",
    }).onDelete("cascade"),
  ],
)

/** That a person lets an application act for them, and with which scopes (ADR-0316). */
export const applicationConsents = authorizationSchema.table(
  "application_consents",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    userAccountId: uuid("user_account_id").notNull(),
    scopes: text("scopes").array().notNull(),
    lastUsedOn: date("last_used_on", { mode: "string" }),
    createdAt: createdAt(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("application_consents_now_key")
      .on(table.tenantId, table.applicationId, table.userAccountId)
      .where(sql`${table.endedAt} is null`),
    index("application_consents_person_idx").on(table.userAccountId, table.tenantId),
    check("application_consents_scopes_check", sql`cardinality(${table.scopes}) > 0`),
    foreignKey({
      columns: [table.tenantId, table.applicationId],
      foreignColumns: [applications.tenantId, applications.id],
      name: "application_consents_application_fkey",
    }).onDelete("cascade"),
    // A person who leaves the tenant and comes back agrees again.
    foreignKey({
      columns: [table.userAccountId, table.tenantId],
      foreignColumns: [tenantMemberships.userAccountId, tenantMemberships.tenantId],
      name: "application_consents_member_fkey",
    }).onDelete("cascade"),
  ],
)

/** Each request with which an application changed something, and for whom (ADR-0316). */
export const applicationChanges = authorizationSchema.table(
  "application_changes",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    /** The person it acted for; null when it acted in its own name. */
    userAccountId: uuid("user_account_id"),
    capability: text("capability").notNull(),
    requestId: uuid("request_id").notNull(),
    method: text("method").notNull(),
    /** Without the query, as in `emergency_actions`. */
    path: text("path").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("application_changes_request_key").on(
      table.tenantId,
      table.applicationId,
      table.requestId,
      table.capability,
    ),
    index("application_changes_latest_idx").on(
      table.tenantId,
      table.applicationId,
      table.createdAt,
    ),
    foreignKey({
      columns: [table.tenantId, table.applicationId],
      foreignColumns: [applications.tenantId, applications.id],
      name: "application_changes_application_fkey",
    }).onDelete("cascade"),
  ],
)
