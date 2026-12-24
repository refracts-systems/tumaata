import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { uuidv7 } from "../../../../framework/foundation/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { postgresConstraint } from "../../../../tests/support/postgres-error.ts"
import { AccountingCapabilities, GeneralLedgerService } from "../../accounting/mod.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "lot-keeper", sessionId: "lot-session" }
const clerk = { userAccountId: "receiving-clerk", sessionId: "clerk-session" }

// [INV-TRK-10] ADR-0217
it.effect.skipIf(databaseUrl === undefined)(
  "keeps the facts of a lot, refuses a receipt that says otherwise, and corrects them with a reason",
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
        ].flatMap((capability) => [
          { userAccountId: principal.userAccountId, tenantId, capability },
          ...(capability === InventoryCapabilities.lotCorrect
            ? []
            : [{ userAccountId: clerk.userAccountId, tenantId, capability }]),
        ])

        yield* Effect.gen(function* () {
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const ledger = yield* GeneralLedgerService
          const scope = { principal, tenantId }
          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

          const product = yield* products.createProduct({
            ...scope,
            code: "MILK",
            name: "Susu",
            type: "stockable",
          })

          const milk = yield* stock.registerProductItem({
            ...scope,
            productId: product.id,
            tracking: "lot",
          })

          type Lot = {
            readonly code: string
            readonly expiry?: string
            readonly producedOn?: string
            readonly supplierLot?: string
          }

          const receive = (lot: Lot) =>
            stock.receiveValued({
              ...scope,
              warehouseId: warehouse!.id,
              postingDate: "2026-10-05",
              counterRole: "inventory_adjustment",
              source: { type: "test.receipt", id: uuidv7() },
              lines: [
                {
                  itemId: milk.id,
                  quantity: "2",
                  unitCost: "10.00",
                  identity: { lots: [{ ...lot, quantity: "2" }] },
                },
              ],
            })

          const refused = (lot: Lot) =>
            Effect.flip(receive(lot)).pipe(
              Effect.map((error) => ("reason" in error ? error.reason : error._tag)),
            )

          const first = {
            code: "L1",
            expiry: "2027-01-31",
            producedOn: "2026-09-30",
            supplierLot: "ULT-77",
          }

          yield* receive(first)
          // The same facts, or none at all, are the same lot.
          yield* receive(first)
          yield* receive({ code: "L1" })
          yield* receive({ code: "L2" })

          assert.deepStrictEqual(
            [
              yield* refused({ code: "L1", expiry: "2027-06-30" }),
              yield* refused({ code: "L1", supplierLot: "ULT-78" }),
              yield* refused({ code: "L2", expiry: "2027-06-30" }),
              yield* refused({ code: "L3", expiry: "2026-01-01", producedOn: "2026-02-01" }),
            ],
            [
              "lot L1 is recorded with expiry date 2027-01-31, not 2027-06-30",
              "lot L1 is recorded with supplier lot ULT-77, not ULT-78",
              "lot L2 is recorded with expiry date unknown, not 2027-06-30",
              "lot L3 expires before its production date",
            ],
          )

          // A recall names the lot as the supplier calls it.
          const recalled = yield* stock.listLots({ ...scope, supplierLot: "ULT-77" })
          assert.deepStrictEqual(
            recalled.lots.map(({ code, onHand, producedOn, supplierLot }) => [
              code,
              onHand,
              producedOn,
              supplierLot,
            ]),
            [["L1", "6", "2026-09-30", "ULT-77"]],
          )

          // ---- A wrong date is corrected with a reason, and the lot keeps what it said before.
          const recorded = {
            expiryDate: "2027-01-31",
            producedOn: "2026-09-30",
            supplierLot: "ULT-77",
          }

          const facts = { ...recorded, expiryDate: "2027-06-30" }

          const correct = (change: Partial<typeof facts> = {}, code = "L1", by = principal) =>
            stock.correctLot({
              principal: by,
              tenantId,
              itemId: milk.id,
              code,
              facts: { ...facts, ...change },
              reason: "Salah ketik saat terima",
            })

          const tagOf = (effect: ReturnType<typeof correct>) =>
            Effect.flip(effect).pipe(Effect.map((error) => error._tag))

          assert.deepStrictEqual(
            [
              yield* tagOf(correct({}, "L1", clerk)),
              yield* tagOf(correct({}, "L9")),
              yield* tagOf(correct({ expiryDate: "2026-01-01" })),
            ],
            ["AuthorizationDenied", "TrackedIdentityUnavailable", "TrackedIdentityInvalid"],
          )

          const corrected = yield* correct()
          assert.deepStrictEqual(yield* correct(), corrected)
          assert.deepStrictEqual(
            [corrected.expiryDate, ...corrected.corrections.map(({ before }) => before)],
            ["2027-06-30", recorded],
          )

          yield* receive({ code: "L1", expiry: "2027-06-30" })
          assert.strictEqual(
            yield* refused(first),
            "lot L1 is recorded with expiry date 2027-06-30, not 2027-01-31",
          )

          const trace = yield* stock.traceLot({ ...scope, itemId: milk.id, code: "L1" })
          assert.strictEqual(trace?.expiryDate, "2027-06-30")
          assert.deepStrictEqual(trace?.corrections, corrected.corrections)

          // ---- PostgreSQL holds the same line.
          const constraint = (statement: string) =>
            Effect.promise(() => client.unsafe(statement).then(() => null, postgresConstraint))

          assert.deepStrictEqual(
            [
              yield* constraint(`update inventory.lots set expiry_date = null`),
              yield* constraint(`update inventory.lot_corrections set reason = 'x'`),
              yield* constraint(`truncate inventory.lot_corrections`),
            ],
            ["lots_correction_required", "lot_corrections_immutable", "lot_corrections_immutable"],
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 120_000 },
)
