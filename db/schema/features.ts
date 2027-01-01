import { sql } from "drizzle-orm"
import { boolean, check, foreignKey, pgSchema, primaryKey, text, uuid } from "drizzle-orm/pg-core"

import { tenants } from "./auth.ts"
import { updatedAt } from "./common.ts"

export const featuresSchema = pgSchema("features")

/** What a company chose about a feature that is not yet on for all (ADR-0308). Why is in the rule history. */
export const featureChoices = featuresSchema.table(
  "feature_choices",
  {
    tenantId: uuid("tenant_id").notNull(),
    /** The id that the owning module declares, for example `sales.some_name`. */
    feature: text("feature").notNull(),
    isOn: boolean("is_on").notNull(),
    changedBy: text("changed_by").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.feature] }),
    check(
      "feature_choices_feature_check",
      sql`${table.feature} ~ '^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]*$'`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "feature_choices_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)
