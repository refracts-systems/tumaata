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

/** How closely goods are looked at, from the record of their supplier (ADR-0203). */
export const inspectionLevel = qualitySchema.enum("inspection_level", [
  "tightened",
  "normal",
  "relaxed",
])

export const partOutcome = qualitySchema.enum("part_outcome", ["accept", "reject", "return"])

/** What a rule asks, whether it is kept for an item or for a category. */
const ruleColumns = () => ({
  onReceipt: boolean("on_receipt").notNull(),
  secondRelease: boolean("second_release").notNull(),
  characteristics: jsonb("characteristics").notNull(),
  /** How many units to check by quantity; null leaves it to the inspector. */
  sampling: jsonb("sampling"),
  /** How a supplier's record changes the sample; null treats every supplier alike. */
  supplierLevels: jsonb("supplier_levels"),
})

const ruleChecks = (
  name: string,
  table: Record<"characteristics" | "sampling" | "supplierLevels", AnyPgColumn>,
) => [
  check(`${name}_characteristics_check`, sql`jsonb_typeof(${table.characteristics}) = 'array'`),
  check(`${name}_sampling_check`, sql`jsonb_typeof(${table.sampling}) = 'array'`),
  check(`${name}_supplier_levels_check`, sql`jsonb_typeof(${table.supplierLevels}) = 'object'`),
]

/** What an item asks of its inspections (ADR-0197). An item without a rule arrives available. */
export const inspectionRules = qualitySchema.table(
  "inspection_rules",
  {
    tenantId: uuid("tenant_id").notNull(),
    itemId: uuid("item_id").notNull(),
    ...ruleColumns(),
    updatedBy: text("updated_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.itemId] }),
    ...ruleChecks("inspection_rules", table),
  ],
)

/** What the items of a category ask when they have no rule of their own (ADR-0219). */
export const categoryInspectionRules = qualitySchema.table(
  "category_inspection_rules",
  {
    tenantId: uuid("tenant_id").notNull(),
    /** The name of a product category, as Product keeps it. */
    category: text("category").notNull(),
    ...ruleColumns(),
    updatedBy: text("updated_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.category] }),
    ...ruleChecks("category_inspection_rules", table),
  ],
)

/** What a search reads of an inspection; the expression of its index. */
export const inspectionSearchText = (table: { readonly number: AnyPgColumn }) =>
  sql`${table.number}`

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
    /** The party that supplied the goods, when it is known. */
    supplierPartyId: uuid("supplier_party_id"),
    level: inspectionLevel("level").notNull().default("normal"),
    /** The least number of units to check, and how many defects among them still pass. */
    sampleSize: bigint("sample_size", { mode: "string" }),
    acceptUpTo: bigint("accept_up_to", { mode: "string" }),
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
    index("inspections_supplier_idx")
      .on(table.tenantId, table.itemId, table.supplierPartyId, table.createdAt)
      .where(sql`${table.supplierPartyId} is not null`),
    index("inspections_source_idx")
      .on(table.tenantId, table.sourceId)
      .where(sql`${table.sourceId} is not null`),
    index("inspections_search_idx").using(
      "gin",
      sql`system.search_vector(${inspectionSearchText(table)})`,
    ),
    check("inspections_quantity_check", sql`${table.quantity} > 0`),
    check(
      "inspections_sample_check",
      sql`(${table.sampleSize} is null) = (${table.acceptUpTo} is null) and (${table.sampleSize} is null or (${table.sampleSize} between 1 and ${table.quantity} and ${table.acceptUpTo} >= 0 and ${table.acceptUpTo} < ${table.sampleSize}))`,
    ),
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
    /** How many of them were defective; null when nobody counted and no sample asked. */
    defectiveQuantity: bigint("defective_quantity", { mode: "string" }),
    /** The verdict about the goods, which is what a supplier's record is made of. */
    passed: boolean("passed").notNull(),
    results: jsonb("results").notNull(),
    note: text("note"),
    /** The last day the accepted lots may leave without the next test; null when none is named. */
    retestOn: date("retest_on", { mode: "string" }),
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
    check(
      "inspection_decisions_defective_check",
      sql`${table.defectiveQuantity} between 0 and ${table.checkedQuantity}`,
    ),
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

/** Goods of a trusted supplier that arrived available, so that nobody has to guess why. */
export const skippedArrivals = qualitySchema.table(
  "skipped_arrivals",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    itemId: uuid("item_id").notNull(),
    supplierPartyId: uuid("supplier_party_id").notNull(),
    quantity: bigint("quantity", { mode: "string" }).notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: uuid("source_id").notNull(),
    receivedBy: text("received_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("skipped_arrivals_source_key").on(
      table.tenantId,
      table.sourceType,
      table.sourceId,
      table.itemId,
    ),
    index("skipped_arrivals_supplier_idx").on(
      table.tenantId,
      table.itemId,
      table.supplierPartyId,
      table.createdAt,
    ),
    check("skipped_arrivals_quantity_check", sql`${table.quantity} > 0`),
  ],
)

/** Who asked for a recall: the company itself, the supplier of the goods, or an authority. */
export const recallOrigin = qualitySchema.enum("recall_origin", [
  "company",
  "supplier",
  "authority",
])

export const recallContactKind = qualitySchema.enum("recall_contact_kind", [
  /** The customer was told. */
  "notified",
  /** The customer said what became of the goods. */
  "answered",
])

export const recallContactMethod = qualitySchema.enum("recall_contact_method", [
  "email",
  "phone",
  "letter",
  "visit",
  "message",
])

/** What a search reads of a recall; the expression of its index. */
export const recallSearchText = (table: {
  readonly number: AnyPgColumn
  readonly reference: AnyPgColumn
  readonly reason: AnyPgColumn
}) => sql`(${table.number} || ' ' || coalesce(${table.reference}, '') || ' ' || ${table.reason})`

/** Goods taken back from the market (ADR-0230). Who has them is read from their movements, not kept here. */
export const recalls = qualitySchema.table(
  "recalls",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    /** The company that answers for the recall; its lots can be with every company of the tenant. */
    legalEntityId: uuid("legal_entity_id").notNull(),
    number: text("number").notNull(),
    origin: recallOrigin("origin").notNull(),
    /** What the supplier or the authority calls it. */
    reference: text("reference"),
    reason: text("reason").notNull(),
    openedBy: text("opened_by").notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).defaultNow().notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: text("closed_by"),
    /** Why it ended although something was still open; null when nothing was. */
    closingNote: text("closing_note"),
    /** Its report when it was closed, which later movements do not change. */
    closingReport: jsonb("closing_report"),
  },
  (table) => [
    unique("recalls_tenant_id_id_key").on(table.tenantId, table.id),
    unique("recalls_number_key").on(table.tenantId, table.legalEntityId, table.number),
    index("recalls_open_idx").on(table.tenantId, table.openedAt),
    index("recalls_search_idx").using("gin", sql`system.search_vector(${recallSearchText(table)})`),
    check("recalls_reason_check", sql`${table.reason} ~ '\\S'`),
    check("recalls_reference_check", sql`${table.reference} ~ '\\S'`),
    check(
      "recalls_closed_check",
      sql`num_nonnulls(${table.closedAt}, ${table.closedBy}, ${table.closingReport}) in (0, 3) and
      (${table.closingNote} is null or (${table.closedAt} is not null and ${table.closingNote} ~ '\\S'))`,
    ),
  ],
)

export const recallLots = qualitySchema.table(
  "recall_lots",
  {
    tenantId: uuid("tenant_id").notNull(),
    recallId: uuid("recall_id").notNull(),
    itemId: uuid("item_id").notNull(),
    lot: text("lot").notNull(),
    addedBy: text("added_by").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.recallId, table.itemId, table.lot] }),
    index("recall_lots_lot_idx").on(table.tenantId, table.itemId, table.lot),
    foreignKey({
      columns: [table.tenantId, table.recallId],
      foreignColumns: [recalls.tenantId, recalls.id],
      name: "recall_lots_recall_fkey",
    }),
  ],
)

/** Each time a customer was told or answered. Nothing is changed: a new answer is a new row. */
export const recallContacts = qualitySchema.table(
  "recall_contacts",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    recallId: uuid("recall_id").notNull(),
    partyId: uuid("party_id").notNull(),
    kind: recallContactKind("kind").notNull(),
    method: recallContactMethod("method").notNull(),
    /** Whom we reached. */
    person: text("person").notNull(),
    happenedOn: date("happened_on", { mode: "string" }).notNull(),
    note: text("note"),
    recordedBy: text("recorded_by").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("recall_contacts_recall_key").on(table.tenantId, table.recallId, table.id),
    index("recall_contacts_party_idx").on(table.tenantId, table.recallId, table.partyId),
    check("recall_contacts_person_check", sql`${table.person} ~ '\\S'`),
    check("recall_contacts_note_check", sql`${table.note} ~ '\\S'`),
    foreignKey({
      columns: [table.tenantId, table.recallId],
      foreignColumns: [recalls.tenantId, recalls.id],
      name: "recall_contacts_recall_fkey",
    }),
  ],
)

/** What a customer said about one lot, on the day of the contact. */
export const recallAnswers = qualitySchema.table(
  "recall_answers",
  {
    tenantId: uuid("tenant_id").notNull(),
    recallId: uuid("recall_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    itemId: uuid("item_id").notNull(),
    lot: text("lot").notNull(),
    /** Units they still had. */
    held: bigint("held", { mode: "string" }).notNull(),
    /** Units that cannot come back: used, sold on, or destroyed. */
    gone: bigint("gone", { mode: "string" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.contactId, table.itemId, table.lot] }),
    check("recall_answers_units_check", sql`${table.held} >= 0 and ${table.gone} >= 0`),
    foreignKey({
      columns: [table.tenantId, table.recallId, table.contactId],
      foreignColumns: [recallContacts.tenantId, recallContacts.recallId, recallContacts.id],
      name: "recall_answers_contact_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.recallId, table.itemId, table.lot],
      foreignColumns: [recallLots.tenantId, recallLots.recallId, recallLots.itemId, recallLots.lot],
      name: "recall_answers_lot_fkey",
    }),
  ],
)
