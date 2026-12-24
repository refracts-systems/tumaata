import { sql } from "drizzle-orm"
import {
  boolean,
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

/** What income tax is withheld from, and the rate from a day on (ADR-0207). */
export const withholdingObjects = localizationIdSchema.table(
  "withholding_objects",
  {
    tenantId: uuid("tenant_id").notNull(),
    /** The tax object code of the authority, such as `24-104-24`. */
    code: text("code").notNull(),
    effectiveFrom: date("effective_from").notNull(),
    name: text("name").notNull(),
    rate: numeric("rate", { precision: 7, scale: 4 }).notNull(),
    /** Twice the rate for somebody without a tax number. */
    doubledWithoutNumber: boolean("doubled_without_number").notNull(),
    /** The liability to the tax authority. */
    accountId: uuid("account_id").notNull(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.code, table.effectiveFrom] }),
    check("withholding_objects_code_check", sql`${table.code} ~ '^[0-9]{2}-[0-9]{3}-[0-9]{2}$'`),
    check("withholding_objects_rate_check", sql`${table.rate} > 0 and ${table.rate} <= 50`),
  ],
)

/** Income tax kept back from a supplier's bill. The numbers are those of its day. */
export const withholdings = localizationIdSchema.table(
  "withholdings",
  {
    /** Chosen by the client, so a repeated request withholds once. */
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    number: text("number").notNull(),
    requestHash: text("request_hash").notNull(),
    billId: uuid("bill_id").notNull(),
    billNumber: text("bill_number").notNull(),
    partyId: uuid("party_id").notNull(),
    withheldOn: date("withheld_on").notNull(),
    objectCode: text("object_code").notNull(),
    objectName: text("object_name").notNull(),
    base: numeric("base", { precision: 38, scale: 2 }).notNull(),
    rate: numeric("rate", { precision: 7, scale: 4 }).notNull(),
    amount: numeric("amount", { precision: 38, scale: 2 }).notNull(),
    accountId: uuid("account_id").notNull(),
    journalEntryId: uuid("journal_entry_id").notNull(),
    /** The number that Coretax gave the certificate for the supplier. */
    certificateNumber: text("certificate_number"),
    cancelledOn: date("cancelled_on"),
    cancelReason: text("cancel_reason"),
    cancelJournalEntryId: uuid("cancel_journal_entry_id"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("withholdings_tenant_key").on(table.tenantId, table.id),
    unique("withholdings_number_key").on(table.tenantId, table.legalEntityId, table.number),
    uniqueIndex("withholdings_certificate_key").on(table.tenantId, table.certificateNumber),
    index("withholdings_entity_idx").on(table.tenantId, table.legalEntityId, table.withheldOn),
    index("withholdings_bill_idx").on(table.tenantId, table.billId),
    check(
      "withholdings_amount_check",
      sql`${table.amount} > 0 and ${table.amount} = trunc(${table.amount}) and ${table.amount} <= ${table.base}`,
    ),
    check(
      "withholdings_cancel_check",
      sql`num_nulls(${table.cancelledOn}, ${table.cancelReason}, ${table.cancelJournalEntryId}) in (0, 3) and (${table.cancelledOn} is null or ${table.cancelledOn} >= ${table.withheldOn})`,
    ),
  ],
)

/** The lines of the bill that a withholding covers. */
export const withholdingLines = localizationIdSchema.table(
  "withholding_lines",
  {
    tenantId: uuid("tenant_id").notNull(),
    withholdingId: uuid("withholding_id").notNull(),
    billLineId: uuid("bill_line_id").notNull(),
    /** Cleared with a cancellation, so that the line can be withheld from again. */
    live: boolean("live").notNull().default(true),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.withholdingId, table.billLineId] }),
    foreignKey({
      columns: [table.tenantId, table.withholdingId],
      foreignColumns: [withholdings.tenantId, withholdings.id],
      name: "withholding_lines_withholding_fkey",
    }),
    uniqueIndex("withholding_lines_live_key")
      .on(table.tenantId, table.billLineId)
      .where(sql`${table.live}`),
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
