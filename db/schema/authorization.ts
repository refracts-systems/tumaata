import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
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

/** What a tenant allows for access; one without a row uses the defaults of the code. */
export const accessPolicies = authorizationSchema.table(
  "access_policies",
  {
    tenantId: uuid("tenant_id").primaryKey(),
    emergencyHours: integer("emergency_hours").notNull(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("access_policies_emergency_hours_check", sql`${table.emergencyHours} between 1 and 72`),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "access_policies_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)
