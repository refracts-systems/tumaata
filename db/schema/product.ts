import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  boolean,
  check,
  foreignKey,
  index,
  pgSchema,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core"

import { tenants } from "./auth.ts"
import { createdAt, id, updatedAt } from "./common.ts"

export const productSchema = pgSchema("product")

export const productType = productSchema.enum("product_type", [
  "stockable",
  "consumable",
  "service",
])

/** The product master that Sales, Procurement, Billing, and Inventory reference (ADR-0097). */
/** What a product is searched by; the index and the query have to use the same expression. */
export const productSearchText = (table: {
  readonly code: AnyPgColumn
  readonly name: AnyPgColumn
}) => sql`(${table.code} || ' ' || ${table.name})`

export const products = productSchema.table(
  "products",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    type: productType("type").notNull(),
    category: text("category"),
    unitOfMeasure: text("unit_of_measure").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("products_tenant_id_id_key").on(table.tenantId, table.id),
    unique("products_tenant_code_key").on(table.tenantId, table.code),
    // How a name is searched: by the start of its words (ADR-0201).
    index("products_search_idx").using(
      "gin",
      sql`system.search_vector(${productSearchText(table)})`,
    ),
    // The products by name, and by what the company calls their category.
    index("products_list_name_idx").on(table.tenantId, table.name, table.id),
    index("products_list_category_idx").on(table.tenantId, table.category),
    check(
      "products_code_check",
      sql`${table.code} = upper(btrim(${table.code})) and ${table.code} ~ '[^[:space:]]'`,
    ),
    check(
      "products_name_check",
      sql`${table.name} = btrim(${table.name}) and ${table.name} ~ '[^[:space:]]'`,
    ),
    check(
      "products_category_check",
      sql`${table.category} is null or (${table.category} = btrim(${table.category}) and ${table.category} ~ '[^[:space:]]')`,
    ),
    check("products_unit_of_measure_check", sql`${table.unitOfMeasure} ~ '^[A-Z][A-Z0-9_-]*$'`),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "products_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/** What a product was before each change, who changed it, and why (ADR-0220). Rows are only added. */
export const productChanges = productSchema.table(
  "product_changes",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    productId: uuid("product_id").notNull(),
    nameBefore: text("name_before").notNull(),
    categoryBefore: text("category_before"),
    activeBefore: boolean("active_before").notNull(),
    reason: text("reason").notNull(),
    changedBy: text("changed_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("product_changes_product_idx").on(table.tenantId, table.productId),
    check("product_changes_reason_check", sql`${table.reason} ~ '[^[:space:]]'`),
    foreignKey({
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
      name: "product_changes_product_fkey",
    }),
  ],
)
