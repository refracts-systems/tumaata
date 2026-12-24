import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { uuidv7 } from "../../../../framework/foundation/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { AccountingCapabilities, GeneralLedgerService } from "../../accounting/mod.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import { InventoryCapabilities, InventoryService, StockKeepingService } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "adjust-trk-user", sessionId: "adjust-trk-session" }

// [INV-TRK-3] ADR-0137: adjustments of tracked items name their lots or serials.
it.effect.skipIf(databaseUrl === undefined)(
  "adjusts tracked stock by lot and serial, and refuses quantity-only commands",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const [warehouse] = yield* Effect.promise(
          () => client<{ id: string }[]>`
            insert into inventory.warehouses (tenant_id, legal_entity_id, name)
            values (${tenantId}, ${legalEntityId}, 'Main') returning id
          `,
        )

        const grants = [
          ...Object.values(InventoryCapabilities),
          ...Object.values(ProductCapabilities),
          AccountingCapabilities.chartApply,
          AccountingCapabilities.postingRuleConfigure,
          AccountingCapabilities.documentJournalPost,
          AccountingCapabilities.ledgerRead,
        ].map((capability) => ({ userAccountId: principal.userAccountId, tenantId, capability }))

        yield* Effect.gen(function* () {
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const inventory = yield* InventoryService
          const ledger = yield* GeneralLedgerService
          const scope = { principal, tenantId }
          const warehouseId = warehouse!.id

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

          const item = (code: string, tracking: "lot" | "serial") =>
            Effect.gen(function* () {
              const product = yield* products.createProduct({
                ...scope,
                code,
                name: code,
                type: "stockable",
              })

              return yield* stock.registerProductItem({ ...scope, productId: product.id, tracking })
            })

          const milk = yield* item("MILK", "lot")
          const laptop = yield* item("LAPTOP", "serial")
          const base = { reservedQuantity: "0", inTransitQuantity: "0" } as const

          yield* stock.loadOpeningStock({
            ...scope,
            warehouseId,
            openingId: uuidv7(),
            cutoffDate: "2026-12-31",
            lines: [
              {
                ...base,
                itemId: milk.id,
                quantity: "6",
                sourceValue: "60.00",
                tracking: "lot",
                identity: { lots: [{ code: "L1", quantity: "6" }] },
              },
              {
                ...base,
                itemId: laptop.id,
                quantity: "2",
                sourceValue: "2000.00",
                tracking: "none",
                identity: { serials: ["SN-1", "SN-2"] },
              },
            ],
          })

          let command = 0

          const adjust = (
            target: typeof milk,
            adjustment: string,
            identity: Parameters<typeof inventory.adjustStock>[0]["identity"],
            key = `adjust-${(command += 1)}`,
          ) => {
            const input = {
              ...scope,
              warehouseId,
              itemId: target.id,
              adjustment,
              unitOfMeasure: target.unitOfMeasure,
              reason: "count correction",
              commandId: key,
              correlationId: key,
              idempotencyKey: key,
            }

            return inventory.adjustStock(identity === undefined ? input : { ...input, identity })
          }

          const refused = (effect: ReturnType<typeof adjust>) =>
            Effect.flip(effect).pipe(Effect.map((error) => error._tag))

          assert.strictEqual(
            yield* refused(adjust(milk, "-1", undefined)),
            "TrackedIdentityRequired",
          )

          assert.strictEqual(
            yield* refused(adjust(milk, "-2", { lots: [{ code: "L1", quantity: "1" }] })),
            "TrackedIdentityInvalid",
          )

          // A gain opens a new lot; a loss takes from one.
          yield* adjust(milk, "3", { lots: [{ code: "L2", quantity: "3" }] })
          yield* adjust(milk, "-2", { lots: [{ code: "L1", quantity: "2" }] })

          // [INV-TRK-8] A correction has no document, so the trace gives its reason.
          const trace = yield* stock.traceLot({ ...scope, itemId: milk.id, code: "L1" })
          assert.deepStrictEqual(
            [
              trace?.moves.map(({ quantity, reason, source }) => [quantity, reason, source?.type]),
              trace?.namedOnHand,
            ],
            [
              [
                ["6", "opening stock", "inventory.opening_stock_load"],
                ["-2", "count correction", undefined],
              ],
              "0",
            ],
          )

          // A lost serial becomes missing, and only a missing serial can come back.
          const lost = yield* adjust(laptop, "-1", { serials: ["SN-2"] }, "lose-sn2")

          assert.deepStrictEqual(
            yield* adjust(laptop, "-1", { serials: ["SN-2"] }, "lose-sn2"),
            lost,
          )

          assert.strictEqual(
            yield* refused(adjust(laptop, "-1", { serials: ["SN-1"] }, "lose-sn2")),
            "StockCorrectionIdempotencyConflict",
          )

          assert.strictEqual(
            yield* refused(adjust(laptop, "-1", { serials: ["SN-2"] })),
            "TrackedIdentityUnavailable",
          )

          assert.strictEqual(
            yield* refused(adjust(laptop, "1", { serials: ["SN-9"] })),
            "TrackedIdentityUnavailable",
          )

          const missing = yield* stock.lookupSerial({ ...scope, serial: "SN-2" })
          assert.strictEqual(missing[0]?.status, "missing")
          assert.strictEqual(missing[0]?.warehouseId, null)

          yield* adjust(laptop, "1", { serials: ["SN-2"] })
          const found = yield* stock.lookupSerial({ ...scope, serial: "SN-2" })
          assert.strictEqual(found[0]?.status, "in_stock")

          // A quantity-only receipt cannot name a lot or serial.
          const received = yield* Effect.flip(
            inventory.receiveStock({
              ...scope,
              warehouseId,
              itemId: milk.id,
              quantity: "1",
              legalEntityId,
            }),
          )

          assert.strictEqual(received._tag, "TrackedIdentityRequired")
        }).pipe(Effect.provide(erpChainLayers(client, grants)))

        const rows = yield* Effect.promise(
          () => client<{ lots: string; balance: string }[]>`
            select
              (select sum(on_hand)::text from inventory.lot_balances where tenant_id = ${tenantId}) as lots,
              (select on_hand::text from inventory.stock_balances b join inventory.items i on i.id = b.item_id
                where b.tenant_id = ${tenantId} and i.tracking = 'lot') as balance
          `,
        )

        assert.deepStrictEqual([rows[0]!.lots, rows[0]!.balance], ["7", "7"])
      }),
    ),
)
