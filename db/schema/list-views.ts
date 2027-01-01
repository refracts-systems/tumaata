import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"

import { tenants } from "./auth.ts"
import { roles } from "./authorization.ts"
import { createdAt, type JsonValue, updatedAt } from "./common.ts"

export const listViewsSchema = pgSchema("list_views")

/** A named question about one list, kept by one person or by the company (ADR-0288). */
export const listViews = listViewsSchema.table(
  "list_views",
  {
    id: uuid("id").notNull(),
    tenantId: uuid("tenant_id").notNull(),
    /** The document type that the list shows, for example `billing.supplier_bill`. */
    list: text("list").notNull(),
    name: text("name").notNull(),
    /** The person whose view it is; null for a view of the company. */
    ownerId: text("owner_id"),
    /** Shows a view of the company only to people with this role. */
    roleId: uuid("role_id"),
    conditions: jsonb("conditions").$type<JsonValue>().notNull(),
    /** The columns in their order; null for those of the list itself. */
    columns: jsonb("columns").$type<ReadonlyArray<string>>(),
    changedBy: text("changed_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    uniqueIndex("list_views_name_key").on(
      table.tenantId,
      table.list,
      sql`coalesce(${table.ownerId}, '')`,
      sql`lower(${table.name})`,
    ),
    check("list_views_name_check", sql`${table.name} ~ '[^[:space:]]'`),
    check("list_views_role_check", sql`${table.roleId} is null or ${table.ownerId} is null`),
    check("list_views_conditions_check", sql`jsonb_typeof(${table.conditions}) = 'array'`),
    check(
      "list_views_columns_check",
      sql`${table.columns} is null or jsonb_typeof(${table.columns}) = 'array'`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "list_views_tenant_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.roleId],
      foreignColumns: [roles.tenantId, roles.id],
      name: "list_views_role_fkey",
    }),
  ],
)

/** What one person chose for a list: the views above it, in their order, and its columns. */
export const listViewPins = listViewsSchema.table(
  "list_view_pins",
  {
    tenantId: uuid("tenant_id").notNull(),
    userAccountId: text("user_account_id").notNull(),
    list: text("list").notNull(),
    /** Null until the person chose; the first ones of Tumaata stand there. */
    viewIds: jsonb("view_ids").$type<ReadonlyArray<string>>(),
    /** The columns for a view that names none; null for those of the list itself. */
    columns: jsonb("columns").$type<ReadonlyArray<string>>(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.userAccountId, table.list] }),
    check(
      "list_view_pins_view_ids_check",
      sql`${table.viewIds} is null or
        (jsonb_typeof(${table.viewIds}) = 'array' and jsonb_array_length(${table.viewIds}) <= 4)`,
    ),
    check(
      "list_view_pins_columns_check",
      sql`${table.columns} is null or jsonb_typeof(${table.columns}) = 'array'`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "list_view_pins_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)
