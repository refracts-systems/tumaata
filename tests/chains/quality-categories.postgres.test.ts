import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { runAllMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { QualityCapabilities, QualityService } from "../../extensions/quality/mod.ts"
import { omitUndefined, uuidv7 } from "../../framework/foundation/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { qualityChainLayers } from "../support/quality-layers.ts"
import { ruleChangesOf } from "../support/rule-changes.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const keeper = person("keeper")
const inspector = person("inspector")

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [QC-CAT-1] ADR-0219: one rule for a category, and the item's own rule instead of it.
it.effect.skipIf(databaseUrl === undefined)(
  "inspects the items of a category, unless an item has a rule of its own",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runAllMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const granted = (who: typeof keeper, capabilities: ReadonlyArray<string>) =>
          capabilities.map((capability) => ({
            userAccountId: who.userAccountId,
            tenantId,
            capability,
          }))

        // The inspector holds no grant to hold or release stock without a document.
        const grants = [
          ...granted(keeper, [
            ...Object.values(InventoryCapabilities),
            ...Object.values(ProductCapabilities),
            AccountingCapabilities.chartApply,
            AccountingCapabilities.postingRuleConfigure,
            AccountingCapabilities.documentJournalPost,
            ...Object.values(PartyCapabilities),
            QualityCapabilities.inspectionPerform,
            QualityCapabilities.ruleConfigure,
          ]),
          ...granted(inspector, [
            InventoryCapabilities.conditionInspect,
            QualityCapabilities.inspectionPerform,
            QualityCapabilities.inspectionRead,
          ]),
        ]

        yield* Effect.gen(function* () {
          const quality = yield* QualityService
          const stock = yield* StockKeepingService
          const inventory = yield* InventoryService
          const products = yield* ProductService
          const party = yield* PartyService
          const scope = { principal: keeper, tenantId }
          const inspecting = { principal: inspector, tenantId }

          const ledger = yield* GeneralLedgerService
          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })

          const item = Effect.fnUntraced(function* (code: string, category?: string) {
            const { id: productId } = yield* products.createProduct({
              ...scope,
              code,
              name: code,
              type: "stockable",
              ...omitUndefined({ category }),
            })

            return (yield* stock.registerProductItem({ ...scope, productId, tracking: "none" })).id
          })

          const bolt = yield* item("BOLT", "Pengikat")
          const nut = yield* item("NUT", "Pengikat")
          const paint = yield* item("PAINT", "Cat")
          const loose = yield* item("LOOSE")

          const supplier = Effect.fnUntraced(function* (name: string) {
            const { id } = yield* party.create({ ...scope, kind: "organization", name })
            yield* party.assignRole({ ...scope, partyId: id, role: "supplier" })
            yield* party.createRelationship({
              ...scope,
              legalEntityId,
              partyId: id,
              kind: "supplier",
            })

            return id
          })

          const steady = yield* supplier("Baja Jaya")

          const receive = (itemIds: ReadonlyArray<string>, quantity = "20") =>
            stock.receiveValued({
              ...scope,
              warehouseId: main.id,
              source: { type: "procurement.receipt", id: uuidv7() },
              postingDate: "2026-12-24",
              counterRole: "goods_received_not_invoiced",
              supplierPartyId: steady,
              lines: itemIds.map((itemId) => ({ itemId, quantity, unitCost: "10.00" })),
            })

          const waiting = (itemId: string) =>
            quality.list({ ...inspecting, itemId, status: "open" })

          const rule = {
            onReceipt: true,
            secondRelease: false,
            characteristics: [],
            sampling: [{ fromQuantity: "1", sampleSize: "5", acceptUpTo: "0" }],
          }

          // ---- A rule for a category that no product has would never apply.
          const setting = { ...scope, ...rule }
          assert.strictEqual(
            yield* refusal(
              quality.setCategoryRule({
                reason: "Agreed with finance",
                ...setting,
                category: "Pengikatt",
              }),
            ),
            "InspectionCategoryUnknown",
          )
          assert.strictEqual(
            yield* refusal(
              quality.setCategoryRule({
                reason: "Agreed with finance",
                ...inspecting,
                ...rule,
                category: "Pengikat",
              }),
            ),
            "AuthorizationDenied",
          )

          yield* quality.setCategoryRule({
            reason: "Agreed with finance",
            ...setting,
            category: "Pengikat",
            supplierLevels: {
              tightenedFor: 1,
              tightenedSampling: null,
              relaxed: { after: 1, inspectOneIn: 2 },
            },
          })

          // ---- Both items of the category wait, and nothing else does.
          yield* receive([bolt, nut, paint, loose])
          assert.deepStrictEqual(
            (yield* waiting(bolt)).map(({ sampleSize }) => sampleSize),
            ["5"],
          )
          assert.lengthOf(yield* waiting(nut), 1)
          assert.lengthOf(yield* waiting(paint), 0)
          assert.lengthOf(yield* waiting(loose), 0)

          // ---- The record of a supplier stays that of one item, also under a shared rule.
          const [first] = yield* waiting(bolt)
          yield* quality.decide({
            ...inspecting,
            inspectionId: first!.id,
            checkedQuantity: "5",
            defectiveQuantity: "0",
            findings: [],
            parts: [{ outcome: "accept", quantity: "20" }],
          })
          yield* receive([bolt, nut])
          assert.lengthOf(yield* waiting(bolt), 0)
          assert.lengthOf(yield* waiting(nut), 2)
          assert.deepStrictEqual(
            (yield* quality.listSupplierLevels({ ...inspecting, itemId: bolt })).map(
              ({ level, skipped }) => [level, skipped],
            ),
            [["relaxed", 1]],
          )

          // ---- An item's own rule replaces the whole rule of its category, also to ask for nothing.
          yield* quality.setRule({
            reason: "Agreed with finance",
            ...scope,
            itemId: nut,
            onReceipt: false,
            secondRelease: false,
            characteristics: [],
          })
          yield* receive([nut])
          assert.lengthOf(yield* waiting(nut), 2)

          const applied = (itemId: string) =>
            quality
              .getRule({ ...inspecting, itemId })
              .pipe(
                Effect.map(({ from, category, rule: found }) => [
                  from,
                  category,
                  found?.onReceipt ?? null,
                  found?.sampling?.length ?? null,
                ]),
              )

          assert.deepStrictEqual(yield* applied(nut), ["item", "Pengikat", false, null])
          assert.deepStrictEqual(yield* applied(bolt), ["category", "Pengikat", true, 1])
          assert.deepStrictEqual(yield* applied(loose), ["none", null, null, null])

          // ---- Without its own rule the item follows its category again.
          assert.strictEqual(
            (yield* quality.clearRule({ reason: "Agreed with finance", ...scope, itemId: nut }))
              .from,
            "category",
          )
          yield* receive([nut])
          assert.lengthOf(yield* waiting(nut), 3)

          // ---- Taking the category's rule away leaves what is waiting as it was.
          yield* quality.clearCategoryRule({
            reason: "Agreed with finance",
            ...scope,
            category: "Pengikat",
          })

          // ADR-0277: each step of a rule keeps what it asked before and since, without who set it.
          for (const [kind, subject] of [
            ["quality.category_inspection_rule", "Pengikat"],
            ["quality.inspection_rule", nut],
          ] as const) {
            const [set, cleared, ...more] = yield* ruleChangesOf(client, kind)
            assert.deepStrictEqual(
              [set!.subject, set!.before, cleared!.after, more],
              [subject, null, null, []],
            )
            assert.deepStrictEqual(cleared!.before, set!.after)
            assert.hasAllKeys(set!.after, [
              "characteristics",
              "onReceipt",
              "sampling",
              "secondRelease",
              "supplierLevels",
            ])
          }

          assert.deepStrictEqual(yield* quality.listCategoryRules(inspecting), [])
          assert.deepStrictEqual(yield* applied(nut), ["none", "Pengikat", null, null])
          assert.deepStrictEqual(
            (yield* waiting(nut)).map(({ sampleSize }) => sampleSize),
            ["5", "5", "5"],
          )
        }).pipe(Effect.provide(qualityChainLayers(client, grants)))
      }),
    ),
  { timeout: 300_000 },
)
