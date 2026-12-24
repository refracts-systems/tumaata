import { and, eq, gt, gte, isNotNull, isNull, or, sql } from "drizzle-orm"
import { type AnyPgColumn, unionAll } from "drizzle-orm/pg-core"

import {
  memberships,
  roleCapabilities,
  roleGrants,
  teamMemberships,
  tenantMemberships,
} from "../../../../db/schema/authorization.ts"
import type { DrizzleDatabase } from "../../../foundation/mod.ts"

/** Where an action takes place; a warehouse is named with the legal entity it belongs to. */
type Place = { readonly legalEntityId?: string; readonly warehouseId?: string }

/** A day in UTC as PostgreSQL sees it, so an end date holds without a job that expires grants. */
export const currentDay = sql<string>`(now() at time zone 'utc')::date`

const holdsUntil = (validTo: AnyPgColumn) => or(isNull(validTo), gte(validTo, currentDay))

/** A role grant that is neither revoked, past its last day, nor past the end of an emergency. */
export const roleGrantInForce = and(
  isNull(roleGrants.revokedAt),
  holdsUntil(roleGrants.validTo),
  or(isNull(roleGrants.endsAt), gt(roleGrants.endsAt, sql`now()`)),
)

/** A team membership that is neither removed nor past its last day. */
export const teamMembershipInForce = and(
  isNull(teamMemberships.removedAt),
  holdsUntil(teamMemberships.validTo),
)

/** Every person a role grant in force reaches: its member, or the members of its team. */
export const roleHolders = (db: DrizzleDatabase) =>
  unionAll(
    db
      .select({
        tenantId: roleGrants.tenantId,
        roleId: roleGrants.roleId,
        roleGrantId: sql<string>`${roleGrants.id}`.as("role_grant_id"),
        teamId: roleGrants.teamId,
        legalEntityId: roleGrants.legalEntityId,
        warehouseId: roleGrants.warehouseId,
        emergency: roleGrants.emergency,
        userAccountId: sql<string>`${roleGrants.userAccountId}`.as("user_account_id"),
      })
      .from(roleGrants)
      .where(and(roleGrantInForce, isNotNull(roleGrants.userAccountId))),
    db
      .select({
        tenantId: roleGrants.tenantId,
        roleId: roleGrants.roleId,
        roleGrantId: sql<string>`${roleGrants.id}`.as("role_grant_id"),
        teamId: roleGrants.teamId,
        legalEntityId: roleGrants.legalEntityId,
        warehouseId: roleGrants.warehouseId,
        emergency: roleGrants.emergency,
        userAccountId: sql<string>`${teamMemberships.userAccountId}`.as("user_account_id"),
      })
      .from(roleGrants)
      .innerJoin(
        teamMemberships,
        and(
          eq(teamMemberships.tenantId, roleGrants.tenantId),
          eq(teamMemberships.teamId, roleGrants.teamId),
          teamMembershipInForce,
        ),
      )
      .where(roleGrantInForce),
  ).as("role_holders")

/**
 * Every capability an active member holds and where it comes from. It is read at decision time from
 * the grants themselves, so a revoked, expired, or suspended grant stops at once. Every check and
 * every list of holders reads this one query (ADR-0170, ADR-0171). A reader decides with `covers`
 * whether a grant for one legal entity counts, or shows the entity; it never leaves it out. A query
 * that compares two grants of one person reads it twice, under two aliases.
 */
export const effectiveGrants = (db: DrizzleDatabase, alias = "held") => {
  const holders = roleHolders(db)

  const held = unionAll(
    db
      .select({
        tenantId: memberships.tenantId,
        userAccountId: sql<string>`${memberships.userAccountId}`.as("user_account_id"),
        capability: memberships.capability,
        source: sql<"membership" | "role" | "team">`'membership'`.as("source"),
        roleGrantId: sql<string | null>`null::uuid`.as("role_grant_id"),
        teamId: sql<string | null>`null::uuid`.as("team_id"),
        legalEntityId: sql<string | null>`null::uuid`.as("legal_entity_id"),
        warehouseId: sql<string | null>`null::uuid`.as("warehouse_id"),
        emergency: sql<boolean>`false`.as("emergency"),
      })
      .from(memberships),
    db
      .select({
        tenantId: holders.tenantId,
        userAccountId: sql<string>`${holders.userAccountId}`.as("user_account_id"),
        capability: roleCapabilities.capability,
        source: sql<
          "membership" | "role" | "team"
        >`case when ${holders.teamId} is null then 'role' else 'team' end`.as("source"),
        roleGrantId: sql<string | null>`${holders.roleGrantId}`.as("role_grant_id"),
        teamId: sql<string | null>`${holders.teamId}`.as("team_id"),
        legalEntityId: sql<string | null>`${holders.legalEntityId}`.as("legal_entity_id"),
        warehouseId: sql<string | null>`${holders.warehouseId}`.as("warehouse_id"),
        emergency: sql<boolean>`${holders.emergency}`.as("emergency"),
      })
      .from(holders)
      .innerJoin(
        roleCapabilities,
        and(
          eq(roleCapabilities.tenantId, holders.tenantId),
          eq(roleCapabilities.roleId, holders.roleId),
          isNull(roleCapabilities.removedAt),
        ),
      ),
  ).as(alias)

  /**
   * Whether a grant covers an action in this place. Without a legal entity the action is not tied to
   * one, and only a tenant-wide grant covers it (ADR-0187). A grant for one warehouse covers only an
   * action that names that warehouse, never the legal entity around it (ADR-0199).
   */
  const covers = ({ legalEntityId, warehouseId }: Place) => {
    if (legalEntityId === undefined) return isNull(held.legalEntityId)

    return or(
      isNull(held.legalEntityId),
      and(
        eq(held.legalEntityId, legalEntityId),
        warehouseId === undefined
          ? isNull(held.warehouseId)
          : or(isNull(held.warehouseId), eq(held.warehouseId, warehouseId)),
      ),
    )
  }

  const active = and(
    eq(tenantMemberships.userAccountId, held.userAccountId),
    eq(tenantMemberships.tenantId, held.tenantId),
    eq(tenantMemberships.status, "active"),
  )

  return { held, active, covers }
}
