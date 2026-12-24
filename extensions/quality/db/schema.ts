import { sql } from "drizzle-orm"
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"

// An extension owns its own schema and migration chain, and never imports core tables or keeps
// a foreign key into them: tenant, item, and warehouse are plain identifiers (ADR-0136).
const id = () =>
  uuid("id")
    .default(sql`uuidv7()`)
    .primaryKey()

const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()

export const qualitySchema = pgSchema("quality")

export const inspectionStatus = qualitySchema.enum("inspection_status", [
  /** Waits for someone to inspect the goods. */
  "open",
  /** Decided, and waits for the second function to release. */
  "proposed",
  /** The decision was carried out; nothing about it changes any more. */
  "decided",
])

export const partOutcome = qualitySchema.enum("part_outcome", ["accept", "reject", "return"])

/** What an item asks of its inspections (ADR-0197). An item without a rule arrives available. */
export const inspectionRules = qualitySchema.table(
  "inspection_rules",
  {
    tenantId: uuid("tenant_id").notNull(),
    itemId: uuid("item_id").notNull(),
    onReceipt: boolean("on_receipt").notNull(),
    secondRelease: boolean("second_release").notNull(),
    characteristics: jsonb("characteristics").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.itemId] }),
    check(
      "inspection_rules_characteristics_check",
      sql`jsonb_typeof(${table.characteristics}) = 'array'`,
    ),
  ],
)

/** Goods that wait for a decision, with the rule as it was when they came. */
export const inspections = qualitySchema.table(
  "inspections",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    itemId: uuid("item_id").notNull(),
    number: text("number").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    /** The lots or serials of a tracked item. */
    identity: jsonb("identity"),
    status: inspectionStatus("status").notNull().default("open"),
    /** The document that brought the goods; null when a person asked for the inspection. */
    sourceType: text("source_type"),
    sourceId: uuid("source_id"),
    reason: text("reason").notNull(),
    secondRelease: boolean("second_release").notNull(),
    characteristics: jsonb("characteristics").notNull(),
    openedBy: text("opened_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("inspections_tenant_id_id_key").on(table.tenantId, table.id),
    unique("inspections_number_key").on(table.tenantId, table.legalEntityId, table.number),
    index("inspections_item_idx").on(table.tenantId, table.itemId, table.status),
    check("inspections_quantity_check", sql`${table.quantity} > 0`),
    check(
      "inspections_source_check",
      sql`(${table.sourceType} is null) = (${table.sourceId} is null)`,
    ),
    check(
      "inspections_characteristics_check",
      sql`jsonb_typeof(${table.characteristics}) = 'array'`,
    ),
  ],
)

/** What was found and decided. One that the second function refused stays, and a new one follows. */
export const inspectionDecisions = qualitySchema.table(
  "inspection_decisions",
  {
    /** The subject of the second function's approval. */
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    inspectionId: uuid("inspection_id").notNull(),
    /** How many units were looked at; a sample is fewer than the quantity. */
    checkedQuantity: bigint("checked_quantity", { mode: "string" }).notNull(),
    results: jsonb("results").notNull(),
    note: text("note"),
    decidedBy: text("decided_by").notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }).defaultNow().notNull(),
    /** When the stock changed its condition by this decision, and who carried it out. */
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    appliedBy: text("applied_by"),
  },
  (table) => [
    unique("inspection_decisions_tenant_id_id_key").on(table.tenantId, table.id),
    index("inspection_decisions_inspection_idx").on(table.tenantId, table.inspectionId),
    foreignKey({
      columns: [table.tenantId, table.inspectionId],
      foreignColumns: [inspections.tenantId, inspections.id],
      name: "inspection_decisions_inspection_fkey",
    }),
    check("inspection_decisions_checked_check", sql`${table.checkedQuantity} > 0`),
    check("inspection_decisions_results_check", sql`jsonb_typeof(${table.results}) = 'array'`),
    check(
      "inspection_decisions_applied_check",
      sql`(${table.appliedAt} is null) = (${table.appliedBy} is null)`,
    ),
  ],
)

export const inspectionDecisionParts = qualitySchema.table(
  "inspection_decision_parts",
  {
    tenantId: uuid("tenant_id").notNull(),
    decisionId: uuid("decision_id").notNull(),
    position: integer("position").notNull(),
    outcome: partOutcome("outcome").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    identity: jsonb("identity"),
    reason: text("reason"),
    /** One of the tenant's stock condition reasons. */
    reasonCode: text("reason_code"),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.decisionId, table.position] }),
    foreignKey({
      columns: [table.tenantId, table.decisionId],
      foreignColumns: [inspectionDecisions.tenantId, inspectionDecisions.id],
      name: "inspection_decision_parts_decision_fkey",
    }),
    check("inspection_decision_parts_quantity_check", sql`${table.quantity} > 0`),
    // Goods are not refused without saying why.
    check(
      "inspection_decision_parts_reason_check",
      sql`${table.outcome} = 'accept' or ${table.reason} is not null`,
    ),
  ],
)
