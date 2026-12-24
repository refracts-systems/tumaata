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
  StockConditionService,
  StockConditionsLive,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { runAllMigrations } from "../../erp/runtime/migrator/extensions.ts"
import {
  QualityCapabilities,
  QualityLive,
  QualityService,
  QualityStockPortsLive,
} from "../../extensions/quality/mod.ts"
import { Database, omitUndefined, uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities, ApprovalService } from "../../framework/modules/approvals/mod.ts"
import { NumberingLive } from "../../framework/modules/numbering/mod.ts"
import { makePostgresDatabase } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const keeper = person("keeper")
const inspector = person("inspector")
const director = person("quality-director")

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

const lots = (...units: ReadonlyArray<readonly [string, string]>) => ({
  lots: units.map(([code, quantity]) => ({ code, quantity })),
})

type Identity = ReturnType<typeof lots> | { readonly serials: ReadonlyArray<string> }

// [QC-AUTH-1] [QC-ARR-1] [QC-DEC-1] [QC-REL-1] ADR-0197: an inspection decides whether goods may be used.
it.effect.skipIf(databaseUrl === undefined)(
  "keeps received goods in inspection until the inspector, or a second function, releases them",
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
            ApprovalCapabilities.policyConfigure,
            QualityCapabilities.ruleConfigure,
          ]),
          ...granted(inspector, [
            InventoryCapabilities.conditionInspect,
            QualityCapabilities.inspectionPerform,
            QualityCapabilities.inspectionRead,
            QualityCapabilities.inspectionRelease,
          ]),
          ...granted(director, [QualityCapabilities.inspectionRelease]),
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
          const conditions = yield* StockConditionService
          const approvals = yield* ApprovalService
          const scope = { principal: keeper, tenantId }
          const inspecting = { principal: inspector, tenantId }

          const ledger = yield* GeneralLedgerService
          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })

          const item = Effect.fnUntraced(function* (
            code: string,
            tracking: "none" | "lot" | "serial" = "none",
          ) {
            const { id: productId } = yield* products.createProduct({
              ...scope,
              code,
              name: code,
              type: "stockable",
            })

            return (yield* stock.registerProductItem({ ...scope, productId, tracking })).id
          })

          const receive = (itemId: string, quantity: string, identity?: Identity) =>
            stock.receiveValued({
              ...scope,
              warehouseId: main.id,
              source: { type: "procurement.receipt", id: uuidv7() },
              postingDate: "2026-12-24",
              counterRole: "goods_received_not_invoiced",
              lines: [{ itemId, quantity, unitCost: "10.00", ...omitUndefined({ identity }) }],
            })

          /** On hand, in inspection, and blocked. */
          const balance = (itemId: string) =>
            inventory.listStockBalances({ ...scope, warehouseId: main.id }).pipe(
              Effect.map((balances) => {
                const found = balances.find((row) => row.itemId === itemId)!

                return [found.onHand, found.inspection, found.blocked].map(Number)
              }),
            )

          const waiting = (itemId: string) =>
            quality
              .list({ ...inspecting, itemId, status: "open" })
              .pipe(Effect.map((found) => found[0]!))

          const milk = yield* item("MILK", "lot")
          const chair = yield* item("CHAIR")
          const laptop = yield* item("LAPTOP", "serial")

          const temperature = {
            code: "temperature",
            label: "Suhu",
            kind: "range" as const,
            min: "-2",
            max: "4.5",
            unit: "C",
          }

          const seal = { code: "seal", label: "Segel utuh", kind: "yes_no" as const }

          const rule = {
            itemId: milk,
            onReceipt: true,
            secondRelease: false,
            characteristics: [temperature, seal],
          }

          // ---- Only who sets the rules may, and only an item with a rule waits.
          assert.strictEqual(
            yield* refusal(quality.setRule({ ...inspecting, ...rule })),
            "AuthorizationDenied",
          )
          yield* quality.setRule({ ...scope, ...rule })
          assert.deepStrictEqual(
            (yield* quality.listRules(inspecting)).map(({ itemId }) => itemId),
            [milk],
          )
          yield* receive(chair, "5")
          yield* receive(milk, "10", lots(["L1", "6"], ["L2", "4"]))
          assert.deepStrictEqual(yield* balance(chair), [5, 0, 0])
          assert.deepStrictEqual(yield* balance(milk), [10, 10, 0])

          const arrived = yield* waiting(milk)
          assert.deepStrictEqual(
            [arrived.quantity, arrived.identity, arrived.openedBy, arrived.characteristics],
            ["10", lots(["L1", "6"], ["L2", "4"]), "keeper", rule.characteristics],
          )
          assert.match(arrived.number, /^QI\//)

          // ---- Nobody frees the goods without the inspection, and the keeper does not inspect.
          assert.strictEqual(
            yield* refusal(
              conditions.change({
                ...scope,
                changeId: uuidv7(),
                warehouseId: main.id,
                itemId: milk,
                quantity: "1",
                identity: lots(["L1", "1"]),
                from: "inspection",
                to: "available",
                reason: "cepat",
              }),
            ),
            "StockUnavailable",
          )

          const good = [
            { code: "temperature", value: "4.5" },
            { code: "seal", value: "yes" },
          ]

          const warm = [
            { code: "temperature", value: "4.500001" },
            { code: "seal", value: "yes" },
          ]

          const all = { outcome: "accept" as const, quantity: "10", identity: arrived.identity! }

          const decide = (more: {
            readonly principal?: typeof keeper
            readonly checkedQuantity?: string
            readonly findings?: typeof good
            readonly parts?: Parameters<typeof quality.decide>[0]["parts"]
            readonly note?: string
          }) =>
            quality.decide({
              ...inspecting,
              inspectionId: arrived.id,
              checkedQuantity: "2",
              findings: good,
              parts: [all],
              ...more,
            })

          assert.strictEqual(yield* refusal(decide({ principal: keeper })), "AuthorizationDenied")

          // ---- A decision that does not account for everything changes nothing.
          assert.deepStrictEqual(
            [
              yield* refusal(decide({ checkedQuantity: "11" })),
              yield* refusal(decide({ findings: good.slice(1) })),
              yield* refusal(decide({ findings: [...good, good[0]!] })),
              yield* refusal(decide({ findings: [good[1]!, { code: "temperature", value: "x" }] })),
              yield* refusal(decide({ findings: warm })),
              yield* refusal(decide({ parts: [{ ...all, quantity: "9" }] })),
              yield* refusal(
                decide({ parts: [{ ...all, identity: lots(["L1", "5"], ["L2", "5"]) }] }),
              ),
              yield* refusal(decide({ parts: [{ outcome: "accept", quantity: "10" }] })),
            ],
            Array.from({ length: 8 }, () => "InspectionDecisionInvalid"),
          )
          assert.strictEqual(
            yield* refusal(decide({ parts: [{ ...all, outcome: "reject" }] })),
            "SchemaError",
          )
          assert.deepStrictEqual((yield* waiting(milk)).decisions, [])

          // ---- One decision per part: accepted goods can be used, the rest is blocked.
          const decided = yield* decide({
            findings: warm,
            note: "Selisih alat ukur",
            parts: [
              { outcome: "accept", quantity: "6", identity: lots(["L1", "4"], ["L2", "2"]) },
              {
                outcome: "reject",
                quantity: "3",
                identity: lots(["L1", "2"], ["L2", "1"]),
                reason: "Bocor",
              },
              {
                outcome: "return",
                quantity: "1",
                identity: lots(["L2", "1"]),
                reason: "Salah kirim",
              },
            ],
          })

          assert.strictEqual(decided.status, "decided")
          assert.deepStrictEqual(
            decided.decisions[0]!.results.map(({ code, passed }) => [code, passed]),
            [
              ["temperature", false],
              ["seal", true],
            ],
          )
          assert.isNotNull(decided.decisions[0]!.appliedAt)
          assert.deepStrictEqual(yield* balance(milk), [10, 0, 4])
          assert.strictEqual(yield* refusal(decide({})), "InspectionInvalidState")

          const changes = yield* conditions.list({ ...scope, itemId: milk })
          assert.deepStrictEqual(
            [...new Set(changes.map(({ source }) => source?.id))],
            [arrived.id],
          )

          // ---- A person asks for an inspection; the same request again is the same inspection.
          const request = {
            ...inspecting,
            inspectionId: uuidv7(),
            warehouseId: main.id,
            itemId: chair,
            quantity: "3",
            from: "available" as const,
            reason: "Keluhan pelanggan",
          }

          const opened = yield* quality.open(request)
          assert.deepStrictEqual(yield* quality.open(request), opened)
          assert.strictEqual(
            yield* refusal(quality.open({ ...request, quantity: "2" })),
            "StockConditionChangeConflict",
          )
          assert.deepStrictEqual(yield* balance(chair), [5, 3, 0])
          assert.strictEqual(
            yield* refusal(quality.open({ ...request, principal: keeper, inspectionId: uuidv7() })),
            "AuthorizationDenied",
          )

          // ---- An item that asks for a second function never falls back to one person.
          yield* quality.setRule({
            ...scope,
            itemId: laptop,
            onReceipt: true,
            secondRelease: true,
            characteristics: [seal],
          })
          yield* receive(laptop, "2", { serials: ["S1", "S2"] })
          const unit = yield* waiting(laptop)

          const propose = (
            outcomes: readonly ["accept" | "reject", "accept" | "reject"],
            value = "yes",
          ) =>
            quality.decide({
              ...inspecting,
              inspectionId: unit.id,
              checkedQuantity: "2",
              findings: [{ code: "seal", value }],
              parts: outcomes.map((outcome, index) => ({
                outcome,
                quantity: "1",
                identity: { serials: [`S${index + 1}`] },
                reason: "Hasil periksa",
              })),
            })

          assert.strictEqual(
            yield* refusal(propose(["accept", "accept"])),
            "SecondReleaseNotConfigured",
          )

          // ---- The policy names the second function; the inspector's answer waits for it.
          yield* approvals.configurePolicy({
            ...scope,
            subjectType: "quality.inspection_release",
            steps: [
              {
                tests: [{ measure: "second_release", oneOf: ["yes"] }],
                approverCapability: QualityCapabilities.inspectionRelease,
              },
            ],
          })

          const complete = () => quality.complete({ ...inspecting, inspectionId: unit.id })

          /** The second function answers what waits now. */
          const answer = (decision: "approve" | "reject", principal = director) =>
            Effect.gen(function* () {
              const { decisions } = yield* quality.get({ ...inspecting, inspectionId: unit.id })

              const pending = yield* approvals.getForSubject({
                ...inspecting,
                subjectType: "quality.inspection_release",
                subjectId: decisions[0]!.id,
              })

              return yield* approvals.decide({
                principal,
                tenantId,
                requestId: pending!.id,
                decision,
                reason: "Sudah dilihat",
              })
            })

          const proposed = yield* propose(["accept", "accept"])
          assert.strictEqual(proposed.status, "proposed")
          assert.isNull(proposed.decisions[0]!.appliedAt)
          assert.deepStrictEqual(yield* balance(laptop), [2, 2, 0])
          assert.deepStrictEqual(
            [
              yield* refusal(complete()),
              yield* refusal(propose(["accept", "accept"])),
              yield* refusal(answer("approve", inspector)),
            ],
            ["InspectionReleaseRequired", "InspectionInvalidState", "SelfApprovalForbidden"],
          )

          // ---- Refused: the goods still wait, and the inspector decides again.
          yield* answer("reject")
          assert.strictEqual(yield* refusal(complete()), "InspectionReleaseRequired")
          const again = yield* propose(["accept", "reject"])
          assert.deepStrictEqual([again.status, again.decisions.length], ["proposed", 2])
          yield* answer("approve")
          const done = yield* complete()
          assert.strictEqual(done.status, "decided")
          assert.deepStrictEqual(yield* complete(), done)
          assert.deepStrictEqual(yield* balance(laptop), [2, 0, 1])
          assert.isNull(done.decisions[1]!.appliedAt)

          // ---- Refusing everything needs no release.
          yield* receive(laptop, "1", { serials: ["S3"] })
          const third = yield* waiting(laptop)

          const refusedAll = yield* quality.decide({
            ...inspecting,
            inspectionId: third.id,
            checkedQuantity: "1",
            findings: [{ code: "seal", value: "no" }],
            parts: [
              {
                outcome: "return",
                quantity: "1",
                identity: { serials: ["S3"] },
                reason: "Segel rusak",
              },
            ],
          })

          assert.strictEqual(refusedAll.status, "decided")

          // ---- What was decided is never edited.
          const constraint = yield* Effect.tryPromise({
            try: async () => await client`update quality.inspection_decisions set note = 'x'`,
            // SAFETY: driver errors carry the violated constraint name.
            catch: (cause) => cause as { constraint_name?: string },
          }).pipe(
            Effect.match({ onSuccess: () => null, onFailure: (error) => error.constraint_name }),
          )

          assert.strictEqual(constraint, "inspection_decisions_immutable")
          assert.strictEqual(
            yield* refusal(quality.get({ ...inspecting, inspectionId: uuidv7() })),
            "InspectionNotFound",
          )
        }).pipe(Effect.provide(services))
      }),
    ),
  { timeout: 300_000 },
)
