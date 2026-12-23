import { and, eq, gte, isNull, or, sql } from "drizzle-orm"
import { unionAll } from "drizzle-orm/pg-core"

import {
  memberships,
  roleCapabilities,
  roleGrants,
  tenantMemberships,
} from "../../../../db/schema/authorization.ts"
import type { DrizzleDatabase } from "../../../foundation/mod.ts"

/** A day in UTC as PostgreSQL sees it, so an end date holds without a job that expires grants. */
export const currentDay = sql<string>`(now() at time zone 'utc')::date`

/** A role grant that is neither revoked nor past its end date. */
export const roleGrantInForce = and(
  isNull(roleGrants.revokedAt),
  or(isNull(roleGrants.validTo), gte(roleGrants.validTo, currentDay)),
)

/**
 * Every capability an active member holds and where it comes from. It is read at decision time from
 * the grants themselves, so a revoked, expired, or suspended grant stops at once. Every check and
 * every list of holders reads this one query (ADR-0170).
 */
export const effectiveGrants = (db: DrizzleDatabase) => {
  const held = unionAll(
    db
      .select({
        tenantId: memberships.tenantId,
        userAccountId: memberships.userAccountId,
        capability: memberships.capability,
        source: sql<"membership" | "role">`'membership'`.as("source"),
        roleGrantId: sql<string | null>`null::uuid`.as("role_grant_id"),
      })
      .from(memberships),
    db
      .select({
        tenantId: roleGrants.tenantId,
        userAccountId: roleGrants.userAccountId,
        capability: roleCapabilities.capability,
        source: sql<"membership" | "role">`'role'`.as("source"),
        roleGrantId: sql<string | null>`${roleGrants.id}`.as("role_grant_id"),
      })
      .from(roleGrants)
      .innerJoin(
        roleCapabilities,
        and(
          eq(roleCapabilities.tenantId, roleGrants.tenantId),
          eq(roleCapabilities.roleId, roleGrants.roleId),
          isNull(roleCapabilities.removedAt),
        ),
      )
      .where(roleGrantInForce),
  ).as("held")

  const active = and(
    eq(tenantMemberships.userAccountId, held.userAccountId),
    eq(tenantMemberships.tenantId, held.tenantId),
    eq(tenantMemberships.status, "active"),
  )

  return { held, active }
}
