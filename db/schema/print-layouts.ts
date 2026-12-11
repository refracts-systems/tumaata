import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgSchema,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core"

import { tenants } from "./auth.ts"
import { createdAt, id, type JsonObject } from "./common.ts"

export const printLayoutsSchema = pgSchema("print_layouts")

/**
 * One immutable version of a tenant's print layout for one legal entity and one document type that
 * its owner released (ADR-0173). The highest version is the active one; the legal entity and the
 * document are referenced by id only, and their owner checks them.
 */
export const printLayoutVersions = printLayoutsSchema.table(
  "print_layout_versions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    documentType: text("document_type").notNull(),
    version: integer("version").notNull(),
    settings: jsonb("settings").$type<JsonObject>().notNull(),
    /** The user account that saved the version. */
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("print_layout_versions_tenant_id_id_key").on(table.tenantId, table.id),
    unique("print_layout_versions_legal_entity_id_key").on(
      table.tenantId,
      table.legalEntityId,
      table.id,
    ),
    unique("print_layout_versions_version_key").on(
      table.tenantId,
      table.legalEntityId,
      table.documentType,
      table.version,
    ),
    check("print_layout_versions_version_check", sql`${table.version} > 0`),
    check(
      "print_layout_versions_document_type_check",
      sql`${table.documentType} ~ '^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]*$'`,
    ),
    check("print_layout_versions_settings_check", sql`jsonb_typeof(${table.settings}) = 'object'`),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "print_layout_versions_tenant_id_fkey",
    }),
  ],
)
