import { sql } from "drizzle-orm"
import {
  bigint,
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
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"

import { tenants } from "./auth.ts"
import { createdAt, id, money, numberText, updatedAt } from "./common.ts"
import { warehouses } from "./inventory.ts"
import { legalEntities, partyRelationships } from "./party.ts"
import { printLayoutVersions } from "./print-layouts.ts"
import { products } from "./product.ts"
import { taxCodes } from "./tax.ts"

export const procurementSchema = pgSchema("procurement")

/** An amount recorded only at confirmation, so null before it (ADR-0188). */
const confirmedMoney = (name: string) => numeric(name, { precision: 24, scale: 2 })

export const purchaseOrderStatus = procurementSchema.enum("purchase_order_status", [
  "draft",
  "confirmed",
  "cancelled",
])

export const supplierAccounts = procurementSchema.table(
  "supplier_accounts",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    supplierRelationshipId: uuid("supplier_relationship_id").notNull(),
    // The relationship's legal entity, which never changes, kept here so that a list can be limited to
    // it inside the query (ADR-0187). Null only on a row written by a server from before it existed.
    legalEntityId: uuid("legal_entity_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("supplier_accounts_tenant_id_id_key").on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "supplier_accounts_legal_entity_fkey",
    }),
    unique("supplier_accounts_tenant_supplier_relationship_key").on(
      table.tenantId,
      table.supplierRelationshipId,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "supplier_accounts_tenant_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.supplierRelationshipId],
      foreignColumns: [partyRelationships.tenantId, partyRelationships.id],
      name: "supplier_accounts_tenant_supplier_relationship_fkey",
    }),
  ],
)

export const purchaseOrders = procurementSchema.table(
  "purchase_orders",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    supplierAccountId: uuid("supplier_account_id").notNull(),
    status: purchaseOrderStatus("status").notNull().default("draft"),
    confirmationIdempotencyKey: text("confirmation_idempotency_key"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    // Before tax: approvals and their thresholds use it (ADR-0103).
    total: money("total"),
    // The estimated tax and the total with it, recorded at confirmation (ADR-0188). Null on a draft and
    // on an order confirmed before they were recorded.
    taxTotal: confirmedMoney("tax_total"),
    grandTotal: confirmedMoney("grand_total"),
    // What the order said when it was confirmed (ADR-0188). Null on one confirmed before it was kept.
    issuedSnapshot: jsonb("issued_snapshot"),
    // The print layout version active at confirmation (ADR-0173). Null without a layout.
    printLayoutVersionId: uuid("print_layout_version_id"),
    // What every amount on the order is stated in (ADR-0188). Null only on orders created before it
    // was recorded: a draft records it before it can be confirmed, a confirmed order never does.
    currency: text("currency"),
    // ADR-0095 number, allocated when the order is confirmed; null while it is a draft, and on
    // orders confirmed before orders were numbered.
    number: text("number"),
    // The supplier's legal entity, recorded when the order is drafted (ADR-0188): the scope of its
    // number and the filter of per-legal-entity reads. Null on orders confirmed before it existed.
    legalEntityId: uuid("legal_entity_id"),
    // Who drafted it, and so does not approve it (ADR-0195). Null on orders from before it was kept.
    createdBy: text("created_by"),
    // How often the draft was written, what the last write said, and who changed it (ADR-0293). Whoever
    // changed it does not approve it either.
    draftRevision: integer("draft_revision").notNull().default(1),
    draftHash: text("draft_hash"),
    draftChangedBy: text("draft_changed_by").array().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("purchase_orders_tenant_id_id_key").on(table.tenantId, table.id),
    index("purchase_orders_tenant_number_idx").on(table.tenantId, table.number),
    // The list, the newest first, and the fields that filter it (PRC-LIST-1).
    index("purchase_orders_list_newest_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.createdAt,
      table.id,
    ),
    index("purchase_orders_list_status_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.status,
      table.createdAt,
      table.id,
    ),
    index("purchase_orders_list_supplier_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.supplierAccountId,
    ),
    index("purchase_orders_list_confirmed_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.confirmedAt,
    ),
    index("purchase_orders_list_total_idx").on(table.tenantId, table.legalEntityId, table.total),
    index("purchase_orders_list_search_idx").using(
      "gin",
      sql`system.search_vector(${numberText(table)})`,
    ),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "purchase_orders_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "purchase_orders_tenant_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.supplierAccountId],
      foreignColumns: [supplierAccounts.tenantId, supplierAccounts.id],
      name: "purchase_orders_tenant_supplier_account_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId, table.printLayoutVersionId],
      foreignColumns: [
        printLayoutVersions.tenantId,
        printLayoutVersions.legalEntityId,
        printLayoutVersions.id,
      ],
      name: "purchase_orders_print_layout_version_fkey",
    }),
    check(
      "purchase_orders_print_layout_version_check",
      sql`${table.printLayoutVersionId} is null or ${table.status} <> 'draft'`,
    ),
    unique("purchase_orders_tenant_confirmation_idempotency_key").on(
      table.tenantId,
      table.confirmationIdempotencyKey,
    ),
    check("purchase_orders_draft_revision_check", sql`${table.draftRevision} >= 1`),
    check("purchase_orders_total_check", sql`${table.total} >= 0`),
    check(
      "purchase_orders_issued_snapshot_check",
      sql`${table.issuedSnapshot} is null or (${table.status} <> 'draft'
        and ${table.issuedSnapshot}->>'schemaVersion' = '2'
        and ${table.issuedSnapshot}->>'tenantId' = ${table.tenantId}::text
        and ${table.issuedSnapshot} #>> '{source,id}' = ${table.id}::text
        and ${table.issuedSnapshot} #>> '{payload,number}' is not distinct from ${table.number}) is true`,
    ),
    check(
      "purchase_orders_tax_check",
      sql`(${table.taxTotal} is null and ${table.grandTotal} is null) or
      (${table.status} <> 'draft' and ${table.taxTotal} >= 0 and
        ${table.grandTotal} is not null and ${table.grandTotal} = ${table.total} + ${table.taxTotal})`,
    ),
    check("purchase_orders_currency_check", sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      "purchase_orders_draft_number_check",
      sql`${table.status} <> 'draft' or ${table.number} is null`,
    ),
    check(
      "purchase_orders_confirmation_metadata_check",
      sql`(${table.status} = 'draft' and
        ${table.confirmationIdempotencyKey} is null and ${table.confirmedAt} is null) or
      (${table.status} in ('confirmed', 'cancelled') and
        ${table.confirmationIdempotencyKey} is not null and
        ${table.confirmationIdempotencyKey} ~ '[^[:space:]]' and
        ${table.confirmedAt} is not null)`,
    ),
  ],
)

export const purchaseOrderLines = procurementSchema.table(
  "purchase_order_lines",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    purchaseOrderId: uuid("purchase_order_id").notNull(),
    itemId: uuid("item_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    unitPrice: money("unit_price"),
    // The place in the order from 1, and the product's unit when it was drafted (ADR-0188). Null only on
    // the lines of an order confirmed before they were recorded.
    position: integer("position"),
    unitOfMeasure: text("unit_of_measure"),
    /** What this line is for, beyond the product: a stage of the work, a place, a period (ADR-0231). */
    description: text("description"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("purchase_order_lines_tenant_order_position_key").on(
      table.tenantId,
      table.purchaseOrderId,
      table.position,
    ),
    // Which documents contain a product, and how much of it.
    index("purchase_order_lines_product_idx").on(table.tenantId, table.itemId, table.quantity),
    check("purchase_order_lines_description_check", sql`${table.description} ~ '\\S'`),
    check("purchase_order_lines_position_check", sql`${table.position} >= 1`),
    check(
      "purchase_order_lines_unit_of_measure_check",
      sql`${table.unitOfMeasure} ~ '^[A-Z][A-Z0-9_-]*$'`,
    ),
    index("purchase_order_lines_tenant_order_idx").on(table.tenantId, table.purchaseOrderId),
    unique("purchase_order_lines_tenant_order_id_key").on(
      table.tenantId,
      table.purchaseOrderId,
      table.id,
    ),
    unique("purchase_order_lines_tenant_order_id_item_id_key").on(
      table.tenantId,
      table.purchaseOrderId,
      table.id,
      table.itemId,
    ),
    foreignKey({
      columns: [table.tenantId, table.purchaseOrderId],
      foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id],
      name: "purchase_order_lines_tenant_order_fkey",
    }).onDelete("cascade"),
    check("purchase_order_lines_quantity_check", sql`${table.quantity} > 0`),
    check("purchase_order_lines_unit_price_check", sql`${table.unitPrice} >= 0`),
  ],
)

export const purchaseReceipts = procurementSchema.table(
  "purchase_receipts",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    // Null when the receipt covers several orders (ADR-0281). Every read of the orders goes to the lines.
    purchaseOrderId: uuid("purchase_order_id"),
    warehouseId: uuid("warehouse_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    // That of its orders, which are all of one supplier, kept here so that a list can be limited to it.
    // Null only when the supplier's own is unknown.
    legalEntityId: uuid("legal_entity_id"),
    // ADR-0095 GR/ number, issued when the receipt is recorded; null on receipts recorded before it.
    number: text("number"),
    receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
    // The day the goods came in, as whoever recorded it said (ADR-0224); null on receipts from before.
    receivedOn: date("received_on", { mode: "string" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("purchase_receipts_tenant_id_id_key").on(table.tenantId, table.id),
    unique("purchase_receipts_tenant_idempotency_key").on(table.tenantId, table.idempotencyKey),
    index("purchase_receipts_tenant_order_idx").on(table.tenantId, table.purchaseOrderId),
    index("purchase_receipts_tenant_number_idx").on(table.tenantId, table.number),
    // The list, the newest first, and the fields that filter it (PRC-LIST-1).
    index("purchase_receipts_list_newest_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.receivedAt,
      table.id,
    ),
    index("purchase_receipts_list_warehouse_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.warehouseId,
    ),
    index("purchase_receipts_list_received_on_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.receivedOn,
    ),
    index("purchase_receipts_list_search_idx").using(
      "gin",
      sql`system.search_vector(${numberText(table)})`,
    ),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "purchase_receipts_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "purchase_receipts_tenant_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.purchaseOrderId],
      foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id],
      name: "purchase_receipts_tenant_purchase_order_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
      name: "purchase_receipts_tenant_warehouse_fkey",
    }),
    check("purchase_receipts_idempotency_key_check", sql`${table.idempotencyKey} ~ '[^[:space:]]'`),
  ],
)

export const purchaseReceiptLines = procurementSchema.table(
  "purchase_receipt_lines",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    receiptId: uuid("receipt_id").notNull(),
    purchaseOrderId: uuid("purchase_order_id").notNull(),
    purchaseOrderLineId: uuid("purchase_order_line_id").notNull(),
    itemId: uuid("item_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    unitOfMeasure: text("unit_of_measure").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("purchase_receipt_lines_tenant_id_id_key").on(table.tenantId, table.id),
    // Which documents contain a product, and how much of it.
    index("purchase_receipt_lines_product_idx").on(table.tenantId, table.itemId, table.quantity),
    unique("purchase_receipt_lines_tenant_receipt_line_key").on(
      table.tenantId,
      table.receiptId,
      table.purchaseOrderLineId,
    ),
    index("purchase_receipt_lines_tenant_order_line_idx").on(
      table.tenantId,
      table.purchaseOrderId,
      table.purchaseOrderLineId,
    ),
    foreignKey({
      columns: [table.tenantId, table.receiptId],
      foreignColumns: [purchaseReceipts.tenantId, purchaseReceipts.id],
      name: "purchase_receipt_lines_tenant_receipt_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.purchaseOrderId, table.purchaseOrderLineId, table.itemId],
      foreignColumns: [
        purchaseOrderLines.tenantId,
        purchaseOrderLines.purchaseOrderId,
        purchaseOrderLines.id,
        purchaseOrderLines.itemId,
      ],
      name: "purchase_receipt_lines_tenant_order_line_item_fkey",
    }),
    check("purchase_receipt_lines_quantity_check", sql`${table.quantity} > 0`),
    check(
      "purchase_receipt_lines_unit_of_measure_check",
      sql`${table.unitOfMeasure} <> '' and
      ${table.unitOfMeasure} = upper(trim(${table.unitOfMeasure})) and
      ${table.unitOfMeasure} ~ '^[A-Z][A-Z0-9_-]*$'`,
    ),
  ],
)

/** The price a supplier quotes for a product, used to price new purchase orders. */
export const supplierPrices = procurementSchema.table(
  "supplier_prices",
  {
    tenantId: uuid("tenant_id").notNull(),
    supplierAccountId: uuid("supplier_account_id").notNull(),
    productId: uuid("product_id").notNull(),
    unitPrice: money("unit_price"),
    // Null only on prices saved before ADR-0188; such a price is not used until it is saved again.
    currency: text("currency"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.supplierAccountId, table.productId] }),
    foreignKey({
      columns: [table.tenantId, table.supplierAccountId],
      foreignColumns: [supplierAccounts.tenantId, supplierAccounts.id],
      name: "supplier_prices_supplier_account_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
      name: "supplier_prices_product_fkey",
    }),
    check("supplier_prices_unit_price_check", sql`${table.unitPrice} >= 0`),
    check("supplier_prices_currency_check", sql`${table.currency} ~ '^[A-Z]{3}$'`),
  ],
)

/** Tax terms of a purchase order line, fixed when the line is created. */
export const purchaseOrderLineTerms = procurementSchema.table(
  "purchase_order_line_terms",
  {
    tenantId: uuid("tenant_id").notNull(),
    purchaseOrderId: uuid("purchase_order_id").notNull(),
    purchaseOrderLineId: uuid("purchase_order_line_id").notNull(),
    taxCodeId: uuid("tax_code_id"),
    // Computed by Tax at the date of the confirmation; an estimate, since the bill decides (ADR-0188).
    netAmount: confirmedMoney("net_amount"),
    taxRate: numeric("tax_rate", { precision: 7, scale: 4 }),
    taxAmount: confirmedMoney("tax_amount"),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.purchaseOrderLineId] }),
    check(
      "purchase_order_line_terms_tax_check",
      sql`num_nonnulls(${table.netAmount}, ${table.taxRate}, ${table.taxAmount}) in (0, 3) and
      ${table.netAmount} >= 0 and ${table.taxRate} between 0 and 100 and ${table.taxAmount} >= 0`,
    ),
    foreignKey({
      columns: [table.tenantId, table.purchaseOrderId, table.purchaseOrderLineId],
      foreignColumns: [
        purchaseOrderLines.tenantId,
        purchaseOrderLines.purchaseOrderId,
        purchaseOrderLines.id,
      ],
      name: "purchase_order_line_terms_line_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.taxCodeId],
      foreignColumns: [taxCodes.tenantId, taxCodes.id],
      name: "purchase_order_line_terms_tax_code_fkey",
    }),
  ],
)

/** Goods returned to the supplier: a correction of received quantity (ADR-0104). */
export const purchaseReturns = procurementSchema.table(
  "purchase_returns",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    purchaseOrderId: uuid("purchase_order_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    number: text("number").notNull(),
    returnDate: date("return_date", { mode: "string" }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("purchase_returns_tenant_id_id_key").on(table.tenantId, table.id),
    index("purchase_returns_tenant_number_idx").on(table.tenantId, table.number),
    // The returns to suppliers, the newest first (PRC-LIST-2).
    index("purchase_returns_list_newest_idx").on(table.tenantId, table.returnDate, table.id),
    index("purchase_returns_list_search_idx").using(
      "gin",
      sql`system.search_vector(${numberText(table)})`,
    ),
    unique("purchase_returns_tenant_order_id_key").on(
      table.tenantId,
      table.purchaseOrderId,
      table.id,
    ),
    foreignKey({
      columns: [table.tenantId, table.purchaseOrderId],
      foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id],
      name: "purchase_returns_purchase_order_fkey",
    }),
  ],
)

export const purchaseReturnLines = procurementSchema.table(
  "purchase_return_lines",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    returnId: uuid("return_id").notNull(),
    purchaseOrderId: uuid("purchase_order_id").notNull(),
    purchaseOrderLineId: uuid("purchase_order_line_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("purchase_return_lines_return_line_key").on(
      table.tenantId,
      table.returnId,
      table.purchaseOrderLineId,
    ),
    foreignKey({
      columns: [table.tenantId, table.purchaseOrderId, table.returnId],
      foreignColumns: [
        purchaseReturns.tenantId,
        purchaseReturns.purchaseOrderId,
        purchaseReturns.id,
      ],
      name: "purchase_return_lines_return_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.purchaseOrderId, table.purchaseOrderLineId],
      foreignColumns: [
        purchaseOrderLines.tenantId,
        purchaseOrderLines.purchaseOrderId,
        purchaseOrderLines.id,
      ],
      name: "purchase_return_lines_order_line_fkey",
    }),
    check("purchase_return_lines_quantity_check", sql`${table.quantity} > 0`),
  ],
)

/**
 * Who made a copy of an order that kept no snapshot, and what it had to leave out (ADR-0188 decision
 * 14). Append-only.
 */
export const purchaseOrderUnofficialPrints = procurementSchema.table(
  "purchase_order_unofficial_prints",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    purchaseOrderId: uuid("purchase_order_id").notNull(),
    printedBy: text("printed_by").notNull(),
    notRecorded: text("not_recorded").array().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("purchase_order_unofficial_prints_order_idx").on(table.tenantId, table.purchaseOrderId),
    foreignKey({
      columns: [table.tenantId, table.purchaseOrderId],
      foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id],
      name: "purchase_order_unofficial_prints_order_fkey",
    }),
    check(
      "purchase_order_unofficial_prints_printed_by_check",
      sql`${table.printedBy} ~ '[^[:space:]]'`,
    ),
  ],
)

/**
 * The day we asked for an order line, and the day the supplier promised it (ADR-0221). A new day is a
 * new row with its reason; the highest version of a kind is the one that counts.
 */
export const purchaseOrderLineDates = procurementSchema.table(
  "purchase_order_line_dates",
  {
    tenantId: uuid("tenant_id").notNull(),
    purchaseOrderId: uuid("purchase_order_id").notNull(),
    purchaseOrderLineId: uuid("purchase_order_line_id").notNull(),
    kind: text("kind", { enum: ["requested", "promised"] }).notNull(),
    version: integer("version").notNull(),
    dueOn: date("due_on", { mode: "string" }).notNull(),
    /** Why the day is another one than before; the first needs none. */
    reason: text("reason"),
    recordedBy: text("recorded_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.purchaseOrderLineId, table.kind, table.version] }),
    foreignKey({
      columns: [table.tenantId, table.purchaseOrderId, table.purchaseOrderLineId],
      foreignColumns: [
        purchaseOrderLines.tenantId,
        purchaseOrderLines.purchaseOrderId,
        purchaseOrderLines.id,
      ],
      name: "purchase_order_line_dates_line_fkey",
    }),
    index("purchase_order_line_dates_order_idx").on(table.tenantId, table.purchaseOrderId),
    index("purchase_order_line_dates_due_idx").on(table.tenantId, table.dueOn),
    check("purchase_order_line_dates_kind_check", sql`${table.kind} in ('requested', 'promised')`),
    check(
      "purchase_order_line_dates_reason_check",
      sql`${table.version} = 1 or (${table.version} > 1 and coalesce(${table.reason}, '') ~ '[^[:space:]]')`,
    ),
  ],
)

/**
 * What nobody waits for any more of a purchase order line (ADR-0222). The ordered quantity stays what we
 * ordered; a line is closed once, for all that was open then.
 */
export const purchaseOrderLineClosings = procurementSchema.table(
  "purchase_order_line_closings",
  {
    tenantId: uuid("tenant_id").notNull(),
    purchaseOrderId: uuid("purchase_order_id").notNull(),
    purchaseOrderLineId: uuid("purchase_order_line_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    reason: text("reason").notNull(),
    closedBy: text("closed_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.purchaseOrderLineId] }),
    foreignKey({
      columns: [table.tenantId, table.purchaseOrderId, table.purchaseOrderLineId],
      foreignColumns: [
        purchaseOrderLines.tenantId,
        purchaseOrderLines.purchaseOrderId,
        purchaseOrderLines.id,
      ],
      name: "purchase_order_line_closings_line_fkey",
    }),
    check("purchase_order_line_closings_quantity_check", sql`${table.quantity} > 0`),
    check("purchase_order_line_closings_reason_check", sql`${table.reason} ~ '[^[:space:]]'`),
  ],
)
