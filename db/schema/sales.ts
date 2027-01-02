import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  bigint,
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

import { tenants } from "./auth.ts"
import { createdAt, id, money, numberText, updatedAt } from "./common.ts"
import { legalEntities, partyRelationships } from "./party.ts"
import { products } from "./product.ts"
import { taxCodes } from "./tax.ts"

export const salesSchema = pgSchema("sales")

export const quotationStatus = salesSchema.enum("quotation_status", [
  "draft",
  "sent",
  "accepted",
  "rejected",
  "expired",
])

export const orderStatus = salesSchema.enum("order_status", ["draft", "confirmed", "cancelled"])

export const invoiceBasis = salesSchema.enum("invoice_basis", ["delivery", "proof"])

/** An invoice for each order, or one for all deliveries of a month (ADR-0200). */
export const invoiceCadence = salesSchema.enum("invoice_cadence", ["order", "month"])

export const returnOrigin = salesSchema.enum("return_origin", ["difference", "customer"])

export const returnStatus = salesSchema.enum("return_status", [
  "requested",
  "accepted",
  "closed",
  "cancelled",
])

export const returnResolution = salesSchema.enum("return_resolution", ["credit", "replace", "none"])

/** The tenant's own grouping of customers, such as retail or government (ADR-0186). */
export const customerGroups = salesSchema.table(
  "customer_groups",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("customer_groups_tenant_id_id_key").on(table.tenantId, table.id),
    uniqueIndex("customer_groups_name_key").on(table.tenantId, sql`lower(${table.name})`),
    check(
      "customer_groups_name_check",
      sql`${table.name} = btrim(${table.name}) and char_length(${table.name}) between 1 and 60`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "customer_groups_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/** What a customer is searched by; the index and the query have to use the same expression. */
export const customerSearchText = (table: {
  readonly name: AnyPgColumn
  readonly email: AnyPgColumn
}) => sql`(${table.name} || ' ' || ${table.email})`

export const customers = salesSchema.table(
  "customers",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    // Customer role of a party in a legal entity (ADR-0099); null on customers created before it.
    partyId: uuid("party_id"),
    partyRelationshipId: uuid("party_relationship_id"),
    legalEntityId: uuid("legal_entity_id"),
    priceListId: uuid("price_list_id"),
    customerGroupId: uuid("customer_group_id"),
    // The most this customer may owe on open invoices, confirmed orders included; null means no limit.
    creditLimit: numeric("credit_limit", { precision: 24, scale: 2 }),
    // What an order of this customer is invoiced on (ADR-0200): the delivery, or its proof.
    invoiceBasis: invoiceBasis("invoice_basis").notNull().default("delivery"),
    invoiceCadence: invoiceCadence("invoice_cadence").notNull().default("order"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("customers_tenant_id_id_key").on(table.tenantId, table.id),
    // How a name is searched: by the start of its words (ADR-0201).
    index("customers_search_idx").using(
      "gin",
      sql`system.search_vector(${customerSearchText(table)})`,
    ),
    // The customers of a legal entity by name, and the fields that filter them (SAL-LIST-2).
    index("customers_list_name_idx").on(table.tenantId, table.legalEntityId, table.name, table.id),
    index("customers_list_group_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.customerGroupId,
    ),
    // The customers that a party is, in every legal entity (ADR-0317).
    index("customers_party_idx")
      .on(table.tenantId, table.partyId)
      .where(sql`${table.partyId} is not null`),
    unique("customers_tenant_party_relationship_key").on(table.tenantId, table.partyRelationshipId),
    foreignKey({
      columns: [table.tenantId, table.customerGroupId],
      foreignColumns: [customerGroups.tenantId, customerGroups.id],
      name: "customers_customer_group_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.partyRelationshipId],
      foreignColumns: [partyRelationships.tenantId, partyRelationships.id],
      name: "customers_party_relationship_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "customers_legal_entity_fkey",
    }),
    check(
      "customers_party_role_check",
      sql`(${table.partyId} is null and ${table.partyRelationshipId} is null and ${table.legalEntityId} is null) or
      (${table.partyId} is not null and ${table.partyRelationshipId} is not null and ${table.legalEntityId} is not null)`,
    ),
    check(
      "customers_credit_limit_check",
      sql`${table.creditLimit} is null or ${table.creditLimit} >= 0`,
    ),
    unique("customers_tenant_email_key").on(table.tenantId, table.email),
    check(
      "customers_email_normalization_check",
      sql`${table.email} = lower(btrim(${table.email})) and ${table.email} ~ '[^[:space:]]'`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "customers_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

export const quotations = salesSchema.table(
  "quotations",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    customerId: uuid("customer_id").notNull(),
    status: quotationStatus("status").notNull().default("draft"),
    total: money("total"),
    // The customer's legal entity from the first draft on; null when the customer has none.
    legalEntityId: uuid("legal_entity_id"),
    validUntil: date("valid_until", { mode: "string" }),
    currency: text("currency"),
    // ADR-0095 number, allocated when the quotation is sent; null while it is a draft.
    number: text("number"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    // Who drafted it, and so does not approve it (ADR-0195). Null on quotations from before it was kept.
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
    unique("quotations_tenant_id_id_key").on(table.tenantId, table.id),
    index("quotations_tenant_number_idx").on(table.tenantId, table.number),
    // The list, the newest first, and the fields that filter it (SAL-LIST-1).
    index("quotations_list_newest_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.createdAt,
      table.id,
    ),
    index("quotations_list_status_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.status,
      table.createdAt,
      table.id,
    ),
    index("quotations_list_customer_idx").on(table.tenantId, table.legalEntityId, table.customerId),
    index("quotations_list_valid_idx").on(table.tenantId, table.legalEntityId, table.validUntil),
    index("quotations_list_total_idx").on(table.tenantId, table.legalEntityId, table.total),
    index("quotations_list_search_idx").using(
      "gin",
      sql`system.search_vector(${numberText(table)})`,
    ),
    unique("quotations_tenant_id_id_customer_id_key").on(
      table.tenantId,
      table.id,
      table.customerId,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "quotations_tenant_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: "quotations_tenant_customer_fkey",
    }),
    check("quotations_draft_revision_check", sql`${table.draftRevision} >= 1`),
    check("quotations_total_check", sql`${table.total} >= 0`),
    check("quotations_currency_check", sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      "quotations_draft_number_check",
      sql`${table.status} <> 'draft' or ${table.number} is null`,
    ),
  ],
)

export const orders = salesSchema.table(
  "orders",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    customerId: uuid("customer_id").notNull(),
    quotationId: uuid("quotation_id"),
    status: orderStatus("status").notNull().default("draft"),
    confirmationIdempotencyKey: text("confirmation_idempotency_key"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    currency: text("currency"),
    receivableTermId: uuid("receivable_term_id"),
    receivableTermName: text("receivable_term_name"),
    receivableNetDays: integer("receivable_net_days"),
    // The customer's basis when the order was confirmed (ADR-0200).
    invoiceBasis: invoiceBasis("invoice_basis").notNull().default("delivery"),
    total: money("total"),
    // The customer's legal entity from the first draft on (ADR-0187); null when the customer has none,
    // and on orders confirmed before it was recorded.
    legalEntityId: uuid("legal_entity_id"),
    // The highest discount of a line against the price list when the order was drafted, and what it was
    // compared with (ADR-0214). Who confirms it reads the same facts that were approved.
    discountPercent: numeric("discount_percent", { precision: 5, scale: 2 }).notNull().default("0"),
    priceBasis: text("price_basis", { enum: ["quotation", "listed", "unlisted"] })
      .notNull()
      .default("unlisted"),
    createdBy: text("created_by"),
    // How often the draft was written, what the last write said, and who changed it (ADR-0293). Whoever
    // changed it does not approve it either.
    draftRevision: integer("draft_revision").notNull().default(1),
    draftHash: text("draft_hash"),
    draftChangedBy: text("draft_changed_by").array().notNull().default([]),
    // ADR-0095 number, allocated when the order is confirmed; null while it is a draft, and for a
    // customer without a legal entity.
    number: text("number"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("orders_tenant_id_id_key").on(table.tenantId, table.id),
    check("orders_currency_check", sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      "orders_price_basis_check",
      sql`${table.priceBasis} in ('quotation', 'listed', 'unlisted') and ${table.discountPercent} between 0 and 100`,
    ),
    check(
      "orders_receivable_terms_check",
      sql`(${table.receivableNetDays} is null and ${table.receivableTermId} is null and ${table.receivableTermName} is null) or
        (${table.receivableNetDays} is not null and ${table.receivableNetDays} between 0 and 3650
          and ${table.status} <> 'draft'
          and ((${table.receivableTermId} is null and ${table.receivableTermName} is null and ${table.receivableNetDays} = 0)
            or (${table.receivableTermId} is not null and ${table.receivableTermName} is not null)))`,
    ),
    index("orders_tenant_number_idx").on(table.tenantId, table.number),
    // The list, the newest first, and the fields that filter it (SAL-LIST-1).
    index("orders_list_newest_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.createdAt,
      table.id,
    ),
    index("orders_list_status_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.status,
      table.createdAt,
      table.id,
    ),
    index("orders_list_customer_idx").on(table.tenantId, table.legalEntityId, table.customerId),
    index("orders_list_confirmed_idx").on(table.tenantId, table.legalEntityId, table.confirmedAt),
    index("orders_list_total_idx").on(table.tenantId, table.legalEntityId, table.total),
    index("orders_list_search_idx").using("gin", sql`system.search_vector(${numberText(table)})`),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "orders_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "orders_tenant_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: "orders_tenant_customer_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.quotationId],
      foreignColumns: [quotations.tenantId, quotations.id],
      name: "orders_tenant_quotation_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.quotationId, table.customerId],
      foreignColumns: [quotations.tenantId, quotations.id, quotations.customerId],
      name: "orders_tenant_quotation_customer_fkey",
    }),
    unique("orders_tenant_confirmation_idempotency_key").on(
      table.tenantId,
      table.confirmationIdempotencyKey,
    ),
    check("orders_draft_revision_check", sql`${table.draftRevision} >= 1`),
    check("orders_total_check", sql`${table.total} >= 0`),
    check("orders_draft_number_check", sql`${table.status} <> 'draft' or ${table.number} is null`),
    check(
      "orders_confirmation_state_check",
      sql`(${table.status} = 'draft' and ${table.confirmedAt} is null) or
      (${table.status} = 'confirmed' and ${table.confirmedAt} is not null) or
      (${table.status} = 'cancelled')`,
    ),
    check(
      "orders_confirmation_metadata_check",
      sql`(${table.status} = 'draft' and ${table.confirmationIdempotencyKey} is null) or
      (${table.status} in ('confirmed', 'cancelled') and
        ${table.confirmationIdempotencyKey} is not null and
        ${table.confirmationIdempotencyKey} ~ '[^[:space:]]' and
        ${table.confirmedAt} is not null)`,
    ),
  ],
)

export const orderLines = salesSchema.table(
  "order_lines",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    orderId: uuid("order_id").notNull(),
    itemId: uuid("item_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    unitPrice: money("unit_price").notNull(),
    /** What this line is for, beyond the product: a stage of the work, a place, a period (ADR-0231). */
    description: text("description"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("order_lines_tenant_id_id_key").on(table.tenantId, table.id),
    unique("order_lines_tenant_order_id_key").on(table.tenantId, table.orderId, table.id),
    index("order_lines_tenant_order_idx").on(table.tenantId, table.orderId),
    // Which documents contain a product, and how much of it.
    index("order_lines_product_idx").on(table.tenantId, table.itemId, table.quantity),
    foreignKey({
      columns: [table.tenantId, table.orderId],
      foreignColumns: [orders.tenantId, orders.id],
      name: "order_lines_tenant_order_fkey",
    }).onDelete("cascade"),
    check("order_lines_description_check", sql`${table.description} ~ '\\S'`),
    check("order_lines_quantity_check", sql`${table.quantity} > 0`),
    check("order_lines_unit_price_check", sql`${table.unitPrice} >= 0`),
  ],
)

export const priceLists = salesSchema.table(
  "price_lists",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    name: text("name").notNull(),
    currency: text("currency").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("price_lists_tenant_id_id_key").on(table.tenantId, table.id),
    unique("price_lists_tenant_name_key").on(table.tenantId, table.name),
    check("price_lists_currency_check", sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      "price_lists_name_check",
      sql`${table.name} = btrim(${table.name}) and ${table.name} ~ '[^[:space:]]'`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "price_lists_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/**
 * A dated price of a product on a list (ADR-0181). A regular price applies from `effective_from`
 * until a later regular one starts; a temporary price also has a last day, `effective_to`, and wins
 * over the regular one until then. A null `unit_price` means the product has no price.
 */
export const priceListItems = salesSchema.table(
  "price_list_items",
  {
    /** Names this start of a price for imports; saving the same start date again makes a new one. */
    id: uuid("id")
      .notNull()
      .default(sql`uuidv7()`),
    tenantId: uuid("tenant_id").notNull(),
    priceListId: uuid("price_list_id").notNull(),
    productId: uuid("product_id").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    effectiveTo: date("effective_to", { mode: "string" }),
    temporary: boolean("temporary")
      .notNull()
      .generatedAlwaysAs(sql`effective_to is not null`),
    unitPrice: numeric("unit_price", { precision: 24, scale: 2 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.tenantId,
        table.priceListId,
        table.productId,
        table.effectiveFrom,
        table.temporary,
      ],
    }),
    unique("price_list_items_tenant_id_id_key").on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.priceListId],
      foreignColumns: [priceLists.tenantId, priceLists.id],
      name: "price_list_items_price_list_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
      name: "price_list_items_product_fkey",
    }),
    check("price_list_items_unit_price_check", sql`${table.unitPrice} >= 0`),
    check("price_list_items_period_check", sql`${table.effectiveTo} >= ${table.effectiveFrom}`),
  ],
)

/** Priced lines of a quotation; the quotation total is their sum. */
export const quotationLines = salesSchema.table(
  "quotation_lines",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    quotationId: uuid("quotation_id").notNull(),
    productId: uuid("product_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    listPrice: money("list_price"),
    discountPercent: numeric("discount_percent", { precision: 5, scale: 2 }).notNull().default("0"),
    unitPrice: money("unit_price"),
    taxCodeId: uuid("tax_code_id"),
    /** What this line is for, beyond the product: a stage of the work, a place, a period (ADR-0231). */
    description: text("description"),
    createdAt: createdAt(),
  },
  (table) => [
    index("quotation_lines_tenant_quotation_idx").on(table.tenantId, table.quotationId),
    // Which documents contain a product, and how much of it.
    index("quotation_lines_product_idx").on(table.tenantId, table.productId, table.quantity),
    foreignKey({
      columns: [table.tenantId, table.quotationId],
      foreignColumns: [quotations.tenantId, quotations.id],
      name: "quotation_lines_quotation_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
      name: "quotation_lines_product_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.taxCodeId],
      foreignColumns: [taxCodes.tenantId, taxCodes.id],
      name: "quotation_lines_tax_code_fkey",
    }),
    check("quotation_lines_description_check", sql`${table.description} ~ '\\S'`),
    check("quotation_lines_quantity_check", sql`${table.quantity} > 0`),
    check(
      "quotation_lines_price_check",
      sql`${table.listPrice} >= 0 and ${table.unitPrice} >= 0 and ${table.discountPercent} between 0 and 100`,
    ),
  ],
)

/** Pricing and tax terms of an order line, fixed when the line is created. */
export const orderLineTerms = salesSchema.table(
  "order_line_terms",
  {
    tenantId: uuid("tenant_id").notNull(),
    orderLineId: uuid("order_line_id").notNull(),
    listPrice: money("list_price"),
    discountPercent: numeric("discount_percent", { precision: 5, scale: 2 }).notNull().default("0"),
    taxCodeId: uuid("tax_code_id"),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.orderLineId] }),
    foreignKey({
      columns: [table.tenantId, table.orderLineId],
      foreignColumns: [orderLines.tenantId, orderLines.id],
      name: "order_line_terms_order_line_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.taxCodeId],
      foreignColumns: [taxCodes.tenantId, taxCodes.id],
      name: "order_line_terms_tax_code_fkey",
    }),
    check(
      "order_line_terms_price_check",
      sql`${table.listPrice} >= 0 and ${table.discountPercent} between 0 and 100`,
    ),
  ],
)

/** Delivery evidence for a confirmed order; Inventory records the stock movement (ADR-0101). */
export const deliveries = salesSchema.table(
  "deliveries",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    // Null when it carries goods of several orders (ADR-0281). Every read of the orders goes to the lines.
    orderId: uuid("order_id"),
    legalEntityId: uuid("legal_entity_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    number: text("number").notNull(),
    deliveryDate: date("delivery_date", { mode: "string" }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("deliveries_tenant_id_id_key").on(table.tenantId, table.id),
    index("deliveries_tenant_number_idx").on(table.tenantId, table.number),
    index("deliveries_tenant_order_idx").on(table.tenantId, table.orderId),
    // The list, the newest first, and the fields that filter it (SAL-LIST-1).
    index("deliveries_list_newest_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.deliveryDate,
      table.id,
    ),
    index("deliveries_list_warehouse_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.warehouseId,
    ),
    index("deliveries_list_search_idx").using(
      "gin",
      sql`system.search_vector(${numberText(table)})`,
    ),
    unique("deliveries_legal_entity_number_key").on(
      table.tenantId,
      table.legalEntityId,
      table.number,
    ),
    foreignKey({
      columns: [table.tenantId, table.orderId],
      foreignColumns: [orders.tenantId, orders.id],
      name: "deliveries_order_fkey",
    }),
  ],
)

export const deliveryLines = salesSchema.table(
  "delivery_lines",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    deliveryId: uuid("delivery_id").notNull(),
    orderId: uuid("order_id").notNull(),
    orderLineId: uuid("order_line_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("delivery_lines_delivery_order_line_key").on(
      table.tenantId,
      table.deliveryId,
      table.orderLineId,
    ),
    index("delivery_lines_order_line_idx").on(table.tenantId, table.orderLineId),
    index("delivery_lines_order_idx").on(table.tenantId, table.orderId, table.deliveryId),
    foreignKey({
      columns: [table.tenantId, table.deliveryId],
      foreignColumns: [deliveries.tenantId, deliveries.id],
      name: "delivery_lines_delivery_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.orderId, table.orderLineId],
      foreignColumns: [orderLines.tenantId, orderLines.orderId, orderLines.id],
      name: "delivery_lines_order_line_fkey",
    }),
    check("delivery_lines_quantity_check", sql`${table.quantity} > 0`),
  ],
)

/** What a customer received of one delivery (ADR-0200). It never changes the delivery. */
export const deliveryProofs = salesSchema.table(
  "delivery_proofs",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    // Null like that of its delivery.
    orderId: uuid("order_id"),
    deliveryId: uuid("delivery_id").notNull(),
    receivedOn: date("received_on", { mode: "string" }).notNull(),
    receivedBy: text("received_by").notNull(),
    /** Where the signed paper or the carrier's record is found. */
    evidence: text("evidence"),
    note: text("note"),
    recordedBy: text("recorded_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("delivery_proofs_tenant_id_id_key").on(table.tenantId, table.id),
    unique("delivery_proofs_delivery_key").on(table.tenantId, table.deliveryId),
    index("delivery_proofs_order_idx").on(table.tenantId, table.orderId),
    foreignKey({
      columns: [table.tenantId, table.deliveryId],
      foreignColumns: [deliveries.tenantId, deliveries.id],
      name: "delivery_proofs_delivery_fkey",
    }),
  ],
)

export const deliveryProofLines = salesSchema.table(
  "delivery_proof_lines",
  {
    tenantId: uuid("tenant_id").notNull(),
    proofId: uuid("proof_id").notNull(),
    deliveryId: uuid("delivery_id").notNull(),
    orderLineId: uuid("order_line_id").notNull(),
    delivered: bigint("delivered", { mode: "string" }).notNull(),
    received: bigint("received", { mode: "string" }).notNull(),
    /** Why less was received than delivered. */
    reason: text("reason"),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.proofId, table.orderLineId] }),
    foreignKey({
      columns: [table.tenantId, table.proofId],
      foreignColumns: [deliveryProofs.tenantId, deliveryProofs.id],
      name: "delivery_proof_lines_proof_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.deliveryId, table.orderLineId],
      foreignColumns: [deliveryLines.tenantId, deliveryLines.deliveryId, deliveryLines.orderLineId],
      name: "delivery_proof_lines_delivery_line_fkey",
    }),
    check(
      "delivery_proof_lines_received_check",
      sql`${table.received} between 0 and ${table.delivered}`,
    ),
    check(
      "delivery_proof_lines_reason_check",
      sql`(${table.received} < ${table.delivered}) = (${table.reason} is not null)`,
    ),
  ],
)

/**
 * What becomes of delivered units a customer did not receive or does not keep (ADR-0200): whether
 * the goods come back, and whether the customer gets credit, other units, or nothing.
 */
export const customerReturns = salesSchema.table(
  "customer_returns",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    orderId: uuid("order_id").notNull(),
    deliveryId: uuid("delivery_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    number: text("number").notNull(),
    /** A difference in the proof of delivery, or goods the customer received and sends back. */
    origin: returnOrigin("origin").notNull(),
    status: returnStatus("status").notNull().default("requested"),
    requestedOn: date("requested_on", { mode: "string" }).notNull(),
    reason: text("reason").notNull(),
    requestedBy: text("requested_by").notNull(),
    acceptedBy: text("accepted_by"),
    acceptedOn: date("accepted_on", { mode: "string" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("customer_returns_tenant_id_id_key").on(table.tenantId, table.id),
    unique("customer_returns_tenant_delivery_id_key").on(
      table.tenantId,
      table.deliveryId,
      table.id,
    ),
    index("customer_returns_order_idx").on(table.tenantId, table.orderId),
    // The returns of a legal entity, the newest first (SAL-LIST-3).
    index("customer_returns_list_newest_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.requestedOn,
      table.id,
    ),
    index("customer_returns_list_search_idx").using(
      "gin",
      sql`system.search_vector(${numberText(table)})`,
    ),
    unique("customer_returns_legal_entity_number_key").on(
      table.tenantId,
      table.legalEntityId,
      table.number,
    ),
    foreignKey({
      columns: [table.tenantId, table.deliveryId],
      foreignColumns: [deliveries.tenantId, deliveries.id],
      name: "customer_returns_delivery_fkey",
    }),
    check(
      "customer_returns_accepted_check",
      sql`(${table.status} in ('accepted', 'closed')) = (${table.acceptedOn} is not null)
        and (${table.acceptedOn} is null) = (${table.acceptedBy} is null)`,
    ),
  ],
)

export const customerReturnLines = salesSchema.table(
  "customer_return_lines",
  {
    tenantId: uuid("tenant_id").notNull(),
    returnId: uuid("return_id").notNull(),
    deliveryId: uuid("delivery_id").notNull(),
    orderLineId: uuid("order_line_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    goodsBack: boolean("goods_back").notNull(),
    resolution: returnResolution("resolution").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.returnId, table.orderLineId] }),
    foreignKey({
      columns: [table.tenantId, table.deliveryId, table.returnId],
      foreignColumns: [customerReturns.tenantId, customerReturns.deliveryId, customerReturns.id],
      name: "customer_return_lines_return_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.deliveryId, table.orderLineId],
      foreignColumns: [deliveryLines.tenantId, deliveryLines.deliveryId, deliveryLines.orderLineId],
      name: "customer_return_lines_delivery_line_fkey",
    }),
    check("customer_return_lines_quantity_check", sql`${table.quantity} > 0`),
    check(
      "customer_return_lines_goods_check",
      sql`${table.resolution} <> 'none' or not ${table.goodsBack}`,
    ),
  ],
)

/** One arrival of returned goods; Inventory records the stock movement. */
export const customerReturnReceipts = salesSchema.table(
  "customer_return_receipts",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    returnId: uuid("return_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    receivedOn: date("received_on", { mode: "string" }).notNull(),
    receivedBy: text("received_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("customer_return_receipts_tenant_id_id_key").on(table.tenantId, table.id),
    index("customer_return_receipts_return_idx").on(table.tenantId, table.returnId),
    foreignKey({
      columns: [table.tenantId, table.returnId],
      foreignColumns: [customerReturns.tenantId, customerReturns.id],
      name: "customer_return_receipts_return_fkey",
    }),
  ],
)

export const customerReturnReceiptLines = salesSchema.table(
  "customer_return_receipt_lines",
  {
    tenantId: uuid("tenant_id").notNull(),
    receiptId: uuid("receipt_id").notNull(),
    returnId: uuid("return_id").notNull(),
    orderLineId: uuid("order_line_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.receiptId, table.orderLineId] }),
    index("customer_return_receipt_lines_return_idx").on(table.tenantId, table.returnId),
    foreignKey({
      columns: [table.tenantId, table.receiptId],
      foreignColumns: [customerReturnReceipts.tenantId, customerReturnReceipts.id],
      name: "customer_return_receipt_lines_receipt_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.returnId, table.orderLineId],
      foreignColumns: [
        customerReturnLines.tenantId,
        customerReturnLines.returnId,
        customerReturnLines.orderLineId,
      ],
      name: "customer_return_receipt_lines_line_fkey",
    }),
    check("customer_return_receipt_lines_quantity_check", sql`${table.quantity} > 0`),
  ],
)

/**
 * Asks a customer to pay part of an order before its invoice (ADR-0200). It posts nothing; what was
 * received against the order comes from Settlement.
 */
export const orderAdvanceRequests = salesSchema.table(
  "order_advance_requests",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    orderId: uuid("order_id").notNull(),
    amount: money("amount"),
    dueOn: date("due_on", { mode: "string" }).notNull(),
    /** No delivery of the order is recorded until the money has come in. */
    holdsDelivery: boolean("holds_delivery").notNull(),
    requestedBy: text("requested_by").notNull(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    index("order_advance_requests_order_idx").on(table.tenantId, table.orderId),
    foreignKey({
      columns: [table.tenantId, table.orderId],
      foreignColumns: [orders.tenantId, orders.id],
      name: "order_advance_requests_order_fkey",
    }),
    check("order_advance_requests_amount_check", sql`${table.amount} > 0`),
  ],
)

/**
 * The day a customer asked for an order line, and the day it was promised (ADR-0221). A new day is a new
 * row with its reason; the highest version of a kind is the one that counts.
 */
export const orderLineDates = salesSchema.table(
  "order_line_dates",
  {
    tenantId: uuid("tenant_id").notNull(),
    orderLineId: uuid("order_line_id").notNull(),
    kind: text("kind", { enum: ["requested", "promised"] }).notNull(),
    version: integer("version").notNull(),
    dueOn: date("due_on", { mode: "string" }).notNull(),
    /** Why the day is another one than before; the first needs none. */
    reason: text("reason"),
    recordedBy: text("recorded_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.orderLineId, table.kind, table.version] }),
    foreignKey({
      columns: [table.tenantId, table.orderLineId],
      foreignColumns: [orderLines.tenantId, orderLines.id],
      name: "order_line_dates_line_fkey",
    }),
    index("order_line_dates_due_idx").on(table.tenantId, table.kind, table.dueOn),
    check("order_line_dates_kind_check", sql`${table.kind} in ('requested', 'promised')`),
    check(
      "order_line_dates_reason_check",
      sql`${table.version} = 1 or (${table.version} > 1 and coalesce(${table.reason}, '') ~ '[^[:space:]]')`,
    ),
  ],
)

/**
 * What an order line will not deliver any more (ADR-0222). The ordered quantity stays what the customer
 * ordered; a line is closed once, for all that was open then.
 */
export const orderLineClosings = salesSchema.table(
  "order_line_closings",
  {
    tenantId: uuid("tenant_id").notNull(),
    orderLineId: uuid("order_line_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    reason: text("reason").notNull(),
    closedBy: text("closed_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.orderLineId] }),
    foreignKey({
      columns: [table.tenantId, table.orderLineId],
      foreignColumns: [orderLines.tenantId, orderLines.id],
      name: "order_line_closings_line_fkey",
    }),
    check("order_line_closings_quantity_check", sql`${table.quantity} > 0`),
    check("order_line_closings_reason_check", sql`${table.reason} ~ '[^[:space:]]'`),
  ],
)
