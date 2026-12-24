import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  AccountingCapabilities,
  AccountingFiscalCalendarLive,
  GeneralLedgerService,
} from "../../erp/modules/accounting/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  StockConditionsLive,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { runAllMigrations } from "../../erp/runtime/migrator/extensions.ts"
import {
  QualityCapabilities,
  QualityLive,
  QualityService,
  QualityStockPortsLive,
} from "../../extensions/quality/mod.ts"
import { Database, omitUndefined, uuidv7 } from "../../framework/foundation/mod.ts"
import { NumberingLive } from "../../framework/modules/numbering/mod.ts"
import { makePostgresDatabase } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const keeper = person("keeper")
const inspector = person("inspector")

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [QC-SAMPLE-1] [QC-LEVEL-1] ADR-0203: the sample follows the quantity and the supplier's own record.
it.effect.skipIf(databaseUrl === undefined)(
  "checks a sample, tightens after a failure, and skips arrivals of a supplier that keeps passing",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runAllMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const database = Layer.succeed(Database, makePostgresDatabase(client))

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

        const numbering = NumberingLive.pipe(
          Layer.provideMerge(
            Layer.merge(database, AccountingFiscalCalendarLive.pipe(Layer.provide(database))),
          ),
        )

        const ports = QualityStockPortsLive.pipe(Layer.provide(numbering))
        const chain = erpChainLayers(client, grants).pipe(Layer.provide(ports))

        const services = QualityLive.pipe(
          Layer.provideMerge(StockConditionsLive.pipe(Layer.provide(ports))),
          Layer.provideMerge(chain),
        )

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

          const { id: productId } = yield* products.createProduct({
            ...scope,
            code: "BOLT",
            name: "Baut",
            type: "stockable",
          })

          const { id: bolt } = yield* stock.registerProductItem({
            ...scope,
            productId,
            tracking: "none",
          })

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
          const other = yield* supplier("Logam Baru")

          const receive = (quantity: string, supplierPartyId?: string) =>
            stock.receiveValued({
              ...scope,
              warehouseId: main.id,
              source: { type: "procurement.receipt", id: uuidv7() },
              postingDate: "2026-12-24",
              counterRole: "goods_received_not_invoiced",
              ...omitUndefined({ supplierPartyId }),
              lines: [{ itemId: bolt, quantity, unitCost: "10.00" }],
            })

          const waiting = quality
            .list({ ...inspecting, itemId: bolt, status: "open" })
            .pipe(Effect.map((found) => found[0]))

          /** Receives goods and gives the inspection they wait for, if any. */
          const arrive = (quantity: string, supplierPartyId?: string) =>
            receive(quantity, supplierPartyId).pipe(Effect.andThen(waiting))

          type Found = {
            readonly checked: string
            readonly defective?: string
            readonly refuse?: number
            readonly note?: string
          }

          const decide = (inspectionId: string, quantity: string, found: Found) =>
            quality.decide({
              ...inspecting,
              inspectionId,
              checkedQuantity: found.checked,
              ...omitUndefined({ defectiveQuantity: found.defective, note: found.note }),
              findings: [],
              parts: [
                { outcome: "accept" as const, quantity: Number(quantity) - (found.refuse ?? 0) },
                { outcome: "return" as const, quantity: found.refuse ?? 0, reason: "Cacat" },
              ].flatMap((part) =>
                part.quantity > 0 ? [{ ...part, quantity: String(part.quantity) }] : [],
              ),
            })

          const levels = {
            tightenedFor: 2,
            tightenedSampling: null,
            relaxed: { after: 3, inspectOneIn: 3 },
          }

          const rule = {
            ...scope,
            itemId: bolt,
            onReceipt: true,
            secondRelease: false,
            characteristics: [],
            sampling: [
              { fromQuantity: "1", sampleSize: "5", acceptUpTo: "0" },
              { fromQuantity: "100", sampleSize: "20", acceptUpTo: "1" },
            ],
            supplierLevels: levels,
          }

          // ---- A plan that leaves a quantity out or can never fail is refused.
          assert.deepStrictEqual(
            [
              yield* refusal(quality.setRule({ ...rule, sampling: [] })),
              yield* refusal(quality.setRule({ ...rule, sampling: rule.sampling.slice(1) })),
              yield* refusal(
                quality.setRule({ ...rule, sampling: [{ ...rule.sampling[0]!, acceptUpTo: "5" }] }),
              ),
              yield* refusal(
                quality.setRule({
                  ...rule,
                  supplierLevels: { ...levels, relaxed: { after: 1, inspectOneIn: 3 } },
                }),
              ),
            ],
            Array.from({ length: 4 }, () => "SchemaError"),
          )

          const saved = yield* quality.setRule(rule)
          assert.deepStrictEqual([saved.sampling, saved.supplierLevels], [rule.sampling, levels])

          // ---- The sample follows the quantity, and a decision says what was found in it.
          const first = (yield* arrive("150", steady))!
          assert.deepStrictEqual(
            [first.supplierPartyId, first.level, first.sampleSize, first.acceptUpTo],
            [steady, "normal", "20", "1"],
          )
          assert.deepStrictEqual(
            [
              yield* refusal(decide(first.id, "150", { checked: "19", defective: "0" })),
              yield* refusal(decide(first.id, "150", { checked: "20" })),
              yield* refusal(decide(first.id, "150", { checked: "20", defective: "21" })),
              yield* refusal(decide(first.id, "150", { checked: "20", defective: "2" })),
            ],
            Array.from({ length: 4 }, () => "InspectionDecisionInvalid"),
          )

          // Within the allowance the goods pass, also when the defect itself goes back.
          const passed = yield* decide(first.id, "150", {
            checked: "20",
            defective: "1",
            refuse: 1,
          })

          assert.deepStrictEqual(
            [passed.decisions[0]!.passed, passed.decisions[0]!.defectiveQuantity],
            [true, "1"],
          )

          // ---- Beyond it the arrival failed, whatever was accepted with a note.
          const second = (yield* arrive("3", steady))!
          assert.deepStrictEqual([second.sampleSize, second.acceptUpTo], ["3", "0"])

          const failed = yield* decide(second.id, "3", {
            checked: "3",
            defective: "1",
            note: "Dipakai untuk rak",
          })

          assert.isFalse(failed.decisions[0]!.passed)

          // ---- Then every unit is checked until two arrivals passed; another supplier is not touched.
          const third = (yield* arrive("150", steady))!
          assert.deepStrictEqual(
            [third.level, third.sampleSize, third.acceptUpTo],
            ["tightened", "150", "0"],
          )
          yield* decide(third.id, "150", { checked: "150", defective: "0" })
          const stranger = (yield* arrive("150", other))!
          assert.deepStrictEqual([stranger.level, stranger.sampleSize], ["normal", "20"])
          yield* decide(stranger.id, "150", { checked: "20", defective: "0", refuse: 10 })
          const unnamed = (yield* arrive("4"))!
          assert.deepStrictEqual([unnamed.supplierPartyId, unnamed.level], [null, "normal"])
          yield* decide(unnamed.id, "4", { checked: "4", defective: "0" })

          for (const level of ["tightened", "normal"]) {
            const next = (yield* arrive("10", steady))!
            assert.strictEqual(next.level, level)
            yield* decide(next.id, "10", { checked: "10", defective: "0" })
          }

          // ---- Three passed in a row: one arrival in three is inspected, and the others are recorded.
          assert.isUndefined(yield* arrive("10", steady))
          assert.isUndefined(yield* arrive("10", steady))
          const sampled = (yield* arrive("10", steady))!
          assert.deepStrictEqual([sampled.level, sampled.sampleSize], ["relaxed", "5"])
          yield* decide(sampled.id, "10", { checked: "5", defective: "0" })

          const recordOf = (supplierPartyId: string) =>
            quality
              .listSupplierLevels({ ...inspecting, supplierPartyId })
              .pipe(
                Effect.map((found) =>
                  found.map(({ level, inspected, passed: good, skipped }) => [
                    level,
                    inspected,
                    good,
                    skipped,
                  ]),
                ),
              )

          assert.deepStrictEqual(yield* recordOf(steady), [["relaxed", 6, 5, 2]])
          // Refusing goods that were not found defective is a failure too.
          assert.deepStrictEqual(yield* recordOf(other), [["tightened", 1, 0, 0]])
          assert.strictEqual(yield* refusal(quality.listSupplierLevels(inspecting)), "SchemaError")

          // ---- A complaint about goods on hand counts as well, and ends the trust at once.
          const complaint = {
            ...inspecting,
            inspectionId: uuidv7(),
            warehouseId: main.id,
            itemId: bolt,
            quantity: "8",
            from: "available" as const,
            reason: "Keluhan bengkel",
          }

          assert.strictEqual(
            yield* refusal(quality.open({ ...complaint, supplierPartyId: uuidv7() })),
            "InspectionSupplierRefused",
          )
          yield* quality.open({ ...complaint, supplierPartyId: steady })
          yield* decide(complaint.inspectionId, "8", { checked: "8", defective: "4", refuse: 8 })
          assert.strictEqual((yield* arrive("10", steady))!.level, "tightened")

          // ---- The record is made of facts that are never edited or removed.
          for (const statement of [
            "update quality.skipped_arrivals set quantity = 1",
            "delete from quality.skipped_arrivals",
            "truncate quality.skipped_arrivals",
          ]) {
            const constraint = yield* Effect.tryPromise({
              try: async () => await client.unsafe(statement),
              // SAFETY: driver errors carry the violated constraint name.
              catch: (cause) => cause as { constraint_name?: string },
            }).pipe(
              Effect.match({ onSuccess: () => null, onFailure: (error) => error.constraint_name }),
            )

            assert.strictEqual(constraint, "supplier_record_immutable")
          }
        }).pipe(Effect.provide(services))
      }),
    ),
  { timeout: 300_000 },
)
