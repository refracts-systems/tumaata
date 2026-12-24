import { sql } from "drizzle-orm"
import { check, foreignKey, index, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core"

import { tenantMemberships } from "./authorization.ts"
import { createdAt, id } from "./common.ts"
import { identitySchema } from "./identity.ts"

/**
 * The manager a tenant membership names (ADR-0174), with its history. It grants nothing. It goes
 * when either membership is removed. It has its own file because it refers to the memberships,
 * which refer to the user accounts.
 */
export const membershipManagers = identitySchema.table(
  "membership_managers",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    userAccountId: uuid("user_account_id").notNull(),
    managerId: uuid("manager_id").notNull(),
    setBy: text("set_by").notNull(),
    createdAt: createdAt(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedBy: text("ended_by"),
  },
  (table) => [
    uniqueIndex("membership_managers_current_key")
      .on(table.tenantId, table.userAccountId)
      .where(sql`${table.endedAt} is null`),
    index("membership_managers_manager_idx").on(table.managerId, table.tenantId),
    check("membership_managers_not_self_check", sql`${table.managerId} <> ${table.userAccountId}`),
    check(
      "membership_managers_end_check",
      sql`(${table.endedAt} is null) = (${table.endedBy} is null)`,
    ),
    foreignKey({
      columns: [table.userAccountId, table.tenantId],
      foreignColumns: [tenantMemberships.userAccountId, tenantMemberships.tenantId],
      name: "membership_managers_member_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.managerId, table.tenantId],
      foreignColumns: [tenantMemberships.userAccountId, tenantMemberships.tenantId],
      name: "membership_managers_manager_fkey",
    }).onDelete("cascade"),
  ],
)
