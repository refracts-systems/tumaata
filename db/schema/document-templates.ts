import { sql } from "drizzle-orm"
import {
  bytea,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"

import { tenants } from "./auth.ts"
import { createdAt, id, type JsonObject, updatedAt } from "./common.ts"

export const documentTemplatesSchema = pgSchema("document_templates")

/**
 * A form of one document type and its draft (ADR-0235). What prints is a version. The draft of a simple
 * form holds settings, that of an advanced form a template, and a form keeps its level (ADR-0237).
 */
export const documentTemplates = documentTemplatesSchema.table(
  "templates",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    documentType: text("document_type").notNull(),
    name: text("name").notNull(),
    draft: jsonb("draft").$type<JsonObject>().notNull(),
    level: text("level", { enum: ["simple", "advanced"] })
      .notNull()
      .generatedAlwaysAs(sql`case when draft ? 'simple' then 'simple' else 'advanced' end`),
    /** The simple form an advanced one took its skeleton from, and the revision it had then. */
    originId: uuid("origin_id"),
    originRevision: integer("origin_revision"),
    /** Counts the saves of the draft, so that a save from an older copy is refused. */
    revision: integer("revision").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** An archived template is no longer offered; layouts that name a version of it keep it. */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (table) => [
    unique("document_templates_scope_id_key").on(table.tenantId, table.documentType, table.id),
    uniqueIndex("document_templates_name_key")
      .on(table.tenantId, table.documentType, sql`lower(${table.name})`)
      .where(sql`${table.archivedAt} is null`),
    check("document_templates_name_check", sql`${table.name} ~ '[^[:space:]]'`),
    check("document_templates_revision_check", sql`${table.revision} > 0`),
    check("document_templates_draft_check", sql`jsonb_typeof(${table.draft}) = 'object'`),
    check(
      "document_templates_document_type_check",
      sql`${table.documentType} ~ '^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]*$'`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "document_templates_tenant_id_fkey",
    }),
    check(
      "document_templates_origin_check",
      sql`(${table.originId} is null) = (${table.originRevision} is null)
        and (${table.originId} is null or ${table.level} = 'advanced')`,
    ),
    foreignKey({
      columns: [table.tenantId, table.documentType, table.originId],
      foreignColumns: [table.tenantId, table.documentType, table.id],
      name: "document_templates_origin_fkey",
    }),
  ],
)

/** One published version. PostgreSQL refuses to change or delete it. */
export const documentTemplateVersions = documentTemplatesSchema.table(
  "template_versions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    documentType: text("document_type").notNull(),
    templateId: uuid("template_id").notNull(),
    version: integer("version").notNull(),
    content: jsonb("content").$type<JsonObject>().notNull(),
    publishedBy: text("published_by").notNull(),
    publishedAt: createdAt(),
  },
  (table) => [
    unique("document_template_versions_scope_id_key").on(
      table.tenantId,
      table.documentType,
      table.id,
    ),
    unique("document_template_versions_version_key").on(
      table.tenantId,
      table.templateId,
      table.version,
    ),
    check("document_template_versions_version_check", sql`${table.version} > 0`),
    check(
      "document_template_versions_content_check",
      sql`jsonb_typeof(${table.content}) = 'object'`,
    ),
    foreignKey({
      columns: [table.tenantId, table.documentType, table.templateId],
      foreignColumns: [
        documentTemplates.tenantId,
        documentTemplates.documentType,
        documentTemplates.id,
      ],
      name: "document_template_versions_template_fkey",
    }),
  ],
)

/** An image templates may place, known by the hash of its bytes. It is never changed or deleted. */
export const documentTemplateImages = documentTemplatesSchema.table(
  "images",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    documentType: text("document_type").notNull(),
    /** `<sha256>.png` or `<sha256>.jpg`, as a template names it. */
    name: text("name").notNull(),
    label: text("label").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    content: bytea("content").notNull(),
    addedBy: text("added_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("document_template_images_name_key").on(table.tenantId, table.documentType, table.name),
    index("document_template_images_recent_index").on(
      table.tenantId,
      table.documentType,
      table.createdAt,
    ),
    check(
      "document_template_images_name_check",
      sql`${table.name} ~ '^[0-9a-f]{64}[.](png|jpg)$'
        and left(${table.name}, 64) = encode(sha256(${table.content}), 'hex')`,
    ),
    check(
      "document_template_images_size_check",
      sql`octet_length(${table.content}) between 1 and 512000
        and ${table.width} between 1 and 4000 and ${table.height} between 1 and 4000`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "document_template_images_tenant_id_fkey",
    }),
  ],
)
