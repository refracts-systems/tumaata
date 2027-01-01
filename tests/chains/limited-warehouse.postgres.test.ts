import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import {
  AccountingCapabilities,
  AccountingService,
  GeneralLedgerService,
} from "../../erp/modules/accounting/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  makeStockConditionService,
  StockKeepingService,
  StockLists,
} from "../../erp/modules/inventory/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import {
  AuthorizationCapabilities,
  beyondWarehouseCapabilities,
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

// ADR-0199 decision 1. [INV-ENT-1]
it.effect.skipIf(databaseUrl === undefined)(
  "keeps a person who is limited to one warehouse out of the other one of the same company",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, duties, tenantId, people, allow, as } = yield* accessFixture(
          client,
          ["admin", "clerk", "split"],
        )

        const everything = Object.values(InventoryCapabilities)

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleRead,
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          AuthorizationCapabilities.dutyRuleRead,
          AuthorizationCapabilities.dutyRuleConfigure,
          ...everything,
          ...Object.values(AccountingCapabilities),
          ...Object.values(ProductCapabilities),
        ])

        const admin = as(people.admin)
        const clerk = as(people.clerk)

        yield* Effect.gen(function* () {
          const accounting = yield* AccountingService
          const conditions = yield* makeStockConditionService
          const inventory = yield* InventoryService
          const ledger = yield* GeneralLedgerService
          const products = yield* ProductService
          const stock = yield* StockKeepingService

          const { legalEntityId } = yield* Effect.promise(() =>
            seedLegalEntity(client, tenantId, "PT Contoh"),
          )

          const legal = { ...admin, legalEntityId }
          yield* ledger.applyChartTemplate({ ...legal, template: "neutral_trading" })
          yield* accounting.openPeriod({ ...legal, startsOn: "2026-01-01", endsOn: "2026-12-31" })

          const itemCalled = Effect.fnUntraced(function* (code: string) {
            const { id } = yield* products.createProduct({
              ...admin,
              code,
              name: code,
              type: "stockable",
            })

            yield* stock.registerProductItem({ ...admin, productId: id })

            return id
          })

          const itemId = yield* itemCalled("KOTAK")
          const numbered = yield* itemCalled("NOMOR")
          yield* stock.setItemTracking({ ...admin, itemId: numbered, tracking: "serial" })

          const receiptOf = (warehouseId: string) => ({
            warehouseId,
            postingDate: day,
            source: { type: "test.document", id: uuidv7() },
            counterRole: "goods_received_not_invoiced" as const,
          })

          const stocked = Effect.fnUntraced(function* (name: string, serial: string) {
            const { id: warehouseId } = yield* inventory.createWarehouse({ ...legal, name })
            const receipt = receiptOf(warehouseId)

            yield* stock.receiveValued({
              ...admin,
              ...receipt,
              lines: [
                { itemId, quantity: "50", unitCost: "2.00" },
                {
                  itemId: numbered,
                  quantity: "1",
                  unitCost: "9.00",
                  identity: { serials: [serial] },
                },
              ],
            })

            const reserve = inventory.reserveStock({
              ...admin,
              warehouseId,
              itemId,
              quantity: "2",
            })

            return {
              warehouseId,
              source: receipt.source,
              releaseId: (yield* reserve).id,
              fulfillId: (yield* reserve).id,
            }
          })

          const here = yield* stocked("Gudang sini", "SN-SINI")
          const there = yield* stocked("Gudang sana", "SN-SANA")
          const third = yield* stocked("Gudang lain", "SN-LAIN")

          // ---- The role: only what a warehouse can limit, in one warehouse that exists.
          const role = yield* roles.create({
            ...admin,
            name: "Gudang",
            capabilities: everything.filter((id) => beyondWarehouseCapabilities([id]).length === 0),
          })

          const wide = yield* roles.create({
            ...admin,
            name: "Nilai stok",
            capabilities: [InventoryCapabilities.valuationRead],
          })

          const toClerk = {
            ...admin,
            roleId: role.id,
            userAccountId: people.clerk,
            warehouseId: here.warehouseId,
            reason: "Jabatan",
          }

          assert.deepStrictEqual(
            yield* refusals([
              roles.grant({ ...toClerk, warehouseId: uuidv7() }),
              roles.grant({ ...toClerk, legalEntityId }),
              roles.grant({ ...toClerk, scope: "legal_entity" }),
              roles.grant({ ...toClerk, roleId: wide.id }),
            ]),
            ["GrantWarehouseNotFound", "SchemaError", "SchemaError", "RoleCannotBeLimited"],
          )

          const grant = yield* roles.grant(toClerk)

          assert.deepStrictEqual(
            [grant.scope, grant.legalEntityId, grant.warehouseId],
            ["warehouse", legalEntityId, here.warehouseId],
          )

          assert.deepStrictEqual(
            yield* refusals([
              roles.grant(toClerk),
              roles.update({
                ...admin,
                roleId: role.id,
                name: role.name,
                description: "",
                capabilities: [...role.capabilities, InventoryCapabilities.valuationRead],
              }),
            ]),
            ["RoleAlreadyGranted", "RoleCannotBeLimited"],
          )

          // ---- Every read of rights says one warehouse, and none says the legal entity.
          const read = InventoryCapabilities.stockRead
          const where = { legalEntityId, warehouseId: here.warehouseId }

          assert.deepStrictEqual(
            yield* refusals([
              authorization.authorize({ ...clerk, capability: read, ...where }),
              authorization.authorize({ ...clerk, capability: read, legalEntityId }),
              authorization.authorize({ ...clerk, capability: read }),
              authorization.legalEntityReach({ ...clerk, capability: read }),
            ]),
            [null, "AuthorizationDenied", "AuthorizationDenied", "AuthorizationDenied"],
          )

          const held = yield* authorization.listEffectiveCapabilities({
            tenantId,
            userAccountId: people.clerk,
          })

          assert.deepStrictEqual([held.tenant, held.legalEntities], [[], []])
          assert.deepStrictEqual(
            held.warehouses.map(({ capabilities: _capabilities, ...place }) => place),
            [{ warehouseId: here.warehouseId, legalEntityId }],
          )

          const [source] = (yield* roles.memberAccess({ ...admin, userAccountId: people.clerk }))
            .capabilities[0]!.sources

          assert.strictEqual(source!.warehouseId, here.warehouseId)

          // Valued stock posts a journal, which belongs to the legal entity and has its own role.
          const journals = yield* roles.create({
            ...admin,
            name: "Jurnal dokumen",
            capabilities: [AccountingCapabilities.documentJournalPost],
          })

          const { warehouseId: _, ...person } = toClerk
          yield* roles.grant({ ...person, roleId: journals.id, legalEntityId })

          // ---- Every command and read about one warehouse.
          const commandsOf = (scope: typeof admin, books: typeof here): ReadonlyArray<Command> => {
            const at = { ...scope, warehouseId: books.warehouseId }
            const valued = { ...scope, ...receiptOf(books.warehouseId) }

            const condition = (from: "available" | "blocked", to: "available" | "blocked") =>
              conditions.change({
                ...at,
                changeId: uuidv7(),
                itemId,
                from,
                to,
                quantity: "1",
                reason: "rusak",
              })

            return [
              inventory.listStockBalances(at),
              inventory.listStockReservations(at),
              inventory.listStockMovements(at),
              stock.listLots(at),
              stock.proposeLots({ ...at, on: day, lines: [{ itemId, quantity: "1" }] }),
              inventory.receiveStock({ ...at, itemId, quantity: "3" }),
              inventory.adjustStock({
                ...at,
                itemId,
                adjustment: "-1",
                unitOfMeasure: "EA",
                reason: "rusak",
                commandId: uuidv7(),
                correlationId: uuidv7(),
                idempotencyKey: uuidv7(),
              }),
              inventory.reserveStock({ ...at, itemId, quantity: "1" }),
              inventory.releaseReservation({ ...scope, reservationId: books.releaseId }),
              inventory.fulfillReservation({ ...scope, reservationId: books.fulfillId }),
              stock.receiveValued({
                ...valued,
                lines: [{ itemId, quantity: "4", unitCost: "2.00" }],
              }),
              stock.issueValued({
                ...valued,
                counterRole: "cost_of_goods_sold",
                lines: [{ itemId, quantity: "1" }],
              }),
              stock.countStock({
                ...at,
                postingDate: day,
                countId: uuidv7(),
                lines: [{ itemId, countedQuantity: "40" }],
              }),
              condition("available", "blocked"),
              condition("blocked", "available"),
            ]
          }

          const done = commandsOf(admin, here).map(() => null)
          const denied = done.map(() => "AuthorizationDenied")
          assert.deepStrictEqual(yield* refusals(commandsOf(clerk, there)), denied)
          // The refused commands changed nothing: each still works there for the admin.
          assert.deepStrictEqual(yield* refusals(commandsOf(admin, there)), done)

          assert.deepStrictEqual(yield* refusals(commandsOf(clerk, here)), done)

          // The lists show this warehouse and no other, and the legal entity opens nothing more.
          const lists = yield* StockLists
          const mine = { ...clerk, legalEntityId }

          const [balance] = yield* inventory
            .listStockBalances({ ...clerk, warehouseId: here.warehouseId })
            .pipe(Effect.map((balances) => balances.filter((stored) => stored.itemId === itemId)))

          const listedItem = (yield* lists.stock.list(mine)).documents.find(
            ({ id }) => id === itemId,
          )

          assert.deepStrictEqual([listedItem?.onHand, listedItem?.warehouses], [balance?.onHand, 1])

          const moved = (yield* lists.movements.list(mine)).documents
          assert.isNotEmpty(moved)
          assert.deepStrictEqual(
            [...new Set(moved.map(({ warehouseId }) => warehouseId))],
            [here.warehouseId],
          )

          // A source that moved stock elsewhere gives nothing of it, and the rest needs the entity.
          assert.deepStrictEqual(
            yield* refusals([
              stock.receiveValued({
                ...clerk,
                ...receiptOf(here.warehouseId),
                source: there.source,
                lines: [{ itemId, quantity: "1", unitCost: "1.00" }],
              }),
              inventory.createWarehouse({ ...legal, ...clerk, name: "Baru" }),
              stock.valuation({ ...clerk, legalEntityId }),
            ]),
            ["AuthorizationDenied", "AuthorizationDenied", "AuthorizationDenied"],
          )

          // ---- A transfer needs both warehouses, and whoever sees one side sees it.
          const moving = (scope: typeof admin, from: typeof here, to: typeof here) =>
            inventory.createTransfer({
              ...scope,
              sourceWarehouseId: from.warehouseId,
              destinationWarehouseId: to.warehouseId,
              lines: [{ itemId, quantity: "1" }],
            })

          const incoming = yield* moving(admin, there, here)
          const outgoing = yield* moving(admin, here, there)
          yield* moving(admin, there, third)
          yield* inventory.confirmTransfer({ ...admin, transferId: outgoing.id })

          assert.deepStrictEqual(
            yield* refusals([
              moving(clerk, here, there),
              moving(clerk, there, here),
              inventory.confirmTransfer({ ...clerk, transferId: incoming.id }),
              inventory.completeTransfer({ ...clerk, transferId: outgoing.id }),
            ]),
            Array.from({ length: 4 }, () => "AuthorizationDenied"),
          )

          assert.sameMembers(
            (yield* inventory.listStockTransfers(clerk)).map(({ id }) => id),
            [incoming.id, outgoing.id],
          )

          // ---- Lists that name no warehouse keep only the clerk's rows.
          const only = Effect.fnUntraced(function* (
            rows: Effect.Effect<
              ReadonlyArray<{ readonly warehouseId: string }>,
              { readonly _tag: string }
            >,
          ) {
            return [...new Set((yield* rows).map(({ warehouseId }) => warehouseId))]
          })

          for (const rows of [
            Effect.map(inventory.listWarehouses({ ...clerk, legalEntityId }), (found) =>
              found.map(({ id }) => ({ warehouseId: id })),
            ),
            inventory.listStockBalances(clerk),
            inventory.listStockReservations(clerk),
            inventory.listStockMovements(clerk),
          ]) {
            assert.deepStrictEqual(yield* only(rows), [here.warehouseId])
          }

          assert.deepStrictEqual(
            yield* Effect.forEach(["SN-SINI", "SN-SANA"], (serial) =>
              Effect.map(stock.lookupSerial({ ...clerk, serial }), (found) => found.length),
            ),
            [1, 0],
          )
          assert.deepStrictEqual(
            (yield* stock.findSerials({ ...clerk, text: "sn-s", limit: 5 })).units.map(
              ({ serial }) => serial,
            ),
            ["SN-SINI"],
          )

          // [INV-TRK-8] A lot in two warehouses: the clerk follows one, and is told that it is not all.
          const milk = yield* itemCalled("SUSU")
          yield* stock.setItemTracking({ ...admin, itemId: milk, tracking: "lot" })

          for (const { warehouseId } of [here, there]) {
            yield* stock.receiveValued({
              ...admin,
              ...receiptOf(warehouseId),
              lines: [
                {
                  itemId: milk,
                  quantity: "7",
                  unitCost: "1.00",
                  identity: { lots: [{ code: "L1", quantity: "7" }] },
                },
              ],
            })
          }

          const followed = yield* Effect.forEach([admin, clerk], (scope) =>
            stock.traceLot({ ...scope, itemId: milk, code: "L1" }),
          )

          assert.deepStrictEqual(
            followed.map((trace) => [
              trace?.everywhere,
              trace?.stock.map(({ warehouseName }) => warehouseName),
              trace?.moves.map(({ quantity }) => quantity),
              trace?.namedOnHand,
            ]),
            [
              [true, ["Gudang sana", "Gudang sini"], ["7", "7"], "0"],
              [false, ["Gudang sini"], ["7"], "0"],
            ],
          )

          // ---- Two duties in two warehouses do not meet; in one warehouse they do.
          yield* duties.create({
            ...admin,
            first: InventoryCapabilities.stockCount,
            second: InventoryCapabilities.stockAdjust,
            risk: "Menghitung lalu menyesuaikan",
          })

          const giveSplit = Effect.fnUntraced(function* (
            capability: (typeof everything)[number],
            warehouseId: string,
          ) {
            const { id: roleId } = yield* roles.create({
              ...admin,
              name: `${capability} ${warehouseId}`,
              capabilities: [capability],
            })

            return yield* roles.grant({
              ...toClerk,
              roleId,
              warehouseId,
              userAccountId: people.split,
            })
          })

          yield* giveSplit(InventoryCapabilities.stockCount, here.warehouseId)
          yield* giveSplit(InventoryCapabilities.stockAdjust, there.warehouseId)

          const refused = yield* Effect.flip(
            giveSplit(InventoryCapabilities.stockAdjust, here.warehouseId),
          )

          assert.deepStrictEqual(
            "conflicts" in refused
              ? refused.conflicts.map((conflict) => [conflict.legalEntityId, conflict.warehouseId])
              : null,
            [[legalEntityId, here.warehouseId]],
          )
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }),
    ),
  { timeout: 120_000 },
)
