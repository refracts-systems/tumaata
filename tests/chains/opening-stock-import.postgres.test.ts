import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { runMigrations } from "../../framework/platform/mod.ts"
import {
  AccountingCapabilities,
  GeneralLedgerService,
  MigrationSignOffService,
} from "../../erp/modules/accounting/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../../erp/modules/inventory/mod.ts"
import {
  OnboardingCapabilities,
  OnboardingLive,
  OnboardingService,
  OpeningStockMappingRevision,
  ProductMappingRevision,
} from "../../erp/modules/onboarding/mod.ts"
import { ProductCapabilities } from "../../erp/modules/product/mod.ts"
import { XlsxReaderLive } from "../../erp/runtime/spreadsheet/xlsx-reader.ts"
import { grantsFor, seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "cutover-user", sessionId: "cutover-session" }
const reader = { userAccountId: "cutover-reader", sessionId: "reader-session" }
const cutover = "2026-03-31"

const tagOf = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.flip(effect).pipe(Effect.map(({ _tag }) => _tag))

// [ACC-OPEN-3] [ACC-OPEN-5]
it.effect.skipIf(databaseUrl === undefined)(
  "imports opening stock from a file, and a sign-off closes the clearing account",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        yield* Effect.promise(
          async () =>
            await client`insert into inventory.warehouses (tenant_id, legal_entity_id, name)
              values (${tenantId}, ${legalEntityId}, 'Gudang Utama')`,
        )

        const grants = [
          ...grantsFor(principal.userAccountId, tenantId, [
            ...Object.values(AccountingCapabilities),
            ...Object.values(InventoryCapabilities),
            ...Object.values(OnboardingCapabilities),
            ...Object.values(ProductCapabilities),
          ]),
          ...grantsFor(reader.userAccountId, tenantId, [AccountingCapabilities.ledgerRead]),
        ]

        const chain = erpChainLayers(client, grants)

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const onboarding = yield* OnboardingService
          const signOffs = yield* MigrationSignOffService
          const stock = yield* StockKeepingService
          const scope = { principal, tenantId, today: "2026-04-01" }
          const legal = { principal, tenantId, legalEntityId }

          const chart = yield* ledger.applyChartTemplate({ ...legal, template: "neutral_trading" })
          const equity = chart.find((account) => account.code === "3100")!.id

          /** Loads a file, and gives the error codes, or how many records it created. */
          const load = Effect.fnUntraced(function* (
            objectKind: "product" | "opening_stock",
            ...lines: ReadonlyArray<string>
          ) {
            const { summary } = yield* onboarding.stage({
              ...scope,
              sourceInstance: "accurate-prod",
              objectKind,
              mappingRevision:
                objectKind === "product" ? ProductMappingRevision : OpeningStockMappingRevision,
              csv: lines.join("\n"),
            })

            const batchId = summary.batch.id
            const { batch, invalid } = yield* onboarding.rehearse({ ...scope, batchId })

            return invalid > 0
              ? batch.rehearsal!.errors.map((error) => error.code)
              : (yield* onboarding.apply({ ...scope, batchId })).created
          })

          yield* load(
            "product",
            "source_id,code,name,type,tracking",
            "P1,FLOUR,Tepung,stockable,none",
            "P2,MILK,Susu,stockable,lot",
            "P3,SCALE,Timbangan,stockable,serial",
            "P4,SUGAR,Gula,stockable,none",
          )

          const header = "source_id,warehouse,sku,quantity,value,cutoff_date,lots,serials"

          // ---- What the file itself gets wrong.
          assert.deepStrictEqual(
            yield* load(
              "opening_stock",
              header,
              `1,Gudang Utama,FLOUR,1.5,100,${cutover},,`,
              `2,Gudang Utama,MILK,10,1.500.000,${cutover},,`,
              `3,Gudang Utama,SCALE,2,100,31/03/2026,A=1,S1;S2`,
              `4,Gudang Utama,SUGAR,2,100,${cutover},,`,
              `5,Gudang Utama,sugar,3,100,${cutover},,`,
            ),
            [
              "amount_invalid",
              "date_invalid",
              "identity_invalid",
              "position_duplicate",
              "quantity_invalid",
            ],
          )

          // ---- What Inventory would refuse.
          assert.deepStrictEqual(
            yield* load(
              "opening_stock",
              header,
              `1,Gudang Lain,FLOUR,10,100,${cutover},,`,
              `2,Gudang Utama,NOTHING,10,100,${cutover},,`,
              `3,Gudang Utama,MILK,10,100,${cutover},,`,
              `4,Gudang Utama,SCALE,3,100,${cutover},,S1;S2`,
            ),
            ["identity_mismatch", "item_unknown", "warehouse_unknown"],
          )

          assert.strictEqual(
            yield* load(
              "opening_stock",
              header,
              `1,Gudang Utama,flour,100,250.50,${cutover},,`,
              `2,Gudang Utama,MILK,10,100,${cutover},LOT-A=7@2026-12-31;LOT-B=3,`,
              `3,Gudang Utama,SCALE,2,49.50,${cutover},,S1;S2`,
            ),
            3,
          )
          assert.deepStrictEqual(
            yield* load("opening_stock", header, `9,Gudang Utama,FLOUR,100,250.50,${cutover},,`),
            ["position_taken"],
          )
          assert.strictEqual((yield* stock.valuation(legal)).totalValue, "400.00")

          // ---- A sign-off needs an opening journal and an empty clearing account.
          const sign = { ...legal, asOf: cutover, note: "Neraca saldo Accurate 31 Maret" }

          assert.strictEqual(yield* tagOf(signOffs.sign(sign)), "OpeningJournalNotPosted")

          yield* ledger.postOpeningJournal({
            ...legal,
            postingDate: cutover,
            lines: [
              { role: "cash", debit: "500.00", credit: "0" },
              { role: "migration_clearing", debit: "400.00", credit: "0" },
              { accountId: equity, debit: "0", credit: "900.00" },
            ],
          })

          assert.strictEqual(
            yield* tagOf(signOffs.sign({ ...sign, principal: reader })),
            "AuthorizationDenied",
          )

          const signed = yield* signOffs.sign(sign)
          assert.deepStrictEqual(
            [signed.inventory, signed.receivable, signed.signedBy, signed.withdrawn],
            ["400.00", "0.00", principal.userAccountId, null],
          )
          assert.strictEqual(yield* tagOf(signOffs.sign(sign)), "MigrationAlreadySignedOff")

          // ---- A late load is refused as a whole, and other postings go on.
          const late = [header, `4,Gudang Utama,SUGAR,5,75.00,${cutover},,`]

          assert.strictEqual(yield* tagOf(load("opening_stock", ...late)), "MigrationSignedOff")
          assert.strictEqual((yield* stock.valuation(legal)).totalValue, "400.00")
          yield* ledger.postManualEntry({
            ...legal,
            postingDate: "2026-04-02",
            reference: "manual/1",
            lines: [
              { role: "cash", debit: "1.00", credit: "0" },
              { accountId: equity, debit: "0", credit: "1.00" },
            ],
          })

          // ---- Withdrawing opens it again, and both sign-offs stay on record.
          yield* signOffs.withdraw({ ...legal, reason: "Gula belum masuk" })
          assert.strictEqual(
            yield* tagOf(signOffs.withdraw({ ...legal, reason: "Lagi" })),
            "MigrationNotSignedOff",
          )
          assert.strictEqual(yield* load("opening_stock", ...late), 1)
          assert.strictEqual(yield* tagOf(signOffs.sign(sign)), "MigrationClearingNotZero")
          yield* ledger.postManualEntry({
            ...legal,
            postingDate: cutover,
            reference: "manual/2",
            lines: [
              { role: "migration_clearing", debit: "75.00", credit: "0" },
              { accountId: equity, debit: "0", credit: "75.00" },
            ],
          })
          assert.strictEqual((yield* signOffs.sign(sign)).inventory, "475.00")
          assert.deepStrictEqual(
            (yield* signOffs.list({ ...legal, principal: reader })).map((row) => [
              row.inventory,
              row.withdrawn?.reason ?? null,
            ]),
            [
              ["475.00", null],
              ["400.00", "Gula belum masuk"],
            ],
          )
        }).pipe(
          Effect.provide(
            OnboardingLive.pipe(Layer.provide(XlsxReaderLive), Layer.provideMerge(chain)),
          ),
        )

        const edited = yield* Effect.flip(
          Effect.tryPromise({
            try: async () => await client`update accounting.migration_sign_offs set receivable = 1`,
            catch: (cause) => cause,
          }),
        )

        assert.strictEqual(postgresConstraint(edited), "migration_sign_offs_immutable")
      }),
    ),
  { timeout: 60_000 },
)
