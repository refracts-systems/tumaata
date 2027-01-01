import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  bigint,
  boolean,
  bytea,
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

import { tenants } from "./auth.ts"
import { createdAt, id, json, money } from "./common.ts"
import { legalEntities, parties } from "./party.ts"
import { printLayoutVersions } from "./print-layouts.ts"

export const billingSchema = pgSchema("billing")

export const invoiceKind = billingSchema.enum("invoice_kind", [
  "customer_invoice",
  "customer_credit_note",
  "supplier_bill",
  "supplier_credit_note",
])

/** What the search box of bills and invoices reads: the document's own number and the supplier's. */
export const billSearchText = (table: {
  readonly number: AnyPgColumn
  readonly supplierReference: AnyPgColumn
}) => sql`(${table.number} || ' ' || coalesce(${table.supplierReference}, ''))`

/**
 * Posted billing documents and their open amounts (ADR-0102). A document is created posted;
 * corrections are new credit notes, never edits.
 */
export const invoices = billingSchema.table(
  "invoices",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    kind: invoiceKind("kind").notNull(),
    partyId: uuid("party_id").notNull(),
    number: text("number").notNull(),
    invoiceDate: date("invoice_date", { mode: "string" }).notNull(),
    dueDate: date("due_date", { mode: "string" }),
    issuedSnapshot: json("issued_snapshot"),
    subtotal: money("subtotal"),
    taxTotal: money("tax_total"),
    total: money("total"),
    openAmount: money("open_amount"),
    sourceType: text("source_type"),
    sourceId: uuid("source_id"),
    creditedInvoiceId: uuid("credited_invoice_id"),
    supplierReference: text("supplier_reference"),
    /** Set for a document of the previous system, open at the cutover on this date (ADR-0117). */
    openedOn: date("opened_on", { mode: "string" }),
    /** The print layout version active when a customer invoice was issued (ADR-0173). */
    printLayoutVersionId: uuid("print_layout_version_id"),
    journalEntryId: uuid("journal_entry_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("invoices_tenant_id_id_key").on(table.tenantId, table.id),
    check(
      "invoices_issued_snapshot_check",
      sql`${table.openedOn} is not null or (${table.issuedSnapshot} is null and case ${table.kind}
          when 'supplier_bill' then (${table.dueDate} >= ${table.invoiceDate}) is true
          else ${table.dueDate} is null end) or
        (${table.issuedSnapshot} is not null and ${table.dueDate} is not null
          and ${table.kind} = 'customer_invoice' and ${table.dueDate} >= ${table.invoiceDate}
          and (${table.issuedSnapshot}->>'schemaVersion' = '2'
            and ${table.issuedSnapshot}->>'tenantId' = ${table.tenantId}::text
            and ${table.issuedSnapshot} #>> '{source,id}' = ${table.id}::text
            and ${table.issuedSnapshot} #>> '{payload,originalTerms,dueDate}' = ${table.dueDate}::text) is true)`,
    ),
    unique("invoices_tenant_id_number_kind_key").on(
      table.tenantId,
      table.id,
      table.number,
      table.kind,
    ),
    uniqueIndex("invoices_legal_entity_kind_number_key")
      .on(table.tenantId, table.legalEntityId, table.kind, table.number)
      .where(sql`${table.openedOn} is null`),
    // Numbers of the previous system: suppliers share them, and they may look like tumaata's own.
    uniqueIndex("invoices_opening_item_key")
      .on(table.tenantId, table.legalEntityId, table.kind, table.partyId, table.number)
      .where(sql`${table.openedOn} is not null`),
    check(
      "invoices_opening_item_check",
      sql`${table.openedOn} is null or (${table.invoiceDate} <= ${table.openedOn} and
        ${table.issuedSnapshot} is null and ${table.creditedInvoiceId} is null and
        ${table.sourceId} is null and ${table.taxTotal} = 0 and ${table.total} > 0 and
        (${table.dueDate} is null) = (${table.kind} in ('customer_credit_note', 'supplier_credit_note')) and
        (${table.dueDate} is null or ${table.dueDate} >= ${table.invoiceDate}))`,
    ),
    index("invoices_open_items_idx").on(table.tenantId, table.legalEntityId, table.partyId),
    index("invoices_source_idx").on(table.tenantId, table.sourceType, table.sourceId),
    index("invoices_tenant_number_idx").on(table.tenantId, table.number),
    // The list of customer invoices, newest first, and the fields that filter it (BIL-LIST-5).
    index("invoices_customer_idx")
      .on(table.tenantId, table.legalEntityId, table.invoiceDate, table.id)
      .where(sql`${table.kind} = 'customer_invoice'`),
    index("invoices_customer_open_idx")
      .on(table.tenantId, table.legalEntityId, table.invoiceDate, table.id)
      .where(sql`${table.kind} = 'customer_invoice' and ${table.openAmount} > 0`),
    index("invoices_customer_due_idx")
      .on(table.tenantId, table.legalEntityId, table.dueDate)
      .where(sql`${table.kind} = 'customer_invoice'`),
    index("invoices_customer_total_idx")
      .on(table.tenantId, table.legalEntityId, table.total)
      .where(sql`${table.kind} = 'customer_invoice'`),
    index("invoices_customer_search_idx")
      .using("gin", sql`system.search_vector(${billSearchText(table)})`)
      .where(sql`${table.kind} = 'customer_invoice'`),
    // The credit notes of customers and of suppliers, newest first (BIL-LIST-6).
    index("invoices_credit_notes_idx")
      .on(table.tenantId, table.legalEntityId, table.kind, table.invoiceDate, table.id)
      .where(sql`${table.kind} in ('customer_credit_note', 'supplier_credit_note')`),
    index("invoices_credit_notes_search_idx")
      .using("gin", sql`system.search_vector(${billSearchText(table)})`)
      .where(sql`${table.kind} in ('customer_credit_note', 'supplier_credit_note')`),
    // The bill list, newest first, and the fields that filter it (BIL-LIST-1).
    index("invoices_bills_idx")
      .on(table.tenantId, table.legalEntityId, table.invoiceDate, table.id)
      .where(sql`${table.kind} = 'supplier_bill'`),
    index("invoices_open_bills_idx")
      .on(table.tenantId, table.legalEntityId, table.invoiceDate, table.id)
      .where(sql`${table.kind} = 'supplier_bill' and ${table.openAmount} > 0`),
    index("invoices_bills_due_idx")
      .on(table.tenantId, table.legalEntityId, table.dueDate)
      .where(sql`${table.kind} = 'supplier_bill'`),
    index("invoices_bills_total_idx")
      .on(table.tenantId, table.legalEntityId, table.total)
      .where(sql`${table.kind} = 'supplier_bill'`),
    index("invoices_bills_search_idx")
      .using("gin", sql`system.search_vector(${billSearchText(table)})`)
      .where(sql`${table.kind} = 'supplier_bill'`),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "invoices_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "invoices_party_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId, table.printLayoutVersionId],
      foreignColumns: [
        printLayoutVersions.tenantId,
        printLayoutVersions.legalEntityId,
        printLayoutVersions.id,
      ],
      name: "invoices_print_layout_version_fkey",
    }),
    check(
      "invoices_print_layout_version_check",
      sql`${table.printLayoutVersionId} is null or ${table.kind} = 'customer_invoice'`,
    ),
    foreignKey({
      columns: [table.tenantId, table.creditedInvoiceId],
      foreignColumns: [table.tenantId, table.id],
      name: "invoices_credited_invoice_fkey",
    }),
    check(
      "invoices_amounts_check",
      sql`${table.subtotal} >= 0 and ${table.taxTotal} >= 0 and
      ${table.total} = ${table.subtotal} + ${table.taxTotal} and
      ${table.openAmount} >= 0 and ${table.openAmount} <= ${table.total}`,
    ),
    check(
      "invoices_credit_reference_check",
      sql`${table.openedOn} is not null or (${table.kind} in ('customer_credit_note', 'supplier_credit_note')) = (${table.creditedInvoiceId} is not null)`,
    ),
    check(
      "invoices_source_check",
      sql`(${table.sourceType} is null and ${table.sourceId} is null) or
      (${table.sourceType} ~ '^[a-z][a-z0-9_.]*$' and ${table.sourceId} is not null)`,
    ),
  ],
)

/** Evaluation-only immutable render inputs for an issued customer invoice (ADR-0122). */
export const invoiceRenderInputs = billingSchema.table(
  "invoice_render_inputs",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    invoiceNumber: text("invoice_number").notNull(),
    invoiceKind: invoiceKind("invoice_kind").notNull().default("customer_invoice"),
    snapshotChecksum: text("snapshot_checksum").notNull(),
    snapshot: json("snapshot").notNull(),
    astId: uuid("ast_id").notNull(),
    astChecksum: text("ast_checksum").notNull(),
    ast: json("ast").notNull(),
    renderFingerprint: text("render_fingerprint").notNull(),
    renderRequest: json("render_request").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("invoice_render_inputs_invoice_key").on(table.tenantId, table.invoiceId),
    unique("invoice_render_inputs_artifact_fkey_key").on(
      table.tenantId,
      table.invoiceId,
      table.id,
      table.astId,
      table.renderFingerprint,
    ),
    foreignKey({
      columns: [table.tenantId, table.invoiceId, table.invoiceNumber, table.invoiceKind],
      foreignColumns: [invoices.tenantId, invoices.id, invoices.number, invoices.kind],
      name: "invoice_render_inputs_invoice_fkey",
    }),
    check("invoice_render_inputs_kind_check", sql`${table.invoiceKind} = 'customer_invoice'`),
    check(
      "invoice_render_inputs_hashes_check",
      sql`${table.snapshotChecksum} ~ '^[0-9a-f]{64}$' and
      ${table.astChecksum} ~ '^[0-9a-f]{64}$' and ${table.renderFingerprint} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "invoice_render_inputs_snapshot_check",
      sql`(jsonb_typeof(${table.snapshot}) = 'object' and
      ${table.snapshot}->>'snapshotId' = ${table.id}::text and
      ${table.snapshot}->>'tenantId' = ${table.tenantId}::text and
      ${table.snapshot}->>'checksum' = ${table.snapshotChecksum} and
      ${table.snapshot}->'source'->>'owner' = 'billing' and
      ${table.snapshot}->'source'->>'type' = 'customer_invoice' and
      ${table.snapshot}->'source'->>'id' = ${table.invoiceId}::text and
      ${table.snapshot}->'payload'->>'number' = ${table.invoiceNumber}) is true`,
    ),
    check(
      "invoice_render_inputs_ast_check",
      sql`(jsonb_typeof(${table.ast}) = 'object' and
      ${table.ast}->>'astId' = ${table.astId}::text and
      ${table.ast}->>'snapshotId' = ${table.id}::text and
      ${table.ast}->>'checksum' = ${table.astChecksum} and
      ${table.ast}->>'documentType' = 'billing.customer_invoice') is true`,
    ),
    check(
      "invoice_render_inputs_request_check",
      sql`(jsonb_typeof(${table.renderRequest}) = 'object' and
      ${table.renderRequest}->>'tenantId' = ${table.tenantId}::text and
      ${table.renderRequest}->>'snapshotId' = ${table.id}::text and
      ${table.renderRequest}->>'snapshotChecksum' = ${table.snapshotChecksum} and
      ${table.renderRequest}->>'astId' = ${table.astId}::text and
      ${table.renderRequest}->>'astChecksum' = ${table.astChecksum} and
      ${table.renderRequest}->>'renderFingerprint' = ${table.renderFingerprint} and
      ${table.renderRequest}->>'fingerprintVersion' = '2') is true`,
    ),
  ],
)

/** The single immutable PDF issued for an invoice; failures remain job state. */
export const invoiceArtifacts = billingSchema.table(
  "invoice_artifacts",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    snapshotId: uuid("snapshot_id").notNull(),
    astId: uuid("ast_id").notNull(),
    renderFingerprint: text("render_fingerprint").notNull(),
    fenceScope: text("fence_scope").notNull(),
    leaseGeneration: bigint("lease_generation", { mode: "string" }).notNull(),
    contentHash: text("content_hash").notNull(),
    content: bytea("content").notNull(),
    pageCount: integer("page_count").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("invoice_artifacts_invoice_key").on(table.tenantId, table.invoiceId),
    foreignKey({
      columns: [
        table.tenantId,
        table.invoiceId,
        table.snapshotId,
        table.astId,
        table.renderFingerprint,
      ],
      foreignColumns: [
        invoiceRenderInputs.tenantId,
        invoiceRenderInputs.invoiceId,
        invoiceRenderInputs.id,
        invoiceRenderInputs.astId,
        invoiceRenderInputs.renderFingerprint,
      ],
      name: "invoice_artifacts_render_input_fkey",
    }),
    check("invoice_artifacts_pages_check", sql`${table.pageCount} > 0`),
    check("invoice_artifacts_fence_scope_check", sql`${table.fenceScope} ~ '[^[:space:]]'`),
    check("invoice_artifacts_lease_generation_check", sql`${table.leaseGeneration} > 0`),
    check(
      "invoice_artifacts_content_check",
      sql`octet_length(${table.content}) >= 5 and octet_length(${table.content}) <= 50000000 and
      substring(${table.content} from 1 for 5) = decode('255044462d', 'hex') and
      ${table.contentHash} = encode(sha256(${table.content}), 'hex')`,
    ),
  ],
)

export const invoiceLines = billingSchema.table(
  "invoice_lines",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    productId: uuid("product_id"),
    description: text("description").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    unitPrice: money("unit_price"),
    netAmount: money("net_amount"),
    taxCodeId: uuid("tax_code_id"),
    taxAmount: money("tax_amount"),
    /** The order line, purchase order line, or credited invoice line this line bills. */
    sourceLineId: uuid("source_line_id"),
    /**
     * On a document that joins several orders: the order this line charges, and on an invoice its delivery. A
     * supplier bill has no delivery (ADR-0281).
     */
    orderId: uuid("order_id"),
    deliveryId: uuid("delivery_id"),
    /**
     * Received value a supplier bill line clears from goods received not invoiced, at the purchase
     * price; a credit note line carries its share so the credit posts back the same value.
     */
    matchedValue: money("matched_value").default("0"),
    createdAt: createdAt(),
  },
  (table) => [
    index("invoice_lines_invoice_idx").on(table.tenantId, table.invoiceId),
    index("invoice_lines_source_line_idx").on(table.tenantId, table.sourceLineId),
    index("invoice_lines_order_idx").on(table.tenantId, table.orderId),
    // Which documents contain a product, and how much of it (BIL-LIST-2).
    index("invoice_lines_product_idx").on(
      table.tenantId,
      table.productId,
      table.quantity,
      table.invoiceId,
    ),
    check(
      "invoice_lines_delivery_check",
      sql`${table.deliveryId} is null or ${table.orderId} is not null`,
    ),
    foreignKey({
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
      name: "invoice_lines_invoice_fkey",
    }),
    check("invoice_lines_matched_value_check", sql`${table.matchedValue} >= 0`),
    check(
      "invoice_lines_amounts_check",
      sql`${table.quantity} > 0 and ${table.unitPrice} >= 0 and ${table.taxAmount} >= 0 and
      ${table.netAmount} = ${table.unitPrice} * ${table.quantity}`,
    ),
  ],
)

/** Payments and credit notes applied to a document's open amount. */
export const invoiceSettlements = billingSchema.table(
  "invoice_settlements",
  {
    tenantId: uuid("tenant_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: uuid("source_id").notNull(),
    amount: money("amount"),
    /** The business date the amount was applied, so open items can be reported as of any date. */
    settledOn: date("settled_on", { mode: "string" }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.invoiceId, table.sourceType, table.sourceId] }),
    foreignKey({
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
      name: "invoice_settlements_invoice_fkey",
    }),
    // A release gives back what its source took, under the source's own id.
    check(
      "invoice_settlements_amount_check",
      sql`${table.amount} <> 0 and (${table.amount} < 0) = (${table.sourceType} like '%.release')`,
    ),
    check("invoice_settlements_source_check", sql`${table.sourceType} ~ '^[a-z][a-z0-9_.]*$'`),
  ],
)

/** One row per billed source document; locking it serializes billing of that source. */
export const billingSources = billingSchema.table(
  "billing_sources",
  {
    tenantId: uuid("tenant_id").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: uuid("source_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.sourceType, table.sourceId] }),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "billing_sources_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * Bytes of a document issued by the incumbent system (ADR-0120), kept as evidence and never
 * rendered again. It has no snapshot, render fingerprint, or fence, so it is not an invoice
 * artifact. One row per source document; the row never changes after insert.
 */
export const importedArtifacts = billingSchema.table(
  "imported_artifacts",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    /** The posted invoice the bytes evidence, when one exists in tumaata. */
    invoiceId: uuid("invoice_id"),
    sourceSystem: text("source_system").notNull(),
    sourceReference: text("source_reference").notNull(),
    filename: text("filename").notNull(),
    mediaType: text("media_type").notNull(),
    /** SHA-256 of `content` as lowercase hex; the database recomputes it, so it cannot disagree. */
    contentHash: text("content_hash").notNull(),
    byteSize: integer("byte_size").notNull(),
    content: bytea("content").notNull(),
    importedBy: text("imported_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("imported_artifacts_tenant_id_id_key").on(table.tenantId, table.id),
    unique("imported_artifacts_source_key").on(
      table.tenantId,
      table.sourceSystem,
      table.sourceReference,
    ),
    index("imported_artifacts_invoice_idx").on(table.tenantId, table.invoiceId),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "imported_artifacts_tenant_id_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
      name: "imported_artifacts_invoice_fkey",
    }),
    check(
      "imported_artifacts_source_check",
      sql`${table.sourceSystem} ~ '^[a-z][a-z0-9._-]*$' and
      ${table.sourceReference} ~ '[^[:space:]]' and char_length(${table.sourceReference}) <= 256`,
    ),
    check(
      "imported_artifacts_filename_check",
      sql`${table.filename} ~ '[^[:space:]]' and char_length(${table.filename}) <= 255 and
      strpos(${table.filename}, '/') = 0 and strpos(${table.filename}, chr(92)) = 0 and
      ${table.filename} !~ '[[:cntrl:]]'`,
    ),
    check(
      "imported_artifacts_media_type_check",
      sql`${table.mediaType} ~ '^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$' and
      char_length(${table.mediaType}) <= 127`,
    ),
    check(
      "imported_artifacts_hash_check",
      sql`${table.contentHash} = encode(sha256(${table.content}), 'hex')`,
    ),
    check(
      "imported_artifacts_size_check",
      sql`${table.byteSize} = octet_length(${table.content}) and
      ${table.byteSize} between 1 and 10485760`,
    ),
  ],
)

/**
 * The standing bill that holds a supplier's invoice number (ADR-0259). The key refuses a second one, unless the
 * legal entity takes repeated numbers and holds their payment (ADR-0261). The row goes when the bill is credited
 * in full.
 */
export const supplierReferences = billingSchema.table(
  "supplier_references",
  {
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    partyId: uuid("party_id").notNull(),
    /** The number in capital letters and without spaces. */
    referenceKey: text("reference_key").notNull(),
    /** The number without punctuation and leading zeros, to find one that looks alike (ADR-0260). */
    looseKey: text("loose_key").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    /** An earlier standing bill has the number too. */
    repeated: boolean("repeated").notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.invoiceId] }),
    uniqueIndex("supplier_references_number_key")
      .on(table.tenantId, table.legalEntityId, table.partyId, table.referenceKey)
      .where(sql`not ${table.repeated}`),
    index("supplier_references_loose_key_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.partyId,
      table.looseKey,
    ),
    foreignKey({
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
      name: "supplier_references_invoice_fkey",
    }),
    check(
      "supplier_references_key_check",
      sql`${table.referenceKey} <> '' and ${table.referenceKey} !~ '[[:space:]]'`,
    ),
  ],
)

/**
 * Why the payment of a posted bill waits (BIL-BILL-2), and what ended that. PostgreSQL lets a row change
 * once, when the hold ends by itself; an approval is Approvals' own and leaves the row as it is.
 */
export const billHolds = billingSchema.table(
  "bill_holds",
  {
    tenantId: uuid("tenant_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    /** Units that were not here at the time, at the billed price. */
    quantityDifference: money("quantity_difference"),
    /** What the units that were here cost more than on the order. */
    priceDifference: money("price_difference"),
    tolerance: money("tolerance"),
    /** Another bill of the supplier whose number looks like this one. */
    similarInvoiceId: uuid("similar_invoice_id"),
    createdAt: createdAt(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedBy: text("released_by", { enum: ["arrival", "credit"] }),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.invoiceId] }),
    index("bill_holds_open_idx")
      .on(table.tenantId)
      .where(sql`${table.releasedAt} is null`),
    foreignKey({
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
      name: "bill_holds_invoice_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.similarInvoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
      name: "bill_holds_similar_invoice_fkey",
    }),
    check(
      "bill_holds_reason_check",
      sql`${table.quantityDifference} >= 0 and ${table.priceDifference} >= 0 and ${table.tolerance} >= 0 and
        (${table.similarInvoiceId} is not null or
          ${table.quantityDifference} + ${table.priceDifference} > ${table.tolerance})`,
    ),
    check(
      "bill_holds_released_check",
      sql`(${table.releasedAt} is null) = (${table.releasedBy} is null) and
        coalesce(${table.releasedBy} in ('arrival', 'credit'), true)`,
    ),
  ],
)

/** The earlier bills that a posted bill looked like, and what was done about it (ADR-0261). Rows never change. */
export const billLookalikes = billingSchema.table(
  "bill_lookalikes",
  {
    tenantId: uuid("tenant_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    earlierInvoiceId: uuid("earlier_invoice_id").notNull(),
    kind: text("kind", {
      enum: ["same_number", "other_writing", "one_character", "same_day_total"],
    }).notNull(),
    action: text("action", { enum: ["warn", "hold"] }).notNull(),
    /** The exception for the supplier that chose the action; null when the legal entity's setting did. */
    exceptionId: uuid("exception_id"),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.invoiceId, table.earlierInvoiceId] }),
    index("bill_lookalikes_earlier_idx").on(table.tenantId, table.earlierInvoiceId),
    foreignKey({
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
      name: "bill_lookalikes_invoice_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.earlierInvoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
      name: "bill_lookalikes_earlier_invoice_fkey",
    }),
    check(
      "bill_lookalikes_values_check",
      sql`${table.kind} in ('same_number', 'other_writing', 'one_character', 'same_day_total') and
        ${table.action} in ('warn', 'hold') and (${table.kind} <> 'same_number' or ${table.action} = 'hold')`,
    ),
  ],
)

const lookalikeAction = (name: string) => text(name, { enum: ["warn", "hold", "refuse"] }).notNull()

/** What a legal entity does with a bill that looks like another. Every change is a row; the last one counts. */
export const billLookalikeRules = billingSchema.table(
  "bill_lookalike_rules",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    sameNumber: text("same_number", { enum: ["hold", "refuse"] }).notNull(),
    otherWriting: lookalikeAction("other_writing"),
    oneCharacter: lookalikeAction("one_character"),
    sameDayTotal: lookalikeAction("same_day_total"),
    configuredBy: text("configured_by").notNull(),
    configuredAt: timestamp("configured_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("bill_lookalike_rules_latest_idx").on(table.tenantId, table.legalEntityId, table.id),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "bill_lookalike_rules_tenant_id_fkey",
    }),
    check(
      "bill_lookalike_rules_values_check",
      sql`${table.sameNumber} in ('hold', 'refuse') and
        ${table.otherWriting} in ('warn', 'hold', 'refuse') and
        ${table.oneCharacter} in ('warn', 'hold', 'refuse') and
        ${table.sameDayTotal} in ('warn', 'hold', 'refuse')`,
    ),
  ],
)

/**
 * What a legal entity decided for one supplier instead of its own settings (ADR-0264). Every change is a row, and
 * the last one of a supplier counts through its last day; a row without one ends the exception. A case that is null
 * follows the legal entity. Another setting, such as the tolerance, can become a column here.
 */
export const billExceptions = billingSchema.table(
  "bill_exceptions",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    partyId: uuid("party_id").notNull(),
    sameNumber: text("same_number", { enum: ["hold", "refuse"] }),
    otherWriting: text("other_writing", { enum: ["warn", "hold", "refuse"] }),
    oneCharacter: text("one_character", { enum: ["warn", "hold", "refuse"] }),
    sameDayTotal: text("same_day_total", { enum: ["warn", "hold", "refuse"] }),
    validTo: date("valid_to", { mode: "string" }),
    reason: text("reason").notNull(),
    configuredBy: text("configured_by").notNull(),
    configuredAt: timestamp("configured_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("bill_exceptions_latest_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.partyId,
      table.id,
    ),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "bill_exceptions_party_fkey",
    }),
    check(
      "bill_exceptions_values_check",
      sql`${table.reason} <> '' and coalesce(${table.sameNumber} in ('hold', 'refuse'), true) and
        coalesce(${table.otherWriting} in ('warn', 'hold', 'refuse'), true) and
        coalesce(${table.oneCharacter} in ('warn', 'hold', 'refuse'), true) and
        coalesce(${table.sameDayTotal} in ('warn', 'hold', 'refuse'), true)`,
    ),
    check(
      "bill_exceptions_content_check",
      sql`(${table.validTo} is not null) =
        (num_nonnulls(${table.sameNumber}, ${table.otherWriting}, ${table.oneCharacter}, ${table.sameDayTotal}) > 0)`,
    ),
  ],
)

/** How far a bill of a legal entity may differ before its payment waits; without a row the defaults count. */
export const billTolerances = billingSchema.table(
  "bill_tolerances",
  {
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    percent: numeric("percent", { precision: 5, scale: 2 }).notNull(),
    amount: money("amount"),
    configuredBy: text("configured_by").notNull(),
    configuredAt: timestamp("configured_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.legalEntityId] }),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "bill_tolerances_tenant_id_fkey",
    }).onDelete("cascade"),
    check(
      "bill_tolerances_values_check",
      sql`${table.percent} between 0 and 100 and ${table.amount} >= 0`,
    ),
  ],
)

/**
 * The bill an approval was asked for before bills were posted with their difference (ADR-0260). Kept as
 * evidence; nothing writes here any more. Rows are never changed; an approval request is Approvals' own, so it has no key here.
 */
export const billVarianceRequests = billingSchema.table(
  "bill_variance_requests",
  {
    tenantId: uuid("tenant_id").notNull(),
    approvalRequestId: uuid("approval_request_id").notNull(),
    billId: uuid("bill_id").notNull(),
    /** The order, date, supplier's reference, and lines, written the same way every time. */
    content: text("content").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.approvalRequestId] }),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "bill_variance_requests_tenant_id_fkey",
    }).onDelete("cascade"),
    check("bill_variance_requests_content_check", sql`${table.content} <> ''`),
  ],
)

/**
 * What is done with goods that were billed and never came (ADR-0263). A row changes once, when it is posted
 * after its approval; the approval itself is Approvals' own.
 */
export const missingGoodsClearings = billingSchema.table(
  "missing_goods_clearings",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    purchaseOrderId: uuid("purchase_order_id").notNull(),
    partyId: uuid("party_id").notNull(),
    /** The supplier owes the value, or it is lost. */
    outcome: text("outcome", { enum: ["claim", "loss"] }).notNull(),
    reason: text("reason").notNull(),
    value: money("value"),
    /** Input tax of the units, for whoever reviews the tax return; nothing is posted for it. */
    inputTax: money("input_tax"),
    requestedBy: text("requested_by").notNull(),
    createdAt: createdAt(),
    postingDate: date("posting_date", { mode: "string" }),
    journalEntryId: uuid("journal_entry_id"),
    postedBy: text("posted_by"),
  },
  (table) => [
    unique("missing_goods_clearings_tenant_id_id_key").on(table.tenantId, table.id),
    index("missing_goods_clearings_entity_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.createdAt,
    ),
    index("missing_goods_clearings_order_idx").on(table.tenantId, table.purchaseOrderId),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "missing_goods_clearings_legal_entity_fkey",
    }),
    check(
      "missing_goods_clearings_values_check",
      sql`${table.outcome} in ('claim', 'loss') and ${table.reason} <> '' and ${table.value} >= 0 and
        ${table.inputTax} >= 0`,
    ),
    check(
      "missing_goods_clearings_posted_check",
      sql`num_nonnulls(${table.postingDate}, ${table.journalEntryId}, ${table.postedBy}) in (0, 3)`,
    ),
  ],
)

/** The units of a clearing at the price of the order. Rows never change. */
export const missingGoodsClearingLines = billingSchema.table(
  "missing_goods_clearing_lines",
  {
    tenantId: uuid("tenant_id").notNull(),
    clearingId: uuid("clearing_id").notNull(),
    purchaseOrderLineId: uuid("purchase_order_line_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    unitPrice: money("unit_price"),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.clearingId, table.purchaseOrderLineId] }),
    foreignKey({
      columns: [table.tenantId, table.clearingId],
      foreignColumns: [missingGoodsClearings.tenantId, missingGoodsClearings.id],
      name: "missing_goods_clearing_lines_clearing_fkey",
    }),
    check(
      "missing_goods_clearing_lines_values_check",
      sql`${table.quantity} > 0 and ${table.unitPrice} >= 0`,
    ),
  ],
)

/**
 * Which billed units a clearing is about, with their input tax and what the tax code said of it that day
 * (ADR-0265). Rows never change.
 */
export const missingGoodsClearingBills = billingSchema.table(
  "missing_goods_clearing_bills",
  {
    tenantId: uuid("tenant_id").notNull(),
    clearingId: uuid("clearing_id").notNull(),
    purchaseOrderLineId: uuid("purchase_order_line_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    invoiceLineId: uuid("invoice_line_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    inputTax: money("input_tax"),
    undelivered: text("undelivered", { enum: ["review", "stays", "falls_away"] }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.clearingId, table.invoiceLineId] }),
    foreignKey({
      columns: [table.tenantId, table.clearingId, table.purchaseOrderLineId],
      foreignColumns: [
        missingGoodsClearingLines.tenantId,
        missingGoodsClearingLines.clearingId,
        missingGoodsClearingLines.purchaseOrderLineId,
      ],
      name: "missing_goods_clearing_bills_line_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
      name: "missing_goods_clearing_bills_invoice_fkey",
    }),
    check(
      "missing_goods_clearing_bills_values_check",
      sql`${table.quantity} > 0 and ${table.inputTax} >= 0 and
        ${table.undelivered} in ('review', 'stays', 'falls_away')`,
    ),
  ],
)

/** Units of a clearing that came after all, were credited, or were taken back by a person. Rows never change. */
export const missingGoodsUndoings = billingSchema.table(
  "missing_goods_undoings",
  {
    tenantId: uuid("tenant_id").notNull(),
    undoingId: uuid("undoing_id").notNull(),
    clearingId: uuid("clearing_id").notNull(),
    purchaseOrderLineId: uuid("purchase_order_line_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    cause: text("cause", { enum: ["arrival", "credit", "person"] }).notNull(),
    reason: text("reason"),
    postingDate: date("posting_date", { mode: "string" }).notNull(),
    undoneBy: text("undone_by").notNull(),
    journalEntryId: uuid("journal_entry_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.undoingId, table.purchaseOrderLineId] }),
    index("missing_goods_undoings_line_idx").on(
      table.tenantId,
      table.clearingId,
      table.purchaseOrderLineId,
    ),
    foreignKey({
      columns: [table.tenantId, table.clearingId, table.purchaseOrderLineId],
      foreignColumns: [
        missingGoodsClearingLines.tenantId,
        missingGoodsClearingLines.clearingId,
        missingGoodsClearingLines.purchaseOrderLineId,
      ],
      name: "missing_goods_undoings_line_fkey",
    }),
    check(
      "missing_goods_undoings_values_check",
      sql`${table.quantity} > 0 and ${table.cause} in ('arrival', 'credit', 'person') and
        (${table.cause} = 'person') = (${table.reason} is not null)`,
    ),
  ],
)

/** The billed units that an undoing put back, with the input tax that came back with them. Rows never change. */
export const missingGoodsUndoingBills = billingSchema.table(
  "missing_goods_undoing_bills",
  {
    tenantId: uuid("tenant_id").notNull(),
    undoingId: uuid("undoing_id").notNull(),
    clearingId: uuid("clearing_id").notNull(),
    invoiceLineId: uuid("invoice_line_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    inputTax: money("input_tax"),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.undoingId, table.invoiceLineId] }),
    index("missing_goods_undoing_bills_clearing_idx").on(
      table.tenantId,
      table.clearingId,
      table.invoiceLineId,
    ),
    foreignKey({
      columns: [table.tenantId, table.clearingId, table.invoiceLineId],
      foreignColumns: [
        missingGoodsClearingBills.tenantId,
        missingGoodsClearingBills.clearingId,
        missingGoodsClearingBills.invoiceLineId,
      ],
      name: "missing_goods_undoing_bills_bill_fkey",
    }),
    check(
      "missing_goods_undoing_bills_values_check",
      sql`${table.quantity} > 0 and ${table.inputTax} >= 0`,
    ),
  ],
)
