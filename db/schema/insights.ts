import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  integer,
  numeric,
  pgSchema,
  smallint,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core"

import { createdAt, id } from "./common.ts"
import { legalEntities, orgUnits } from "./party.ts"

export const insightsSchema = pgSchema("insights")

export const kpiTargetDirection = insightsSchema.enum("kpi_target_direction", [
  "at_least",
  "at_most",
])

/**
 * What a figure should reach in a range of months, for one legal entity or one organization unit
 * (ADR-0201). Rows are never edited: a later version of the same series wins for the months it covers,
 * and one without an amount takes the target of those months away.
 */
export const kpiTargets = insightsSchema.table(
  "kpi_targets",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id"),
    unitId: uuid("unit_id"),
    kpi: text("kpi").notNull(),
    version: integer("version").notNull(),
    fromPeriod: text("from_period").notNull(),
    /** The last month; null until another version says otherwise. */
    toPeriod: text("to_period"),
    amount: numeric("amount", { precision: 24, scale: 2 }),
    currency: text("currency").notNull(),
    direction: kpiTargetDirection("direction").notNull(),
    /** How far beside the target still counts as near. */
    tolerancePercent: smallint("tolerance_percent").notNull(),
    reason: text("reason").notNull(),
    setBy: text("set_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("kpi_targets_version_key")
      .on(table.tenantId, table.legalEntityId, table.unitId, table.kpi, table.version)
      .nullsNotDistinct(),
    check(
      "kpi_targets_subject_check",
      sql`num_nonnulls(${table.legalEntityId}, ${table.unitId}) = 1`,
    ),
    check(
      "kpi_targets_period_check",
      sql`${table.fromPeriod} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and (${table.toPeriod} is null or
      (${table.toPeriod} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and ${table.toPeriod} >= ${table.fromPeriod}))`,
    ),
    check(
      "kpi_targets_value_check",
      sql`(${table.amount} is null or ${table.amount} >= 0) and ${table.currency} ~ '^[A-Z]{3}$' and
      ${table.version} > 0 and ${table.tolerancePercent} between 0 and 50 and ${table.reason} ~ '[^[:space:]]'`,
    ),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "kpi_targets_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.unitId],
      foreignColumns: [orgUnits.tenantId, orgUnits.id],
      name: "kpi_targets_unit_fkey",
    }),
  ],
)
