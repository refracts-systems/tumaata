import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import {
  AccountingCapabilities,
  AccountingService,
  ExchangeRateService,
  GeneralLedgerService,
} from "../../erp/modules/accounting/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import {
  AuthorizationCapabilities,
  tenantOnlyCapabilities,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const day = "2026-03-10"

type Command = Effect.Effect<unknown, { readonly _tag: string }>

/** The tag each command is refused with, or null for one that is done. */
const refusals = (commands: ReadonlyArray<Command>) =>
  Effect.forEach(commands, (command) =>
    Effect.match(command, { onSuccess: () => null, onFailure: ({ _tag }) => _tag }),
  )

// ADR-0187. [ACC-ENT-1] [INV-ENT-1]
it.effect.skipIf(databaseUrl === undefined)(
  "posts to the ledger and moves stock of one legal entity for a person limited to it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "clerk",
          "stranger",
        ])

        const everything = [
          ...Object.values(AccountingCapabilities),
          ...Object.values(InventoryCapabilities),
        ]

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          ...everything,
          ...Object.values(ProductCapabilities),
        ])

        const admin = as(people.admin)
        const clerk = as(people.clerk)

        yield* Effect.gen(function* () {
          const accounting = yield* AccountingService
          const ledger = yield* GeneralLedgerService
          const rates = yield* ExchangeRateService
          const inventory = yield* InventoryService
          const stock = yield* StockKeepingService
          const products = yield* ProductService

          const itemCalled = Effect.fnUntraced(function* (code: string) {
            const product = yield* products.createProduct({
              ...admin,
              code,
              name: code,
              type: "stockable",
            })

            yield* stock.registerProductItem({ ...admin, productId: product.id })

            return product.id
          })

          const counted = yield* itemCalled("COUNTED")
          const valued = yield* itemCalled("VALUED")
          const opened = yield* itemCalled("OPENED")
          const numbered = yield* itemCalled("NUMBERED")
          yield* stock.setItemTracking({ ...admin, itemId: numbered, tracking: "serial" })

          /** An entity with stock, open reservations, and transfers, all made by the admin. */
          const booksOf = Effect.fnUntraced(function* (name: string, serial: string) {
            const { legalEntityId } = yield* Effect.promise(() =>
              seedLegalEntity(client, tenantId, name),
            )

            const period = yield* accounting.openPeriod({
              ...admin,
              legalEntityId,
              startsOn: "2026-01-01",
              endsOn: "2026-12-31",
            })

            const closing = yield* accounting.openPeriod({
              ...admin,
              legalEntityId,
              startsOn: "2025-01-01",
              endsOn: "2025-12-31",
            })

            const [account] = yield* ledger.applyChartTemplate({
              ...admin,
              legalEntityId,
              template: "neutral_trading",
            })

            const warehouse = yield* inventory.createWarehouse({
              ...admin,
              legalEntityId,
              name: `${name} utama`,
            })

            const second = yield* inventory.createWarehouse({
              ...admin,
              legalEntityId,
              name: `${name} kedua`,
            })

            const held = { ...admin, warehouseId: warehouse.id, itemId: counted }
            yield* inventory.receiveStock({ ...held, quantity: "50" })
            const release = yield* inventory.reserveStock({ ...held, quantity: "2" })
            const fulfill = yield* inventory.reserveStock({ ...held, quantity: "2" })

            const transfer = () =>
              inventory.createTransfer({
                ...admin,
                sourceWarehouseId: warehouse.id,
                destinationWarehouseId: second.id,
                lines: [{ itemId: counted, quantity: "1" }],
              })

            const draft = yield* transfer()
            const underway = yield* transfer()
            yield* inventory.confirmTransfer({ ...admin, transferId: underway.id })

            const source = { type: "test.document", id: uuidv7() }

            yield* stock.receiveValued({
              ...admin,
              warehouseId: warehouse.id,
              postingDate: day,
              source,
              counterRole: "goods_received_not_invoiced",
              lines: [
                {
                  itemId: numbered,
                  quantity: "1",
                  unitCost: "9.00",
                  identity: { serials: [serial] },
                },
              ],
            })

            return {
              legalEntityId,
              source,
              periodId: period.id,
              closingId: closing.id,
              accountId: account!.id,
              warehouseId: warehouse.id,
              secondId: second.id,
              releaseId: release.id,
              fulfillId: fulfill.id,
              draftId: draft.id,
              underwayId: underway.id,
            }
          })

          const here = yield* booksOf("PT Sini", "SN-SINI")
          const elsewhere = yield* booksOf("PT Sana", "SN-SANA")

          const role = yield* roles.create({
            ...admin,
            name: "Gudang dan buku",
            capabilities: everything.filter(
              (capability) => tenantOnlyCapabilities([capability]).length === 0,
            ),
          })

          yield* roles.grant({
            ...admin,
            roleId: role.id,
            userAccountId: people.clerk,
            legalEntityId: here.legalEntityId,
            reason: "Jabatan",
          })

          /** Every command and read about one entity. Each works once, so a refusal must not act. */
          const commandsOf = (
            scope: typeof admin,
            books: typeof here,
            run: string,
          ): ReadonlyArray<Command> => {
            const { warehouseId, legalEntityId } = books
            const legal = { ...scope, legalEntityId }
            const at = { ...scope, warehouseId }
            const document = () => ({ type: "test.document", id: uuidv7() })

            const entry = (reference: string) => ({
              ...legal,
              postingDate: day,
              reference: `${run}/${reference}`,
              lines: [
                { role: "cash" as const, debit: "5.00", credit: "0" },
                { role: "revenue" as const, debit: "0", credit: "5.00" },
              ],
            })

            return [
              ledger.postManualEntry(entry("manual")),
              ledger.postDocumentEntry({ ...entry("document"), source: document() }),
              ledger.checkDocumentCurrency({ ...legal, currency: "IDR" }),
              ledger.postOpeningJournal({
                ...legal,
                postingDate: "2026-01-01",
                lines: [
                  { role: "cash", debit: "5.00", credit: "0" },
                  { role: "migration_clearing", debit: "0", credit: "5.00" },
                ],
              }),
              ledger.listPostingRules(legal),
              accounting.openPeriod({ ...legal, startsOn: "2027-01-01", endsOn: "2027-12-31" }),
              accounting.closePeriod({ ...legal, periodId: books.closingId }),
              accounting.listAccountingPeriods(legal),
              accounting.listAccountingConfigurations(legal),
              rates.legalEntityCurrencies({ ...scope, legalEntityIds: [legalEntityId] }),
              inventory.listWarehouses(legal),
              inventory.createWarehouse({ ...legal, name: `Gudang ${run}` }),
              inventory.listStockBalances(at),
              inventory.listStockReservations(at),
              inventory.listStockTransfers(at),
              inventory.listStockMovements(at),
              stock.listLots(at),
              inventory.receiveStock({ ...at, itemId: counted, quantity: "3" }),
              inventory.adjustStock({
                ...at,
                itemId: counted,
                adjustment: "-1",
                unitOfMeasure: "EA",
                reason: "rusak",
                commandId: uuidv7(),
                correlationId: uuidv7(),
                idempotencyKey: uuidv7(),
              }),
              inventory.reserveStock({ ...at, itemId: counted, quantity: "1" }),
              inventory.releaseReservation({ ...scope, reservationId: books.releaseId }),
              inventory.fulfillReservation({ ...scope, reservationId: books.fulfillId }),
              inventory.createTransfer({
                ...scope,
                sourceWarehouseId: warehouseId,
                destinationWarehouseId: books.secondId,
                lines: [{ itemId: counted, quantity: "1" }],
              }),
              inventory.confirmTransfer({ ...scope, transferId: books.draftId }),
              inventory.completeTransfer({ ...scope, transferId: books.underwayId }),
              stock.receiveValued({
                ...at,
                postingDate: day,
                source: document(),
                counterRole: "goods_received_not_invoiced",
                lines: [{ itemId: valued, quantity: "4", unitCost: "2.00" }],
              }),
              stock.issueValued({
                ...at,
                postingDate: day,
                source: document(),
                counterRole: "cost_of_goods_sold",
                lines: [{ itemId: valued, quantity: "1" }],
              }),
              stock.countStock({
                ...at,
                postingDate: day,
                countId: uuidv7(),
                lines: [{ itemId: valued, countedQuantity: "2" }],
              }),
              stock.loadOpeningStock({
                ...at,
                openingId: uuidv7(),
                cutoffDate: "2026-01-01",
                lines: [
                  {
                    itemId: opened,
                    quantity: "2",
                    sourceValue: "8.00",
                    tracking: "none",
                    reservedQuantity: "0",
                    inTransitQuantity: "0",
                  },
                ],
              }),
              stock.valuation(legal),
              ledger.configurePostingRule({
                ...legal,
                role: "cash",
                accountId: books.accountId,
              }),
            ]
          }

          const done = commandsOf(admin, here, "").map(() => null)
          const denied = done.map(() => "AuthorizationDenied")

          assert.deepStrictEqual(yield* refusals(commandsOf(clerk, elsewhere, "clerk")), denied)
          assert.deepStrictEqual(
            yield* refusals(commandsOf(as(people.stranger), here, "stranger")),
            denied,
          )
          assert.deepStrictEqual(yield* refusals(commandsOf(clerk, here, "clerk")), done)
          // The refused commands changed nothing: each still works there for the admin.
          assert.deepStrictEqual(yield* refusals(commandsOf(admin, elsewhere, "admin")), done)

          // ---- Lists that name no entity keep only the clerk's rows.
          const mine = new Set([here.warehouseId, here.secondId])

          const lists = Effect.fnUntraced(function* (scope: typeof admin) {
            const warehouses = yield* inventory.listWarehouses(scope)
            const balances = yield* inventory.listStockBalances(scope)
            const reservations = yield* inventory.listStockReservations(scope)
            const transfers = yield* inventory.listStockTransfers(scope)
            const movements = yield* inventory.listStockMovements(scope)
            const periods = yield* accounting.listAccountingPeriods(scope)
            const configured = yield* accounting.listAccountingConfigurations(scope)
            const journals = yield* accounting.listJournalEntries(scope)

            const legalEntities = [warehouses, transfers, periods, configured].map(
              (rows) => new Set(rows.map((row) => row.legalEntityId)).size,
            )

            return {
              legalEntities,
              runs: journals
                .map(({ reference }) => reference)
                .filter((name) => name.endsWith("/manual")),
              others: [balances, reservations, movements].map((rows) =>
                rows.some((row) => !mine.has(row.warehouseId)),
              ),
            }
          })

          assert.deepStrictEqual(yield* lists(admin), {
            legalEntities: [2, 2, 2, 2],
            runs: ["admin/manual", "clerk/manual"],
            others: [true, true, true],
          })

          const created = (yield* inventory.listWarehouses(clerk)).find(
            ({ name }) => name === "Gudang clerk",
          )

          mine.add(created!.id)
          assert.deepStrictEqual(yield* lists(clerk), {
            legalEntities: [1, 1, 1, 1],
            runs: ["clerk/manual"],
            others: [false, false, false],
          })

          assert.deepStrictEqual(
            yield* Effect.forEach(["SN-SINI", "SN-SANA"], (serial) =>
              Effect.map(stock.lookupSerial({ ...clerk, serial }), (found) => found.length),
            ),
            [1, 0],
          )

          // ---- An id used in another entity gives nothing of what it recorded there.
          const repeatOf = (scope: typeof admin) =>
            stock.receiveValued({
              ...scope,
              warehouseId: here.warehouseId,
              postingDate: day,
              source: elsewhere.source,
              counterRole: "goods_received_not_invoiced",
              lines: [{ itemId: valued, quantity: "1", unitCost: "1.00" }],
            })

          assert.deepStrictEqual(yield* refusals([repeatOf(clerk)]), ["AuthorizationDenied"])
          assert.strictEqual((yield* repeatOf(admin)).legalEntityId, elsewhere.legalEntityId)

          const [elsewhereEntry] = (yield* accounting.listJournalEntries(admin)).filter(
            ({ reference }) => reference === "admin/manual",
          )

          assert.deepStrictEqual(
            yield* refusals([
              ledger.postManualEntry({
                ...clerk,
                legalEntityId: here.legalEntityId,
                postingDate: day,
                reference: elsewhereEntry!.reference,
                lines: [
                  { role: "cash", debit: "5.00", credit: "0" },
                  { role: "revenue", debit: "0", credit: "5.00" },
                ],
              }),
            ]),
            ["JournalIdempotencyConflict"],
          )

          // ---- A command that names two entities needs both, and what does not exist is not told.
          assert.deepStrictEqual(
            yield* refusals([
              rates.legalEntityCurrencies({
                ...clerk,
                legalEntityIds: [here.legalEntityId, elsewhere.legalEntityId],
              }),
              inventory.createTransfer({
                ...clerk,
                sourceWarehouseId: here.warehouseId,
                destinationWarehouseId: elsewhere.warehouseId,
                lines: [{ itemId: counted, quantity: "1" }],
              }),
              inventory.releaseReservation({ ...clerk, reservationId: uuidv7() }),
            ]),
            ["AuthorizationDenied", "AuthorizationDenied", "AuthorizationDenied"],
          )
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }),
    ),
  { timeout: 120_000 },
)
