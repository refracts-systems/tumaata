import { sql } from "drizzle-orm"
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"

// An extension owns its own schema and migration chain, and never imports core tables or keeps
// a foreign key into them: tenant, legal entity, invoice, and place are plain identifiers (ADR-0136).
const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull()

export const localizationIdSchema = pgSchema("localization_id")

/** The Coretax code of a unit of measure, where a tenant differs from the built-in list (ADR-0206). */
export const unitCodes = localizationIdSchema.table(
  "unit_codes",
  {
    tenantId: uuid("tenant_id").notNull(),
    unit: text("unit").notNull(),
    code: text("code").notNull(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.unit] }),
    check("unit_codes_code_check", sql`${table.code} ~ '^UM[.][0-9]{4}$'`),
  ],
)

/** One file for Coretax, exactly as it was made. */
export const taxInvoiceBatches = localizationIdSchema.table(
  "tax_invoice_batches",
  {
    /** Chosen by the client, so a repeated request makes one file. */
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    /** What was asked, to tell a repeated request from another one under the same id. */
    requestHash: text("request_hash").notNull(),
    content: text("content").notNull(),
    invoiceCount: integer("invoice_count").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("tax_invoice_batches_tenant_key").on(table.tenantId, table.id),
    index("tax_invoice_batches_entity_idx").on(table.tenantId, table.legalEntityId),
    check("tax_invoice_batches_count_check", sql`${table.invoiceCount} between 1 and 500`),
  ],
)

/** The tax invoice of a customer invoice, and what Coretax made of it. */
export const taxInvoices = localizationIdSchema.table(
  "tax_invoices",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    batchId: uuid("batch_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    invoiceNumber: text("invoice_number").notNull(),
    invoiceDate: date("invoice_date").notNull(),
    transactionCode: text("transaction_code").notNull(),
    taxBase: numeric("tax_base", { precision: 38, scale: 2 }).notNull(),
    taxAmount: numeric("tax_amount", { precision: 38, scale: 2 }).notNull(),
    status: text("status").notNull().default("exported"),
    /** The serial number that Coretax gave (NSFP). */
    authorityNumber: text("authority_number"),
    /** Why it was rejected or cancelled. */
    reason: text("reason"),
    resolvedBy: text("resolved_by"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.batchId],
      foreignColumns: [taxInvoiceBatches.tenantId, taxInvoiceBatches.id],
      name: "tax_invoices_batch_fkey",
    }),
    // One that was refused or cancelled makes room for the next.
    uniqueIndex("tax_invoices_live_key")
      .on(table.tenantId, table.invoiceId)
      .where(sql`${table.status} in ('exported', 'numbered')`),
    uniqueIndex("tax_invoices_authority_number_key").on(table.tenantId, table.authorityNumber),
    index("tax_invoices_entity_idx").on(table.tenantId, table.legalEntityId, table.invoiceDate),
    check(
      "tax_invoices_status_check",
      sql`case ${table.status}
        when 'exported' then ${table.authorityNumber} is null and ${table.reason} is null
        when 'numbered' then ${table.authorityNumber} is not null and ${table.reason} is null
        when 'rejected' then ${table.authorityNumber} is null and ${table.reason} is not null
        when 'cancelled' then ${table.authorityNumber} is not null and ${table.reason} is not null
        else false end`,
    ),
    check(
      "tax_invoices_authority_number_check",
      sql`${table.authorityNumber} ~ '^[0-9]{17}$' and left(${table.authorityNumber}, 2) = ${table.transactionCode}`,
    ),
    check(
      "tax_invoices_resolution_check",
      sql`(${table.status} = 'exported') = (${table.resolvedBy} is null) and (${table.resolvedBy} is null) = (${table.resolvedAt} is null)`,
    ),
  ],
)
