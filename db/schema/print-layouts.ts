import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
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
import { documentTemplateVersions } from "./document-templates.ts"

export const printLayoutsSchema = pgSchema("print_layouts")

/**
 * A named print layout of one legal entity and document type, and the one rule that selects it
 * (ADR-0175). Its settings are its versions. The legal entity and the party of a customer rule are
 * referenced by id only, and the owner of the document type checks them.
 */
export const printLayouts = printLayoutsSchema.table(
  "print_layouts",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    documentType: text("document_type").notNull(),
    name: text("name").notNull(),
    ruleKind: text("rule_kind").notNull(),
    /** The customer of a `customer` rule. */
    rulePartyId: uuid("rule_party_id"),
    /** The group of a `customer_group` rule. */
    ruleCustomerGroupId: uuid("rule_customer_group_id"),
    /** The language of a `party_language` rule. */
    ruleLanguage: text("rule_language", { enum: ["id", "en"] }),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** A removed layout selects nothing; documents issued with it keep printing with it. */
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    unique("print_layouts_scope_id_key").on(
      table.tenantId,
      table.legalEntityId,
      table.documentType,
      table.id,
    ),
    uniqueIndex("print_layouts_default_key")
      .on(table.tenantId, table.legalEntityId, table.documentType)
      .where(sql`${table.ruleKind} = 'default' and ${table.removedAt} is null`),
    uniqueIndex("print_layouts_customer_rule_key")
      .on(table.tenantId, table.legalEntityId, table.documentType, table.rulePartyId)
      .where(sql`${table.ruleKind} = 'customer' and ${table.removedAt} is null`),
    uniqueIndex("print_layouts_customer_group_rule_key")
      .on(table.tenantId, table.legalEntityId, table.documentType, table.ruleCustomerGroupId)
      .where(sql`${table.ruleKind} = 'customer_group' and ${table.removedAt} is null`),
    uniqueIndex("print_layouts_party_language_rule_key")
      .on(table.tenantId, table.legalEntityId, table.documentType, table.ruleLanguage)
      .where(sql`${table.ruleKind} = 'party_language' and ${table.removedAt} is null`),
    uniqueIndex("print_layouts_name_key")
      .on(table.tenantId, table.legalEntityId, table.documentType, sql`lower(${table.name})`)
      .where(sql`${table.removedAt} is null`),
    check("print_layouts_name_check", sql`${table.name} ~ '[^[:space:]]'`),
    check(
      "print_layouts_rule_check",
      sql`${table.ruleKind} in ('default', 'customer', 'customer_group', 'party_language', 'when_printing')
        and (${table.ruleKind} = 'customer') = (${table.rulePartyId} is not null)
        and (${table.ruleKind} = 'customer_group') = (${table.ruleCustomerGroupId} is not null)
        and (${table.ruleKind} = 'party_language') = (${table.ruleLanguage} is not null)`,
    ),
    check(
      "print_layouts_default_kept_check",
      sql`${table.ruleKind} <> 'default' or ${table.removedAt} is null`,
    ),
    check(
      "print_layouts_document_type_check",
      sql`${table.documentType} ~ '^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]*$'`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "print_layouts_tenant_id_fkey",
    }),
  ],
)

/**
 * One immutable version of a layout's settings (ADR-0173). The highest version of a layout is the
 * active one.
 */
export const printLayoutVersions = printLayoutsSchema.table(
  "print_layout_versions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    documentType: text("document_type").notNull(),
    layoutId: uuid("layout_id").notNull(),
    version: integer("version").notNull(),
    settings: jsonb("settings").$type<JsonObject>().notNull(),
    /** The published form template the settings name (ADR-0235), read from them. */
    formVersionId: uuid("form_version_id").generatedAlwaysAs(
      sql`(settings ->> 'formVersionId')::uuid`,
    ),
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
      table.layoutId,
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
    foreignKey({
      columns: [table.tenantId, table.legalEntityId, table.documentType, table.layoutId],
      foreignColumns: [
        printLayouts.tenantId,
        printLayouts.legalEntityId,
        printLayouts.documentType,
        printLayouts.id,
      ],
      name: "print_layout_versions_layout_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.documentType, table.formVersionId],
      foreignColumns: [
        documentTemplateVersions.tenantId,
        documentTemplateVersions.documentType,
        documentTemplateVersions.id,
      ],
      name: "print_layout_versions_form_fkey",
    }),
  ],
)
