import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { uuidv7 } from "../../../../framework/foundation/mod.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { AccountingCapabilities, GeneralLedgerService } from "../../accounting/mod.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "count-trk-user", sessionId: "count-trk-session" }

// [INV-TRK-4] ADR-0137: a count of a tracked item is per lot, or by the serials found.
it.effect.skipIf(databaseUrl === undefined)(
  "counts tracked stock per lot and by serial, writing each loss and gain",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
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

              return (yield* stock.registerProductItem({
                ...scope,
                productId: product.id,
                tracking,
              })).id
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
                itemId: milk,
                quantity: "10",
                sourceValue: "100.00",
                tracking: "lot",
                identity: {
                  lots: [
                    { code: "L1", quantity: "6" },
                    { code: "L2", quantity: "4" },
                  ],
                },
              },
              {
                ...base,
                itemId: laptop,
                quantity: "2",
                sourceValue: "200.00",
                tracking: "none",
                identity: { serials: ["SN-1", "SN-2"] },
              },
            ],
          })

          type Lines = Parameters<typeof stock.countStock>[0]["lines"]

          const count = (lines: Lines, countId = uuidv7()) =>
            stock.countStock({
              ...scope,
              warehouseId,
              postingDate: "2026-12-31",
              countId,
              lines,
            })

          const refused = (lines: Lines) =>
            Effect.flip(count(lines)).pipe(Effect.map((error) => error._tag))

          // Even an unchanged count of a tracked item names what was counted.
          assert.strictEqual(
            yield* refused([{ itemId: milk, countedQuantity: "10" }]),
            "TrackedIdentityRequired",
          )

          assert.strictEqual(
            yield* refused([
              {
                itemId: milk,
                countedQuantity: "10",
                identity: { lots: [{ code: "L1", quantity: "9" }] },
              },
            ]),
            "TrackedIdentityInvalid",
          )

          assert.strictEqual(
            yield* refused([
              { itemId: laptop, countedQuantity: "2", identity: { serials: ["SN-1", "SN-9"] } },
            ]),
            "TrackedIdentityUnavailable",
          )

          // L1 is short by 2 and a new lot L3 turned up with 2: one loss and one gain, net zero.
          const countId = uuidv7()

          const swap: Lines = [
            {
              itemId: milk,
              countedQuantity: "10",
              identity: {
                lots: [
                  { code: "L1", quantity: "4" },
                  { code: "L2", quantity: "4" },
                  { code: "L3", quantity: "2" },
                ],
              },
            },
          ]

          const counted = yield* count(swap, countId)
          assert.strictEqual(counted.lines.length, 2)
          assert.deepStrictEqual(yield* count(swap, countId), counted)

          // SN-2 is not found and becomes missing; a later count finds it again.
          yield* count([{ itemId: laptop, countedQuantity: "1", identity: { serials: ["SN-1"] } }])
          const lost = yield* stock.lookupSerial({ ...scope, serial: "SN-2" })
          assert.strictEqual(lost[0]?.status, "missing")

          yield* count([
            { itemId: laptop, countedQuantity: "2", identity: { serials: ["SN-1", "SN-2"] } },
          ])

          const found = yield* stock.lookupSerial({ ...scope, serial: "SN-2" })
          assert.strictEqual(found[0]?.status, "in_stock")

          const valuation = yield* stock.valuation({ ...scope, legalEntityId })
          assert.strictEqual(valuation.totalValue, "300.00")
        }).pipe(Effect.provide(erpChainLayers(client, grants)))

        const lotRows = yield* Effect.promise(
          () => client<{ code: string; on_hand: string }[]>`
            select l.code, b.on_hand::text from inventory.lot_balances b
            join inventory.lots l on l.id = b.lot_id
            where b.tenant_id = ${tenantId} order by l.code
          `,
        )

        assert.deepStrictEqual(
          lotRows.map((row) => `${row.code}:${row.on_hand}`),
          ["L1:4", "L2:4", "L3:2"],
        )
      }),
    ),
)
