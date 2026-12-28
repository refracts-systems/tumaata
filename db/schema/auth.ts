import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"

import { createdAt, id, updatedAt } from "./common.ts"
import { userAccounts } from "./identity.ts"

export const authSchema = pgSchema("auth")

export const tenants = authSchema.table(
  "tenants",
  {
    id: id(),
    slug: text("slug").notNull(),
    timezone: text("timezone").notNull().default("UTC"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [unique("tenants_slug_key").on(table.slug)],
)

export const sessions = authSchema.table(
  "sessions",
  {
    id: id(),
    userAccountId: uuid("user_account_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("sessions_token_hash_key").on(table.tokenHash),
    foreignKey({
      columns: [table.userAccountId],
      foreignColumns: [userAccounts.id],
      name: "sessions_user_account_id_fkey",
    }).onDelete("cascade"),
    check("sessions_expiry_check", sql`${table.expiresAt} > ${table.createdAt}`),
  ],
)

/** The last strong sign-in shown with an access token; it opens sensitive actions for minutes (ADR-0240). */
export const stepUps = authSchema.table(
  "step_ups",
  {
    tokenHash: text("token_hash").primaryKey(),
    userAccountId: uuid("user_account_id").notNull(),
    authenticatedAt: timestamp("authenticated_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("step_ups_authenticated_at_idx").on(table.authenticatedAt),
    foreignKey({
      columns: [table.userAccountId],
      foreignColumns: [userAccounts.id],
      name: "step_ups_user_account_id_fkey",
    }).onDelete("cascade"),
  ],
)
