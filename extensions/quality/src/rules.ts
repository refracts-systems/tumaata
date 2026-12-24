import { and, asc, eq, inArray } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { ProductCategories } from "../../../erp/modules/product/mod.ts"
import type { DatabaseService, DrizzleDatabase } from "../../../framework/foundation/mod.ts"
import { categoryInspectionRules, inspectionRules } from "../db/schema.ts"
import { CategoryInspectionRule, InspectionRule, RuleTerms } from "./contract.ts"

type Applied = { readonly from: "item" | "category"; readonly rule: RuleTerms }

type StoredTerms = Omit<typeof inspectionRules.$inferSelect, "tenantId" | "itemId" | "createdAt">

const termsOf = (row: StoredTerms) => ({
  onReceipt: row.onReceipt,
  secondRelease: row.secondRelease,
  characteristics: row.characteristics,
  sampling: row.sampling,
  supplierLevels: row.supplierLevels,
  updatedBy: row.updatedBy,
  updatedAt: row.updatedAt.toISOString(),
})

const ruleTerms = Schema.decodeUnknownSync(RuleTerms)
const itemRule = Schema.decodeUnknownSync(InspectionRule)
const categoryRule = Schema.decodeUnknownSync(CategoryInspectionRule)

const toItemRule = (row: typeof inspectionRules.$inferSelect) =>
  itemRule({ itemId: row.itemId, ...termsOf(row) })

const toCategoryRule = (row: typeof categoryInspectionRules.$inferSelect) =>
  categoryRule({ category: row.category, ...termsOf(row) })

const toTerms = (row: StoredTerms) => ruleTerms(termsOf(row))

type NewTerms = Pick<
  typeof inspectionRules.$inferInsert,
  "onReceipt" | "secondRelease" | "characteristics" | "sampling" | "supplierLevels" | "updatedBy"
>

/** Reads and writes the rules of items and categories; the callers check who may. */
export const makeRuleStore = (database: DatabaseService, categories: ProductCategories) => {
  const itemRules = (db: DrizzleDatabase, tenantId: string, itemIds: ReadonlyArray<string>) =>
    db
      .select()
      .from(inspectionRules)
      .where(
        and(eq(inspectionRules.tenantId, tenantId), inArray(inspectionRules.itemId, [...itemIds])),
      )
      .orderBy(asc(inspectionRules.itemId))

  const categoryRules = (db: DrizzleDatabase, tenantId: string, names: ReadonlyArray<string>) =>
    db
      .select()
      .from(categoryInspectionRules)
      .where(
        and(
          eq(categoryInspectionRules.tenantId, tenantId),
          inArray(categoryInspectionRules.category, [...names]),
        ),
      )
      .orderBy(asc(categoryInspectionRules.category))

  /**
   * The one rule each item follows: its own, or that of its category (QC-CAT-1). Held until the end of the
   * transaction when `lock` is set, always the items first and then the categories, each in order.
   */
  const appliedTo = Effect.fnUntraced(function* (
    tenantId: string,
    itemIds: ReadonlyArray<string>,
    lock = false,
  ) {
    const found = new Map<string, Applied>()

    if (itemIds.length === 0) return found

    const own = yield* database.query((db) => {
      const query = itemRules(db, tenantId, itemIds)

      return lock ? query.for("update") : query
    }, "quality.rule.of_items")

    for (const row of own) {
      found.set(row.itemId, { from: "item", rule: toTerms(row) })
    }

    const categoryOf = yield* categories.categoriesOf(
      tenantId,
      itemIds.filter((itemId) => !found.has(itemId)),
    )

    if (categoryOf.size === 0) return found

    const shared = yield* database.query((db) => {
      const query = categoryRules(db, tenantId, [...new Set(categoryOf.values())])

      return lock ? query.for("update") : query
    }, "quality.rule.of_categories")

    const byCategory = new Map(shared.map((row) => [row.category, toTerms(row)]))

    for (const [itemId, category] of categoryOf) {
      const rule = byCategory.get(category)

      if (rule !== undefined) found.set(itemId, { from: "category", rule })
    }

    return found
  })

  const list = (tenantId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(inspectionRules)
            .where(eq(inspectionRules.tenantId, tenantId))
            .orderBy(asc(inspectionRules.itemId)),
        "quality.rule.list",
      )
      .pipe(Effect.map((rows) => rows.map(toItemRule)))

  const listCategories = (tenantId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(categoryInspectionRules)
            .where(eq(categoryInspectionRules.tenantId, tenantId))
            .orderBy(asc(categoryInspectionRules.category)),
        "quality.category_rule.list",
      )
      .pipe(Effect.map((rows) => rows.map(toCategoryRule)))

  const set = (key: { readonly tenantId: string; readonly itemId: string }, terms: NewTerms) =>
    database
      .query(
        (db) =>
          db
            .insert(inspectionRules)
            .values({ ...key, ...terms })
            .onConflictDoUpdate({
              target: [inspectionRules.tenantId, inspectionRules.itemId],
              set: { ...terms, updatedAt: new Date() },
            })
            .returning(),
        "quality.rule.set",
      )
      .pipe(Effect.map(([row]) => toItemRule(row!)))

  const setCategory = (
    key: { readonly tenantId: string; readonly category: string },
    terms: NewTerms,
  ) =>
    database
      .query(
        (db) =>
          db
            .insert(categoryInspectionRules)
            .values({ ...key, ...terms })
            .onConflictDoUpdate({
              target: [categoryInspectionRules.tenantId, categoryInspectionRules.category],
              set: { ...terms, updatedAt: new Date() },
            })
            .returning(),
        "quality.category_rule.set",
      )
      .pipe(Effect.map(([row]) => toCategoryRule(row!)))

  const clear = (tenantId: string, itemId: string) =>
    database.query(
      (db) =>
        db
          .delete(inspectionRules)
          .where(and(eq(inspectionRules.tenantId, tenantId), eq(inspectionRules.itemId, itemId))),
      "quality.rule.clear",
    )

  const clearCategory = (tenantId: string, category: string) =>
    database.query(
      (db) =>
        db
          .delete(categoryInspectionRules)
          .where(
            and(
              eq(categoryInspectionRules.tenantId, tenantId),
              eq(categoryInspectionRules.category, category),
            ),
          ),
      "quality.category_rule.clear",
    )

  return { appliedTo, list, listCategories, set, setCategory, clear, clearCategory }
}
