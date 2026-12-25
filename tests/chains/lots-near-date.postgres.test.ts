import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  StockConditionService,
  StockConditionsLive,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const keeper = { userAccountId: "keeper", sessionId: "keeper-session" }

// [INV-TRK-12] ADR-0227
it.effect.skipIf(databaseUrl === undefined)(
  "tells of a warehouse whose usable stock is near its last day, and stops when somebody dealt with it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          AccountingCapabilities,
          InventoryCapabilities,
          ProductCapabilities,
          SituationsCapabilities,
        ]
          .flatMap((owner) => Object.values(owner))
          .map((capability) => ({ userAccountId: keeper.userAccountId, tenantId, capability }))

        yield* Effect.gen(function* () {
          const scope = { principal: keeper, tenantId }
          const ledger = yield* GeneralLedgerService
          const inventory = yield* InventoryService
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const conditions = yield* StockConditionService
          const situations = yield* SituationsService

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })
          const shop = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Toko" })

          const { id: productId } = yield* products.createProduct({
            ...scope,
            code: "YOGURT",
            name: "Yogurt",
            type: "stockable",
          })

          const { id: itemId } = yield* stock.registerProductItem({
            ...scope,
            productId,
            tracking: "lot",
          })

          const receive = (
            warehouseId: string,
            lot: {
              readonly code: string
              readonly producedOn?: string
              readonly retestOn?: string
              readonly expiry?: string
            },
          ) =>
            stock.receiveValued({
              ...scope,
              warehouseId,
              postingDate: "2026-10-01",
              counterRole: "inventory_adjustment",
              source: { type: "test.receipt", id: uuidv7() },
              lines: [
                {
                  itemId,
                  quantity: "5",
                  unitCost: "10.00",
                  identity: { lots: [{ ...lot, quantity: "5" }] },
                },
              ],
            })

          // A year of life, thirty days of life, one that is tested in between, and no date at all.
          const year = { code: "YEAR", producedOn: "2026-10-01", expiry: "2027-10-01" }
          yield* receive(main.id, year)
          yield* receive(shop.id, { code: "MONTH", producedOn: "2026-10-01", expiry: "2026-10-31" })
          yield* receive(shop.id, {
            code: "TESTED",
            producedOn: "2026-10-01",
            retestOn: "2027-06-01",
            expiry: "2028-10-01",
          })
          yield* receive(main.id, { code: "PLAIN" })

          const near = (on: string) =>
            stock
              .lotsNearDate({ ...scope, legalEntityId, on })
              .pipe(
                Effect.map((found) =>
                  found.map(({ code, reason, quantity, daysLeft }) => [
                    code,
                    reason,
                    quantity,
                    daysLeft,
                  ]),
                ),
              )

          // ---- A short life is near its end in its last third, a long one in its last month.
          assert.deepStrictEqual(yield* near("2026-10-20"), [])
          assert.deepStrictEqual(yield* near("2026-10-21"), [["MONTH", "expiry", "5", 10]])
          assert.deepStrictEqual(yield* near("2027-05-02"), [
            ["MONTH", "expiry", "5", -183],
            ["TESTED", "retest", "5", 30],
          ])

          /** The warehouses that are told of, after looking on this day. */
          const told = Effect.fnUntraced(function* (on: string) {
            yield* situations.detect({ ...scope, legalEntityId, at: `${on}T10:00:00.000Z` })
            const open = yield* situations.list({ ...scope, status: "open" })

            return open.flatMap(({ type, subjectId, severity }) =>
              type === "lot_date_near" ? [[subjectId, severity]] : [],
            )
          })

          // ---- One situation stands for the warehouse, and it is high once a lot may not leave.
          assert.deepStrictEqual(yield* told("2026-10-20"), [])
          assert.deepStrictEqual(yield* told("2026-10-31"), [[shop.id, "medium"]])
          assert.deepStrictEqual(yield* told("2026-11-01"), [[shop.id, "high"]])

          // ---- Units that are blocked need nobody any more.
          yield* conditions.change({
            ...scope,
            changeId: uuidv7(),
            warehouseId: shop.id,
            itemId,
            quantity: "5",
            identity: { lots: [{ code: "MONTH", quantity: "5" }] },
            from: "available",
            to: "blocked",
            reason: "Kedaluwarsa",
          })
          assert.deepStrictEqual(yield* told("2026-11-02"), [])

          // ---- A lot that was tested again is not near its date.
          assert.deepStrictEqual(yield* told("2027-06-02"), [[shop.id, "high"]])
          yield* conditions.renewLot({
            ...scope,
            itemId,
            code: "TESTED",
            retestOn: "2028-06-01",
            reason: "Lulus uji",
          })
          assert.deepStrictEqual(yield* told("2027-06-03"), [])
          assert.deepStrictEqual(yield* told("2027-09-15"), [[main.id, "medium"]])
          // An expired lot says so, also when it had to be tested before that.
          assert.deepStrictEqual((yield* near("2028-10-02")).at(-1), ["TESTED", "expiry", "5", -1])
        }).pipe(
          Effect.provide(
            StockConditionsLive.pipe(Layer.provideMerge(erpChainLayers(client, grants))),
          ),
        )
      }),
    ),
  { timeout: 120_000 },
)
