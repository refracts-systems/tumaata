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
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"

import { tenants } from "./auth.ts"
import { createdAt, id, money, updatedAt } from "./common.ts"
import { branches, legalEntities } from "./party.ts"

export const inventorySchema = pgSchema("inventory")

export const itemTracking = inventorySchema.enum("item_tracking", ["none", "lot", "serial"])

export const serialStatus = inventorySchema.enum("serial_status", [
  "in_stock",
  "issued",
  "returned_to_supplier",
  "missing",
  /** Named otherwise, or not at all, by a later assignment while it was on hand (ADR-0196). */
  "renamed",
])

/** Whether stock may be used (ADR-0197). The list is closed: each condition has fixed behavior. */
export const stockCondition = inventorySchema.enum("stock_condition", [
  "available",
  "inspection",
  "blocked",
])

export const reservationStatus = inventorySchema.enum("reservation_status", [
  "active",
  "released",
  "fulfilled",
])

export const movementKind = inventorySchema.enum("movement_kind", [
  "receipt",
  "issue",
  "reservation",
  "release",
])

export const transferStatus = inventorySchema.enum("transfer_status", [
  "draft",
  "confirmed",
  "completed",
])

export const warehouses = inventorySchema.table(
  "warehouses",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    primaryBranchId: uuid("primary_branch_id"),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("warehouses_tenant_id_id_key").on(table.tenantId, table.id),
    unique("warehouses_tenant_legal_entity_id_key").on(
      table.tenantId,
      table.legalEntityId,
      table.id,
    ),
    unique("warehouses_tenant_name_key").on(table.tenantId, table.name),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "warehouses_tenant_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "warehouses_tenant_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId, table.primaryBranchId],
      foreignColumns: [branches.tenantId, branches.legalEntityId, branches.id],
      name: "warehouses_tenant_legal_entity_branch_fkey",
    }),
  ],
)

/** What an item is searched by; the index and the query have to use the same expression. */
export const itemSearchText = (table: { readonly sku: AnyPgColumn; readonly name: AnyPgColumn }) =>
  sql`(${table.sku} || ' ' || ${table.name})`

export const items = inventorySchema.table(
  "items",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    sku: text("sku").notNull(),
    name: text("name").notNull(),
    unitOfMeasure: text("unit_of_measure").notNull().default("EA"),
    // Whether stock of this item has an identity: a lot, or a serial per unit (ADR-0131).
    tracking: itemTracking("tracking").notNull().default("none"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("items_tenant_id_id_key").on(table.tenantId, table.id),
    unique("items_tenant_sku_key").on(table.tenantId, table.sku),
    // How a name is searched: by the start of its words (ADR-0201).
    index("items_search_idx").using("gin", sql`system.search_vector(${itemSearchText(table)})`),
    // The stock list by the name of the item (INV-LIST-1).
    index("items_list_name_idx").on(table.tenantId, table.name, table.id),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "items_tenant_id_fkey",
    }).onDelete("cascade"),
    check(
      "items_unit_of_measure_check",
      sql`${table.unitOfMeasure} <> '' and
      ${table.unitOfMeasure} = upper(trim(${table.unitOfMeasure})) and
      ${table.unitOfMeasure} ~ '^[A-Z][A-Z0-9_-]*$'`,
    ),
  ],
)

export const stockBalances = inventorySchema.table(
  "stock_balances",
  {
    tenantId: uuid("tenant_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    itemId: uuid("item_id").notNull(),
    onHand: bigint("on_hand", { mode: "string" }).notNull().default("0"),
    reserved: bigint("reserved", { mode: "string" }).notNull().default("0"),
    /** On hand, but not usable (ADR-0197); what is left of on hand is in condition `available`. */
    inspection: bigint("inspection", { mode: "string" }).notNull().default("0"),
    blocked: bigint("blocked", { mode: "string" }).notNull().default("0"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.warehouseId, table.itemId] }),
    index("stock_balances_item_idx").on(table.tenantId, table.itemId, table.warehouseId),
    foreignKey({
      columns: [table.tenantId, table.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
      name: "stock_balances_warehouse_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.itemId],
      foreignColumns: [items.tenantId, items.id],
      name: "stock_balances_item_fkey",
    }),
    check("stock_balances_on_hand_check", sql`${table.onHand} >= 0`),
    check(
      "stock_balances_reserved_check",
      sql`${table.reserved} >= 0 and ${table.reserved} <= ${table.onHand}`,
    ),
    check(
      "stock_balances_condition_check",
      sql`${table.inspection} >= 0 and ${table.blocked} >= 0 and
      ${table.inspection} + ${table.blocked} <= ${table.onHand}`,
    ),
  ],
)

export const stockTransfers = inventorySchema.table(
  "stock_transfers",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    sourceWarehouseId: uuid("source_warehouse_id").notNull(),
    destinationWarehouseId: uuid("destination_warehouse_id").notNull(),
    status: transferStatus("status").notNull().default("draft"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("stock_transfers_tenant_id_id_key").on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId, table.sourceWarehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.legalEntityId, warehouses.id],
      name: "stock_transfers_source_warehouse_scope_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId, table.destinationWarehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.legalEntityId, warehouses.id],
      name: "stock_transfers_destination_warehouse_scope_fkey",
    }),
    check(
      "stock_transfers_distinct_warehouses_check",
      sql`${table.sourceWarehouseId} <> ${table.destinationWarehouseId}`,
    ),
    check(
      "stock_transfers_state_dates_check",
      sql`(${table.status} = 'draft' and ${table.confirmedAt} is null and ${table.completedAt} is null) or
      (${table.status} = 'confirmed' and ${table.confirmedAt} is not null and ${table.completedAt} is null) or
      (${table.status} = 'completed' and ${table.confirmedAt} is not null and ${table.completedAt} is not null)`,
    ),
  ],
)

export const stockTransferLines = inventorySchema.table(
  "stock_transfer_lines",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    transferId: uuid("transfer_id").notNull(),
    itemId: uuid("item_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    /** The lots or serials a tracked item's line moves (ADR-0137); null for an untracked item. */
    identity: jsonb("identity"),
    /** The condition the units leave in and arrive in (ADR-0197). */
    condition: stockCondition("condition").notNull().default("available"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("stock_transfer_lines_tenant_transfer_item_key").on(
      table.tenantId,
      table.transferId,
      table.itemId,
    ),
    foreignKey({
      columns: [table.tenantId, table.transferId],
      foreignColumns: [stockTransfers.tenantId, stockTransfers.id],
      name: "stock_transfer_lines_transfer_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.itemId],
      foreignColumns: [items.tenantId, items.id],
      name: "stock_transfer_lines_item_fkey",
    }),
    check("stock_transfer_lines_quantity_check", sql`${table.quantity} > 0`),
    check(
      "stock_transfer_lines_identity_check",
      sql`${table.identity} is null or jsonb_typeof(${table.identity}) = 'object'`,
    ),
  ],
)

export const reservations = inventorySchema.table(
  "reservations",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    itemId: uuid("item_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    idempotencyKey: text("idempotency_key"),
    status: reservationStatus("status").notNull().default("active"),
    /** The lots or serials a reservation of a tracked item holds (ADR-0140); null for a quantity. */
    identity: jsonb("identity"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("reservations_tenant_idempotency_key").on(table.tenantId, table.idempotencyKey),
    unique("reservations_tenant_id_id_key").on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.warehouseId, table.itemId],
      foreignColumns: [stockBalances.tenantId, stockBalances.warehouseId, stockBalances.itemId],
      name: "reservations_balance_fkey",
    }),
    check("reservations_quantity_check", sql`${table.quantity} > 0`),
    check(
      "reservations_identity_check",
      sql`${table.identity} is null or jsonb_typeof(${table.identity}) = 'object'`,
    ),
  ],
)

export const movements = inventorySchema.table(
  "movements",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    itemId: uuid("item_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    kind: movementKind("kind").notNull(),
    /** The condition the units had or arrived in (ADR-0197). */
    condition: stockCondition("condition").notNull().default("available"),
    referenceId: uuid("reference_id"),
    unitOfMeasure: text("unit_of_measure"),
    reason: text("reason"),
    idempotencyKey: text("idempotency_key"),
    /** The lots or serials an adjustment of a tracked item named (ADR-0137); else null. */
    identity: jsonb("identity"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
      name: "movements_warehouse_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.itemId],
      foreignColumns: [items.tenantId, items.id],
      name: "movements_item_fkey",
    }),
    // The movements, the newest first, of all warehouses, of one, and of one item (INV-LIST-2).
    index("movements_list_newest_idx").on(table.tenantId, table.createdAt, table.id),
    index("movements_list_warehouse_idx").on(
      table.tenantId,
      table.warehouseId,
      table.createdAt,
      table.id,
    ),
    index("movements_list_item_idx").on(table.tenantId, table.itemId, table.createdAt, table.id),
    unique("movements_tenant_idempotency_key").on(table.tenantId, table.idempotencyKey),
    unique("movements_tenant_id_id_key").on(table.tenantId, table.id),
    check("movements_quantity_check", sql`${table.quantity} <> 0`),
    check(
      "movements_condition_check",
      sql`${table.condition} = 'available' or ${table.kind} in ('receipt', 'issue')`,
    ),
    check(
      "movements_identity_check",
      sql`${table.identity} is null or jsonb_typeof(${table.identity}) = 'object'`,
    ),
    check(
      "movements_kind_quantity_sign_check",
      sql`(${table.kind} in ('receipt', 'reservation') and ${table.quantity} > 0) or
      (${table.kind} in ('issue', 'release') and ${table.quantity} < 0)`,
    ),
    check(
      "movements_correction_metadata_check",
      sql`(${table.idempotencyKey} is null and ${table.unitOfMeasure} is null and ${table.reason} is null) or
      (${table.idempotencyKey} is not null and ${table.unitOfMeasure} is not null and
        ${table.unitOfMeasure} ~ '^[A-Z][A-Z0-9_-]*$' and ${table.reason} is not null and
        ${table.reason} <> '' and ${table.kind} in ('receipt', 'issue'))`,
    ),
  ],
)

/** Who closed or reopened the stock days of a legal entity; the last one stands (ADR-0192). */
export const stockDayChanges = inventorySchema.table(
  "stock_day_changes",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    number: integer("number").notNull(),
    action: text("action", { enum: ["closed", "reopened"] }).notNull(),
    day: date("day", { mode: "string" }).notNull(),
    /** Stock of this day and every earlier one is closed. */
    closedThrough: date("closed_through", { mode: "string" }).notNull(),
    /** The moment the last closed day ends by the entity's clock. */
    closedUntil: timestamp("closed_until", { withTimezone: true }).notNull(),
    timeZone: text("time_zone").notNull(),
    reason: text("reason"),
    actedBy: text("acted_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("stock_day_changes_number_key").on(table.tenantId, table.legalEntityId, table.number),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "stock_day_changes_legal_entity_fkey",
    }),
    check(
      "stock_day_changes_action_check",
      sql`(${table.action} = 'closed' and ${table.closedThrough} = ${table.day}) or
      (${table.action} = 'reopened' and ${table.closedThrough} = ${table.day} - 1 and ${table.reason} is not null)`,
    ),
  ],
)

/** Why a tenant holds or releases stock, such as "recall" (ADR-0197). A reason carries no behavior. */
export const stockConditionReasons = inventorySchema.table(
  "stock_condition_reasons",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    code: text("code").notNull(),
    label: text("label").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.code] }),
    check("stock_condition_reasons_code_check", sql`${table.code} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check(
      "stock_condition_reasons_label_check",
      sql`${table.label} = btrim(${table.label}) and length(${table.label}) between 1 and 120`,
    ),
  ],
)

/**
 * Stock on hand that went from one condition to another (ADR-0197). It is no movement: nothing
 * enters, leaves, or changes value. Never edited or deleted.
 */
export const stockConditionChanges = inventorySchema.table(
  "stock_condition_changes",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    itemId: uuid("item_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    fromCondition: stockCondition("from_condition").notNull(),
    toCondition: stockCondition("to_condition").notNull(),
    /** The lots or serials of a tracked item; null for an untracked item. */
    identity: jsonb("identity"),
    reason: text("reason").notNull(),
    /** One of the tenant's own reasons, for reports; the text says what happened. */
    reasonCode: text("reason_code"),
    /** The document that asked for it, when one did. */
    sourceType: text("source_type"),
    sourceId: uuid("source_id"),
    changedBy: text("changed_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("stock_condition_changes_item_idx").on(table.tenantId, table.itemId, table.warehouseId),
    foreignKey({
      columns: [table.tenantId, table.warehouseId, table.itemId],
      foreignColumns: [stockBalances.tenantId, stockBalances.warehouseId, stockBalances.itemId],
      name: "stock_condition_changes_balance_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.reasonCode],
      foreignColumns: [stockConditionReasons.tenantId, stockConditionReasons.code],
      name: "stock_condition_changes_reason_fkey",
    }),
    check("stock_condition_changes_quantity_check", sql`${table.quantity} > 0`),
    check(
      "stock_condition_changes_conditions_check",
      sql`${table.fromCondition} <> ${table.toCondition}`,
    ),
    check(
      "stock_condition_changes_identity_check",
      sql`${table.identity} is null or jsonb_typeof(${table.identity}) = 'object'`,
    ),
    check(
      "stock_condition_changes_source_check",
      sql`(${table.sourceType} is null) = (${table.sourceId} is null)`,
    ),
  ],
)

/** The document that gave the stock on hand of an item its lots or serials (ADR-0196). */
export const identityAssignments = inventorySchema.table(
  "identity_assignments",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    itemId: uuid("item_id").notNull(),
    number: integer("number").notNull(),
    /** How the item was tracked until this document, and from it on. */
    fromTracking: itemTracking("from_tracking").notNull().default("none"),
    tracking: itemTracking("tracking").notNull(),
    reason: text("reason").notNull(),
    countedBy: text("counted_by").notNull(),
    postedBy: text("posted_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("identity_assignments_tenant_id_id_key").on(table.tenantId, table.id),
    unique("identity_assignments_number_key").on(table.tenantId, table.number),
    foreignKey({
      columns: [table.tenantId, table.itemId],
      foreignColumns: [items.tenantId, items.id],
      name: "identity_assignments_item_fkey",
    }),
    check("identity_assignments_tracking_check", sql`${table.tracking} <> ${table.fromTracking}`),
  ],
)

/** What an assignment named in a warehouse; a warehouse may take several lines. */
export const identityAssignmentLines = inventorySchema.table(
  "identity_assignment_lines",
  {
    tenantId: uuid("tenant_id").notNull(),
    assignmentId: uuid("assignment_id").notNull(),
    position: integer("position").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    /** Null when the document turned tracking off. */
    identity: jsonb("identity"),
    /** What the units were called until then; null when they had no name. */
    replaces: jsonb("replaces"),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.assignmentId, table.position] }),
    foreignKey({
      columns: [table.tenantId, table.assignmentId],
      foreignColumns: [identityAssignments.tenantId, identityAssignments.id],
      name: "identity_assignment_lines_assignment_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
      name: "identity_assignment_lines_warehouse_fkey",
    }),
    check("identity_assignment_lines_quantity_check", sql`${table.quantity} > 0`),
    check(
      "identity_assignment_lines_identity_check",
      sql`(${table.identity} is not null or ${table.replaces} is not null) and
      jsonb_typeof(${table.identity}) = 'object' and jsonb_typeof(${table.replaces}) = 'object'`,
    ),
  ],
)

/** Moving-average valuation per legal entity and item (ADR-0100). */
export const itemValuations = inventorySchema.table(
  "item_valuations",
  {
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    itemId: uuid("item_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull().default("0"),
    value: money("value").default("0"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.legalEntityId, table.itemId] }),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "item_valuations_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.itemId],
      foreignColumns: [items.tenantId, items.id],
      name: "item_valuations_item_fkey",
    }),
    check(
      "item_valuations_amounts_check",
      sql`${table.quantity} >= 0 and ${table.value} >= 0 and (${table.quantity} > 0 or ${table.value} = 0)`,
    ),
  ],
)

/** The value each valued stock movement added or removed, with the journal that posted it. */
export const valuationEntries = inventorySchema.table(
  "valuation_entries",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    itemId: uuid("item_id").notNull(),
    movementId: uuid("movement_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    value: money("value"),
    sourceType: text("source_type").notNull(),
    sourceId: uuid("source_id").notNull(),
    journalEntryId: uuid("journal_entry_id"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("valuation_entries_movement_key").on(table.tenantId, table.movementId),
    // One entry per item and direction: a count of a tracked item can lose one lot and gain another.
    uniqueIndex("valuation_entries_source_item_direction_key").on(
      table.tenantId,
      table.sourceType,
      table.sourceId,
      table.itemId,
      sql`(${table.quantity} > 0)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.movementId],
      foreignColumns: [movements.tenantId, movements.id],
      name: "valuation_entries_movement_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId, table.itemId],
      foreignColumns: [
        itemValuations.tenantId,
        itemValuations.legalEntityId,
        itemValuations.itemId,
      ],
      name: "valuation_entries_valuation_fkey",
    }),
    check(
      "valuation_entries_sign_check",
      sql`(${table.quantity} > 0 and ${table.value} >= 0) or (${table.quantity} < 0 and ${table.value} <= 0)`,
    ),
    check("valuation_entries_source_check", sql`${table.sourceType} ~ '^[a-z][a-z0-9_.]*$'`),
  ],
)

/**
 * The approved starting position of an item in a warehouse at cutover, with the source value and
 * the one-time revaluation to moving average (ADR-0118). A warehouse and item are opened once.
 */
export const openingStockPositions = inventorySchema.table(
  "opening_stock_positions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    itemId: uuid("item_id").notNull(),
    movementId: uuid("movement_id").notNull(),
    /** The business date the position is as of: the cutoff the source totals were taken at. */
    cutoffDate: date("cutoff_date", { mode: "string" }).notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    /** The value the source reports: the amount to clear against the migration clearing account. */
    sourceValue: money("source_value"),
    /** Signed: the moving-average value less the source value. */
    adjustment: money("adjustment").default("0"),
    adjustmentName: text("adjustment_name"),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvalReference: text("approval_reference"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("opening_stock_positions_warehouse_item_key").on(
      table.tenantId,
      table.warehouseId,
      table.itemId,
    ),
    unique("opening_stock_positions_movement_key").on(table.tenantId, table.movementId),
    foreignKey({
      columns: [table.tenantId, table.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
      name: "opening_stock_positions_warehouse_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.itemId],
      foreignColumns: [items.tenantId, items.id],
      name: "opening_stock_positions_item_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.movementId],
      foreignColumns: [movements.tenantId, movements.id],
      name: "opening_stock_positions_movement_fkey",
    }),
    check(
      "opening_stock_positions_amounts_check",
      sql`${table.quantity} > 0 and ${table.sourceValue} >= 0 and
      ${table.sourceValue} + ${table.adjustment} >= 0`,
    ),
    check(
      "opening_stock_positions_approval_check",
      sql`(${table.adjustmentName} is null and ${table.approvedBy} is null and
        ${table.approvedAt} is null and ${table.approvalReference} is null and
        ${table.adjustment} = 0) or
      (${table.adjustmentName} ~ '[^[:space:]]' and ${table.approvedBy} ~ '[^[:space:]]' and
        ${table.approvedAt} is not null and ${table.approvalReference} ~ '[^[:space:]]')`,
    ),
  ],
)

/** A lot of a tracked item: a code unique per item, with an expiry that delivery and reserving check. */
export const lots = inventorySchema.table(
  "lots",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    itemId: uuid("item_id").notNull(),
    code: text("code").notNull(),
    expiryDate: date("expiry_date", { mode: "string" }),
    producedOn: date("produced_on", { mode: "string" }),
    /** The last day it may leave without being tested again (ADR-0226). */
    retestOn: date("retest_on", { mode: "string" }),
    /** What the supplier calls the lot, when the code is not theirs. */
    supplierLot: text("supplier_lot"),
    createdAt: createdAt(),
  },
  (table) => [
    index("lots_supplier_lot_idx")
      .on(table.tenantId, table.supplierLot)
      .where(sql`${table.supplierLot} is not null`),
    check("lots_dates_check", sql`${table.producedOn} <= ${table.expiryDate}`),
    check(
      "lots_retest_check",
      sql`${table.producedOn} <= ${table.retestOn} and ${table.retestOn} <= ${table.expiryDate}`,
    ),
    check(
      "lots_supplier_lot_check",
      sql`${table.supplierLot} = btrim(${table.supplierLot}) and length(${table.supplierLot}) between 1 and 64`,
    ),
    unique("lots_tenant_id_id_key").on(table.tenantId, table.id),
    unique("lots_tenant_item_code_key").on(table.tenantId, table.itemId, table.code),
    check(
      "lots_code_check",
      sql`${table.code} = btrim(${table.code}) and length(${table.code}) between 1 and 64`,
    ),
    foreignKey({
      columns: [table.tenantId, table.itemId],
      foreignColumns: [items.tenantId, items.id],
      name: "lots_item_fkey",
    }),
  ],
)

/**
 * What a lot was recorded with until somebody corrected it or tested it again, and why (ADR-0217,
 * ADR-0226). Only added to.
 */
export const lotCorrections = inventorySchema.table(
  "lot_corrections",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    expiryDateBefore: date("expiry_date_before", { mode: "string" }),
    producedOnBefore: date("produced_on_before", { mode: "string" }),
    retestOnBefore: date("retest_on_before", { mode: "string" }),
    supplierLotBefore: text("supplier_lot_before"),
    reason: text("reason").notNull(),
    /** The document that tested the lot; null when a person wrote the change. */
    sourceType: text("source_type"),
    sourceId: uuid("source_id"),
    correctedBy: text("corrected_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("lot_corrections_lot_idx").on(table.tenantId, table.lotId),
    check(
      "lot_corrections_source_check",
      sql`(${table.sourceType} is null) = (${table.sourceId} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.lotId],
      foreignColumns: [lots.tenantId, lots.id],
      name: "lot_corrections_lot_fkey",
    }),
    check("lot_corrections_reason_check", sql`${table.reason} ~ '[^[:space:]]'`),
  ],
)

/**
 * A lot that is held in every warehouse (ADR-0197). While a hold is open none of the lot is available,
 * also what arrives later. Only its end is ever written to it.
 */
export const lotHolds = inventorySchema.table(
  "lot_holds",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    /** The condition the units are held in. */
    condition: stockCondition("condition").notNull(),
    reason: text("reason").notNull(),
    reasonCode: text("reason_code"),
    heldBy: text("held_by").notNull(),
    createdAt: createdAt(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedBy: text("ended_by"),
    endReason: text("end_reason"),
    endReasonCode: text("end_reason_code"),
  },
  (table) => [
    uniqueIndex("lot_holds_open_key")
      .on(table.tenantId, table.lotId)
      .where(sql`${table.endedAt} is null`),
    index("lot_holds_lot_idx").on(table.tenantId, table.lotId),
    foreignKey({
      columns: [table.tenantId, table.lotId],
      foreignColumns: [lots.tenantId, lots.id],
      name: "lot_holds_lot_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.reasonCode],
      foreignColumns: [stockConditionReasons.tenantId, stockConditionReasons.code],
      name: "lot_holds_reason_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.endReasonCode],
      foreignColumns: [stockConditionReasons.tenantId, stockConditionReasons.code],
      name: "lot_holds_end_reason_fkey",
    }),
    check("lot_holds_condition_check", sql`${table.condition} <> 'available'`),
    check(
      "lot_holds_end_check",
      sql`(${table.endedAt} is null) = (${table.endedBy} is null) and
      (${table.endedAt} is null) = (${table.endReason} is null) and
      (${table.endReasonCode} is null or ${table.endedAt} is not null)`,
    ),
  ],
)

/**
 * What a warehouse holds of one lot, and how much of it reservations hold (ADR-0140); the item's
 * balance is the sum over its lots.
 */
export const lotBalances = inventorySchema.table(
  "lot_balances",
  {
    tenantId: uuid("tenant_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    onHand: bigint("on_hand", { mode: "string" }).notNull().default("0"),
    reserved: bigint("reserved", { mode: "string" }).notNull().default("0"),
    inspection: bigint("inspection", { mode: "string" }).notNull().default("0"),
    blocked: bigint("blocked", { mode: "string" }).notNull().default("0"),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.warehouseId, table.lotId] }),
    check("lot_balances_on_hand_check", sql`${table.onHand} >= 0`),
    check(
      "lot_balances_reserved_check",
      sql`${table.reserved} >= 0 and ${table.reserved} <= ${table.onHand}`,
    ),
    check(
      "lot_balances_condition_check",
      sql`${table.inspection} >= 0 and ${table.blocked} >= 0 and
      ${table.inspection} + ${table.blocked} <= ${table.onHand}`,
    ),
    foreignKey({
      columns: [table.tenantId, table.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
      name: "lot_balances_warehouse_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.lotId],
      foreignColumns: [lots.tenantId, lots.id],
      name: "lot_balances_lot_fkey",
    }),
  ],
)

/** The lots a movement moved, signed like the movement (ADR-0131). */
export const lotMovements = inventorySchema.table(
  "lot_movements",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    movementId: uuid("movement_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    check("lot_movements_quantity_check", sql`${table.quantity} <> 0`),
    foreignKey({
      columns: [table.tenantId, table.movementId],
      foreignColumns: [movements.tenantId, movements.id],
      name: "lot_movements_movement_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.lotId],
      foreignColumns: [lots.tenantId, lots.id],
      name: "lot_movements_lot_fkey",
    }),
  ],
)

/** One serial unit: unique per item, always quantity one, with where it is and what issued it. */
export const serialUnits = inventorySchema.table(
  "serial_units",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    itemId: uuid("item_id").notNull(),
    serial: text("serial").notNull(),
    status: serialStatus("status").notNull().default("in_stock"),
    condition: stockCondition("condition").notNull().default("available"),
    warehouseId: uuid("warehouse_id"),
    receivedSourceType: text("received_source_type").notNull(),
    receivedSourceId: uuid("received_source_id").notNull(),
    issuedSourceType: text("issued_source_type"),
    issuedSourceId: uuid("issued_source_id"),
    issuedAt: timestamp("issued_at", { withTimezone: true }),
    /** The reservation holding this unit (ADR-0140); only a unit in stock can be held. */
    reservationId: uuid("reservation_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("serial_units_tenant_item_serial_key").on(table.tenantId, table.itemId, table.serial),
    // A part of a number finds the unit (ADR-0300).
    index("serial_units_search_idx").using(
      "gin",
      sql`system.search_number(${table.serial}) gin_trgm_ops`,
    ),
    check(
      "serial_units_serial_check",
      sql`${table.serial} = btrim(${table.serial}) and length(${table.serial}) between 1 and 64`,
    ),
    check(
      "serial_units_state_check",
      sql`(${table.status} = 'in_stock' and ${table.warehouseId} is not null and ${table.issuedSourceId} is null) or
      (${table.status} <> 'in_stock' and ${table.issuedSourceId} is not null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.itemId],
      foreignColumns: [items.tenantId, items.id],
      name: "serial_units_item_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.reservationId],
      foreignColumns: [reservations.tenantId, reservations.id],
      name: "serial_units_reservation_fkey",
    }),
    check(
      "serial_units_condition_check",
      sql`${table.condition} = 'available' or ${table.status} = 'in_stock'`,
    ),
    check(
      "serial_units_reservation_check",
      sql`${table.reservationId} is null or ${table.status} = 'in_stock'`,
    ),
  ],
)
