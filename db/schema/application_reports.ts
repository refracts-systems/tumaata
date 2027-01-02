import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  check,
  foreignKey,
  index,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"

import { createdAt, id, updatedAt } from "./common.ts"
import { legalEntities } from "./party.ts"

export const applicationReportsSchema = pgSchema("application_reports")

/** What a search reads of a report; the expression of its index. */
export const reportSearchText = (table: {
  readonly number: AnyPgColumn
  readonly title: AnyPgColumn
}) => sql`(${table.number} || ' ' || coalesce(${table.title}, ''))`

/**
 * What an installed application last said about one thing in tumaata (ADR-0315). Its own data stays with
 * the application; this is only what people here read and act on.
 */
export const reports = applicationReportsSchema.table(
  "reports",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    /** That of the thing it is about. */
    legalEntityId: uuid("legal_entity_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    kind: text("kind").notNull(),
    number: text("number").notNull(),
    aboutType: text("about_type").notNull(),
    aboutId: uuid("about_id").notNull(),
    /** When it was true at the application. */
    asOf: timestamp("as_of", { withTimezone: true }).notNull(),
    state: text("state").notNull(),
    title: text("title"),
    link: text("link"),
    attention: text("attention"),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("reports_number_key").on(table.tenantId, table.applicationId, table.kind, table.number),
    index("reports_about_idx").on(table.tenantId, table.aboutId),
    index("reports_asking_idx")
      .on(table.tenantId, table.legalEntityId)
      .where(sql`${table.attention} is not null and ${table.withdrawnAt} is null`),
    index("reports_search_idx").using("gin", sql`system.search_vector(${reportSearchText(table)})`),
    check("reports_attention_check", sql`${table.attention} in ('low', 'medium', 'high')`),
    check(
      "reports_text_check",
      sql`${table.number} ~ '[^[:space:]]' and ${table.state} ~ '[^[:space:]]'`,
    ),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "reports_legal_entity_fkey",
    }),
  ],
)
