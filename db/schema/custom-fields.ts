import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core"

import { tenants } from "./auth.ts"
import { createdAt, id, type JsonValue, updatedAt } from "./common.ts"

export const customFieldsSchema = pgSchema("custom_fields")

export const customFieldKind = customFieldsSchema.enum("custom_field_kind", [
  "text",
  "number",
  "date",
  "boolean",
  "choice",
  "reference",
])

/** A choice option (ADR-0176): values store the code; a retired option takes no new values. */
export interface CustomFieldOption {
  readonly code: string
  readonly label: string
  readonly retired: boolean
}

/** A field a tenant added to one document type that its owner released for custom fields (ADR-0109). */
export const customFieldDefinitions = customFieldsSchema.table(
  "custom_field_definitions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    documentType: text("document_type").notNull(),
    key: text("key").notNull(),
    label: text("label").notNull(),
    kind: customFieldKind("kind").notNull(),
    required: boolean("required").notNull().default(false),
    /** The options of a `choice` field; null for every other kind. */
    choices: jsonb("choices").$type<CustomFieldOption[]>(),
    /** The released document type a `reference` field points at; null for every other kind. */
    referenceTarget: text("reference_target"),
    /** Whether a `reference` field holds a list of documents. */
    many: boolean("many").notNull().default(false),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("custom_field_definitions_tenant_id_id_key").on(table.tenantId, table.id),
    unique("custom_field_definitions_key").on(table.tenantId, table.documentType, table.key),
    check("custom_field_definitions_key_check", sql`${table.key} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check(
      "custom_field_definitions_document_type_check",
      sql`${table.documentType} ~ '^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]*$'`,
    ),
    check("custom_field_definitions_label_check", sql`${table.label} ~ '[^[:space:]]'`),
    check(
      "custom_field_definitions_choices_check",
      sql`(${table.kind} = 'choice') = (${table.choices} is not null and jsonb_typeof(${table.choices}) = 'array' and jsonb_array_length(${table.choices}) > 0)`,
    ),
    // Compared as text: a new enum value cannot be used in the transaction that adds it.
    check(
      "custom_field_definitions_reference_check",
      sql`(${table.kind}::text = 'reference') = (${table.referenceTarget} is not null)
        and (not ${table.many} or ${table.referenceTarget} is not null)`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "custom_field_definitions_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/** One value of one field on one document; the document is referenced by id only (ADR-0109). */
export const customFieldValues = customFieldsSchema.table(
  "custom_field_values",
  {
    tenantId: uuid("tenant_id").notNull(),
    documentType: text("document_type").notNull(),
    documentId: uuid("document_id").notNull(),
    key: text("key").notNull(),
    value: jsonb("value").$type<JsonValue>().notNull(),
    /** Set for the kinds an owner's list can filter by: choice, reference, and boolean (ADR-0176). */
    filterable: boolean("filterable").notNull().default(false),
    /** The value of a number or date field again, in the order a list compares it by (ADR-0288). */
    numberValue: numeric("number_value"),
    dateValue: date("date_value", { mode: "string" }),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.documentType, table.documentId, table.key] }),
    index("custom_field_values_filter_idx")
      .on(table.tenantId, table.documentType, table.key, table.value)
      .where(sql`${table.filterable}`),
    index("custom_field_values_number_idx")
      .on(table.tenantId, table.documentType, table.key, table.numberValue)
      .where(sql`${table.numberValue} is not null`),
    index("custom_field_values_date_idx")
      .on(table.tenantId, table.documentType, table.key, table.dateValue)
      .where(sql`${table.dateValue} is not null`),
    foreignKey({
      columns: [table.tenantId, table.documentType, table.key],
      foreignColumns: [
        customFieldDefinitions.tenantId,
        customFieldDefinitions.documentType,
        customFieldDefinitions.key,
      ],
      name: "custom_field_values_definition_fkey",
    }).onDelete("restrict"),
  ],
)
