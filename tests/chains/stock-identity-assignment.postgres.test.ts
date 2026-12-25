import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  IdentityAssignmentService,
  IdentityAssignmentsLive,
  InventoryCapabilities,
  InventoryService,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

/** The test closes the stock day of the database clock, so what it posts belongs to that day too. */
const today = new Date().toISOString().slice(0, 10)
const principal = { userAccountId: "identity-user", sessionId: "identity-session" }

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [INV-TRK-7] ADR-0196: stock on hand gets its lots or serials without a movement or a journal.
it.effect.skipIf(databaseUrl === undefined)(
  "names every unit on hand and starts tracking without moving stock",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...Object.values(InventoryCapabilities),
          ...Object.values(ProductCapabilities),
          AccountingCapabilities.chartApply,
          AccountingCapabilities.postingRuleConfigure,
          AccountingCapabilities.documentJournalPost,
          AccountingCapabilities.ledgerRead,
        ].map((capability) => ({ userAccountId: principal.userAccountId, tenantId, capability }))

        const chain = erpChainLayers(client, grants)
        const assignments = IdentityAssignmentsLive.pipe(Layer.provide(chain))

        /** Everything an assignment must leave as it is. */
        const books = () =>
          Effect.promise(
            () => client`
              select
                (select count(*)::int from inventory.movements) as movements,
                (select count(*)::int from inventory.valuation_entries) as entries,
                (select count(*)::int from accounting.journal_entries) as journals,
                (select string_agg(on_hand::text, ',' order by warehouse_id, item_id)
                  from inventory.stock_balances) as balances,
                (select string_agg(quantity || ':' || value, ',' order by item_id)
                  from inventory.item_valuations) as valuations
            `,
          ).pipe(Effect.map(([row]) => ({ ...row })))

        const constraintOf = <A>(run: () => Promise<A>) =>
          Effect.tryPromise({
            try: run,
            // SAFETY: driver errors carry the violated constraint name.
            catch: (cause) => cause as { constraint_name?: string },
          }).pipe(
            Effect.flip,
            Effect.map((error) => error.constraint_name),
          )

        yield* Effect.gen(function* () {
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const inventory = yield* InventoryService
          const identities = yield* IdentityAssignmentService
          const ledger = yield* GeneralLedgerService
          const scope = { principal, tenantId }

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })
          const shop = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Toko" })

          const late = yield* inventory.createWarehouse({
            ...scope,
            legalEntityId,
            name: "Baru",
          })

          const item = (code: string) =>
            Effect.gen(function* () {
              const product = yield* products.createProduct({
                ...scope,
                code,
                name: code,
                type: "stockable",
              })

              return (yield* stock.registerProductItem({ ...scope, productId: product.id })).id
            })

          const laptop = yield* item("LAPTOP")
          const milk = yield* item("MILK")
          const sold = yield* item("SOLD")

          const receive = (
            warehouseId: string,
            itemId: string,
            quantity: string,
            identity?: { readonly serials: ReadonlyArray<string> },
          ) =>
            stock.receiveValued({
              ...scope,
              warehouseId,
              source: { type: "procurement.receipt", id: uuidv7() },
              postingDate: today,
              counterRole: "goods_received_not_invoiced",
              lines: [
                { itemId, quantity, unitCost: "10.00", ...(identity ? { identity } : undefined) },
              ],
            })

          yield* receive(main.id, laptop, "3")
          yield* receive(shop.id, laptop, "1")
          yield* receive(main.id, milk, "10")

          type Lines = Parameters<typeof identities.assign>[0]["lines"]

          const assign = (itemId: string, tracking: "none" | "lot" | "serial", lines: Lines) =>
            identities.assign({
              ...scope,
              itemId,
              tracking,
              reason: "Mulai lacak garansi",
              countedBy: "Sari",
              lines,
            })

          const serialsIn = (warehouseId: string, ...serials: ReadonlyArray<string>) => ({
            warehouseId,
            identity: { serials },
          })

          const all = [serialsIn(main.id, "SN-1", "SN-2", "SN-3"), serialsIn(shop.id, "SN-4")]
          const before = yield* books()

          // ---- Every unit in every warehouse, each once, or nothing at all.
          assert.deepStrictEqual(
            [
              yield* refusal(assign(laptop, "serial", [all[0]!])),
              yield* refusal(assign(laptop, "serial", [...all, serialsIn(late.id, "SN-5")])),
              yield* refusal(assign(laptop, "serial", [all[0]!, serialsIn(shop.id, "SN-1")])),
              yield* refusal(assign(laptop, "lot", all)),
              yield* refusal(assign(uuidv7(), "serial", all)),
            ],
            [
              "StockIdentityCountDiffers",
              "StockIdentityCountDiffers",
              "TrackedIdentityInvalid",
              "TrackedIdentityInvalid",
              "InventoryReferenceNotFound",
            ],
          )

          // ---- A reservation or a transfer on its way is settled first, and is named.
          const reserved = yield* inventory.reserveStock({
            ...scope,
            warehouseId: main.id,
            itemId: laptop,
            quantity: "1",
          })

          const transfer = yield* inventory.createTransfer({
            ...scope,
            sourceWarehouseId: main.id,
            destinationWarehouseId: shop.id,
            lines: [{ itemId: laptop, quantity: "1" }],
          })

          yield* inventory.confirmTransfer({ ...scope, transferId: transfer.id })

          const open = yield* assign(laptop, "serial", all).pipe(
            Effect.as(undefined),
            Effect.catchTag("StockIdentityWorkOpen", ({ reservationIds, transferIds }) =>
              Effect.succeed({ reservationIds, transferIds }),
            ),
          )

          assert.deepStrictEqual(open, {
            reservationIds: [reserved.id],
            transferIds: [transfer.id],
          })

          yield* inventory.releaseReservation({ ...scope, reservationId: reserved.id })
          yield* inventory.completeTransfer({ ...scope, transferId: transfer.id })

          assert.deepStrictEqual(yield* identities.list({ ...scope, itemId: laptop }), [])
          assert.strictEqual(
            yield* refusal(assign(laptop, "serial", all)),
            "StockIdentityCountDiffers",
          )

          // ---- Without an assignment the mode of a used item stays, also for a direct change.
          assert.strictEqual(
            yield* refusal(stock.setItemTracking({ ...scope, itemId: laptop, tracking: "serial" })),
            "ItemTrackingLocked",
          )
          assert.strictEqual(
            yield* constraintOf(
              async () =>
                await client`update inventory.items set tracking = 'serial' where id = ${laptop}`,
            ),
            "item_tracking_locked",
          )

          // ---- The units as they stand now. A warehouse can take more than one line.
          const settled = yield* books()

          const assigned = yield* assign(laptop, "serial", [
            serialsIn(main.id, "SN-1", "SN-2"),
            serialsIn(shop.id, "SN-3"),
            serialsIn(shop.id, "SN-4"),
          ])

          assert.deepStrictEqual(yield* books(), settled)
          assert.strictEqual(settled["valuations"], before["valuations"])
          assert.deepStrictEqual(
            [assigned.number, assigned.tracking, assigned.countedBy, assigned.postedBy],
            [1, "serial", "Sari", principal.userAccountId],
          )
          assert.deepStrictEqual(
            assigned.lines.map(({ quantity }) => quantity),
            ["2", "1", "1"],
          )
          assert.deepStrictEqual(yield* identities.list({ ...scope, itemId: laptop }), [assigned])
          assert.strictEqual(yield* refusal(assign(laptop, "serial", all)), "ItemTrackingLocked")

          // ---- From here it moves by serial, and a trace says where knowledge begins.
          assert.strictEqual(
            yield* refusal(receive(main.id, laptop, "1")),
            "TrackedIdentityRequired",
          )
          yield* receive(main.id, laptop, "1", { serials: ["SN-9"] })

          const knownFrom = (serial: string) =>
            stock
              .lookupSerial({ ...scope, serial })
              .pipe(Effect.map((found) => found.map((unit) => unit.knownFrom)))

          assert.deepStrictEqual(yield* knownFrom("SN-1"), [
            {
              assignmentId: assigned.id,
              number: 1,
              assignedAt: assigned.assignedAt,
              replaces: null,
            },
          ])
          assert.deepStrictEqual(yield* knownFrom("SN-9"), [null])

          // ---- A receipt that is not finished yet, into a warehouse without a balance, counts.
          const opened = Promise.withResolvers<void>()
          const finish = Promise.withResolvers<void>()

          const receipt = client.begin(async (tx) => {
            await tx`
              insert into inventory.stock_balances (tenant_id, warehouse_id, item_id, on_hand)
              values (${tenantId}, ${late.id}, ${milk}, 5)
            `
            await tx`
              insert into inventory.movements (tenant_id, warehouse_id, item_id, quantity, kind)
              values (${tenantId}, ${late.id}, ${milk}, 5, 'receipt')
            `
            opened.resolve()
            await finish.promise
          })

          yield* Effect.promise(() => opened.promise)

          const lots = (warehouseId: string, code: string, quantity: string, expiry: string) => ({
            warehouseId,
            identity: { lots: [{ code, quantity, expiry }] },
          })

          const ten = [lots(main.id, "L1", "10", "2027-06-30")]
          const waiting = yield* Effect.forkChild(refusal(assign(milk, "lot", ten)))

          // The assignment waits for the item that the receipt holds.
          yield* Effect.promise(async () => {
            for (;;) {
              const [row] = await client<{ waiting: number }[]>`
                select count(*)::int as waiting from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'
              `

              if (row!.waiting > 0) return
            }
          })
          finish.resolve()
          yield* Effect.promise(() => receipt)
          assert.strictEqual(yield* Fiber.join(waiting), "StockIdentityCountDiffers")

          assert.strictEqual(
            yield* refusal(assign(milk, "lot", [...ten, lots(late.id, "L1", "5", "2027-07-31")])),
            "TrackedIdentityInvalid",
          )

          // ---- A closed stock day refuses it.
          const closedUntil = (action: string, until: string, number: number) =>
            Effect.promise(
              () => client`
                insert into inventory.stock_day_changes (tenant_id, legal_entity_id, number, action,
                  day, closed_through, closed_until, time_zone, reason, acted_by)
                select ${tenantId}, ${legalEntityId}, ${number}, ${action}, day,
                  case ${action} when 'closed' then day else day - 1 end,
                  now() + ${until}::interval, 'UTC', 'tes', 'tes'
                from (select current_date as day) today
              `,
            )

          const named = [...ten, lots(late.id, "L1", "5", "2027-06-30")]
          yield* closedUntil("closed", "1 day", 1)
          assert.strictEqual(yield* refusal(assign(milk, "lot", named)), "StockDayClosed")
          yield* closedUntil("reopened", "-1 day", 2)

          assert.strictEqual((yield* assign(milk, "lot", named)).number, 2)

          const page = yield* stock.listLots({ ...scope, itemId: milk, businessDate: today })
          assert.deepStrictEqual(page.lots.map(({ onHand }) => onHand).toSorted(), ["10", "5"])

          // [INV-TRK-8] Units that got their lot on hand have no movement, and the trace says how many.
          const trace = yield* stock.traceLot({ ...scope, itemId: milk, code: "L1" })
          assert.deepStrictEqual([trace?.moves, trace?.namedOnHand], [[], "15"])

          // ---- Stock that is all gone still has a history, so it needs an assignment of nothing.
          yield* receive(main.id, sold, "1")
          yield* stock.issueValued({
            ...scope,
            warehouseId: main.id,
            source: { type: "sales.delivery", id: uuidv7() },
            counterRole: "cost_of_goods_sold",
            postingDate: today,
            lines: [{ itemId: sold, quantity: "1" }],
          })
          assert.deepStrictEqual((yield* assign(sold, "serial", [])).lines, [])

          // ---- Movements from before are marked; the ones since name what moved.
          const marks = (itemId: string) =>
            inventory
              .listStockMovements({ ...scope, itemId })
              .pipe(
                Effect.map((found) =>
                  found.map(({ kind, beforeTracking }) => `${kind}:${String(beforeTracking)}`),
                ),
              )

          assert.deepStrictEqual((yield* marks(laptop)).at(0), "receipt:true")
          assert.deepStrictEqual((yield* marks(laptop)).at(-1), "receipt:false")

          // ---- From lots to serials: each lot on hand is mapped, all of it and nothing else.
          const carton = (
            warehouseId: string,
            quantity: string,
            serials: ReadonlyArray<string>,
          ): Lines[number] => ({
            warehouseId,
            identity: { serials },
            replaces: { lots: [{ code: "L1", quantity }] },
          })

          const numbered = (prefix: string, count: number) =>
            Array.from({ length: count }, (_, index) => `${prefix}${index}`)

          const inMain = carton(main.id, "10", numbered("M", 10))
          const inLate = carton(late.id, "5", numbered("B", 5))
          const beforeRename = yield* books()

          assert.deepStrictEqual(
            [
              yield* refusal(assign(milk, "serial", [inMain])),
              yield* refusal(
                assign(milk, "serial", [
                  { ...inMain, replaces: { lots: [{ code: "L9", quantity: "10" }] } },
                  inLate,
                ]),
              ),
              yield* refusal(
                assign(milk, "serial", [{ ...inMain, replaces: inLate.replaces! }, inLate]),
              ),
              yield* refusal(
                assign(milk, "serial", [
                  { warehouseId: main.id, identity: inMain.identity },
                  inLate,
                ]),
              ),
              yield* refusal(assign(milk, "none", [inMain, inLate])),
            ],
            [
              "StockIdentityCountDiffers",
              "TrackedIdentityInvalid",
              "TrackedIdentityInvalid",
              "TrackedIdentityRequired",
              "TrackedIdentityInvalid",
            ],
          )

          const renamed = yield* assign(milk, "serial", [inMain, inLate])
          assert.deepStrictEqual([renamed.fromTracking, renamed.tracking], ["lot", "serial"])
          assert.deepStrictEqual(yield* books(), beforeRename)
          assert.deepStrictEqual(
            (yield* knownFrom("B3")).map((known) => known?.replaces),
            [inLate.replaces],
          )
          // The old lot stays, with nothing in it.
          assert.deepStrictEqual(
            (yield* stock.listLots({
              ...scope,
              itemId: milk,
              businessDate: today,
            })).lots.map(({ code, onHand }) => [code, onHand]),
            [],
          )
          assert.strictEqual(
            yield* constraintOf(
              async () =>
                await client`update inventory.items set tracking = 'lot' where id = ${milk}`,
            ),
            "item_tracking_locked",
          )

          // ---- Off, by its own capability, and on again under the same serials.
          const off = yield* assign(milk, "none", [])
          assert.deepStrictEqual(
            off.lines
              .map(({ quantity, identity, replaces }) => [
                quantity,
                identity,
                replaces?.serials?.length,
              ])
              .toSorted(),
            [
              ["10", null, 10],
              ["5", null, 5],
            ],
          )
          assert.deepStrictEqual(yield* books(), beforeRename)
          yield* receive(main.id, milk, "1")

          const [unit] = yield* stock.lookupSerial({ ...scope, serial: "M0" })
          assert.deepStrictEqual(
            [unit!.status, unit!.warehouseId, unit!.issuedBy?.id],
            ["renamed", null, off.id],
          )

          yield* assign(milk, "serial", [
            { warehouseId: main.id, identity: { serials: [...numbered("M", 10), "M10"] } },
            { warehouseId: late.id, identity: { serials: numbered("B", 5) } },
          ])
          // Only what moved while there was no tracking is marked; the lots before it were known.
          assert.deepStrictEqual(yield* marks(milk), [
            "receipt:true",
            "receipt:true",
            "receipt:true",
          ])

          assert.strictEqual(
            yield* constraintOf(
              async () => await client`update inventory.identity_assignments set reason = 'lain'`,
            ),
            "identity_assignments_immutable",
          )
        }).pipe(Effect.provide(Layer.merge(chain, assignments)))
      }),
    ),
  { timeout: 300_000 },
)
