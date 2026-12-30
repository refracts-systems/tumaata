import { and, asc, eq, inArray } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import type { ProductCategories } from "../../../erp/modules/product/mod.ts"
import type {
  DatabaseFailure,
  DatabaseService,
  DrizzleDatabase,
} from "../../../framework/foundation/mod.ts"
import { changeRule, type RuleChangeNote } from "../../../framework/modules/authorization/mod.ts"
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

/** What a rule asks, without who set it and when; null when there is no rule. */
const askedOf = (row: StoredTerms | undefined) => {
  if (row === undefined) return null
  const { updatedBy: _updatedBy, updatedAt: _updatedAt, ...asked } = termsOf(row)

  return asked
}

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

  type ItemKey = { readonly tenantId: string; readonly itemId: string }

  type CategoryKey = { readonly tenantId: string; readonly category: string }

  /** Changes the rule of an item together with why (ADR-0277). */
  const changeItem = <Written>(
    { tenantId, itemId }: ItemKey,
    changedBy: string,
    note: RuleChangeNote,
    write: Effect.Effect<Written, DatabaseFailure>,
  ) =>
    changeRule(database, {
      tenantId,
      changedBy,
      rule: "quality.inspection_rule",
      subject: itemId,
      note,
      read: database
        .query((db) => itemRules(db, tenantId, [itemId]), "quality.rule.current")
        .pipe(Effect.map(([row]) => askedOf(row))),
      write,
    })

  /** The same for the rule of a category. */
  const changeCategory = <Written>(
    { tenantId, category }: CategoryKey,
    changedBy: string,
    note: RuleChangeNote,
    write: Effect.Effect<Written, DatabaseFailure>,
  ) =>
    changeRule(database, {
      tenantId,
      changedBy,
      rule: "quality.category_inspection_rule",
      subject: category,
      note,
      read: database
        .query((db) => categoryRules(db, tenantId, [category]), "quality.category_rule.current")
        .pipe(Effect.map(([row]) => askedOf(row))),
      write,
    })

  const set = (key: ItemKey, terms: NewTerms, note: RuleChangeNote) =>
    changeItem(
      key,
      terms.updatedBy,
      note,
      database.query(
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
      ),
    ).pipe(Effect.map(([row]) => toItemRule(row!)))

  const setCategory = (key: CategoryKey, terms: NewTerms, note: RuleChangeNote) =>
    changeCategory(
      key,
      terms.updatedBy,
      note,
      database.query(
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
      ),
    ).pipe(Effect.map(([row]) => toCategoryRule(row!)))

  const clear = (key: ItemKey, clearedBy: string, note: RuleChangeNote) =>
    changeItem(
      key,
      clearedBy,
      note,
      database.query(
        (db) =>
          db
            .delete(inspectionRules)
            .where(
              and(
                eq(inspectionRules.tenantId, key.tenantId),
                eq(inspectionRules.itemId, key.itemId),
              ),
            ),
        "quality.rule.clear",
      ),
    )

  const clearCategory = (key: CategoryKey, clearedBy: string, note: RuleChangeNote) =>
    changeCategory(
      key,
      clearedBy,
      note,
      database.query(
        (db) =>
          db
            .delete(categoryInspectionRules)
            .where(
              and(
                eq(categoryInspectionRules.tenantId, key.tenantId),
                eq(categoryInspectionRules.category, key.category),
              ),
            ),
        "quality.category_rule.clear",
      ),
    )

  return { appliedTo, list, listCategories, set, setCategory, clear, clearCategory }
}
