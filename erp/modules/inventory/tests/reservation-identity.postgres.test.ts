import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { omitUndefined, uuidv7 } from "../../../../framework/foundation/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { AccountingCapabilities, GeneralLedgerService } from "../../accounting/mod.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  LotExpired,
  StockKeepingService,
  type StockIdentity,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "reserve-trk-user", sessionId: "reserve-trk-session" }

type Client = Parameters<Parameters<typeof withTemporaryDatabase>[1]>[0]

type Identity = (typeof StockIdentity)["Type"]

/**
 * Two warehouses, a lot item (L1: 6 expiring 2027-01-10, L2: 4 expiring 2027-03-01) and a serial
 * item (SN-1 to SN-3) opened in the first, then the story under the ERP services.
 */
const withTrackedStock = <A, E>(
  story: (setup: {
    readonly client: Client
    readonly tenantId: string
    readonly from: string
    readonly to: string
    readonly milk: string
    readonly laptop: string
  }) => Effect.Effect<A, E, InventoryService | StockKeepingService>,
) =>
  withTemporaryDatabase(databaseUrl!, (client) =>
    Effect.gen(function* () {
      yield* runMigrations(client)

      const { tenantId, legalEntityId } = yield* seedErpFixture(client, {
        periodEndsOn: "2027-12-31",
      })

      const warehouses = yield* Effect.promise(
        () => client<{ id: string }[]>`
          insert into inventory.warehouses (tenant_id, legal_entity_id, name)
          values (${tenantId}, ${legalEntityId}, 'Main'), (${tenantId}, ${legalEntityId}, 'Branch')
          returning id
        `,
      )

      const [from, to] = [warehouses[0]!.id, warehouses[1]!.id]

      const grants = [
        ...Object.values(InventoryCapabilities),
        ...Object.values(ProductCapabilities),
        AccountingCapabilities.chartApply,
        AccountingCapabilities.postingRuleConfigure,
        AccountingCapabilities.documentJournalPost,
        AccountingCapabilities.ledgerRead,
      ].map((capability) => ({ userAccountId: principal.userAccountId, tenantId, capability }))

      return yield* Effect.gen(function* () {
        const products = yield* ProductService
        const stock = yield* StockKeepingService
        const ledger = yield* GeneralLedgerService
        const scope = { principal, tenantId }

        yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

        const item = (code: string, tracking: "lot" | "serial") =>
          Effect.gen(function* () {
            const product = yield* products.createProduct({
              ...scope,
              code,
              name: code,
              type: "stockable",
            })

            return (yield* stock.registerProductItem({ ...scope, productId: product.id, tracking }))
              .id
          })

        const milk = yield* item("MILK", "lot")
        const laptop = yield* item("LAPTOP", "serial")
        const base = { reservedQuantity: "0", inTransitQuantity: "0" } as const

        yield* stock.loadOpeningStock({
          ...scope,
          warehouseId: from,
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
                  { code: "L1", quantity: "6", expiry: "2027-01-10" },
                  { code: "L2", quantity: "4", expiry: "2027-03-01" },
                ],
              },
            },
            {
              ...base,
              itemId: laptop,
              quantity: "3",
              sourceValue: "3000.00",
              tracking: "none",
              identity: { serials: ["SN-1", "SN-2", "SN-3"] },
            },
          ],
        })

        return yield* story({ client, tenantId, from, to, milk, laptop })
      }).pipe(Effect.provide(erpChainLayers(client, grants)))
    }),
  )

const tagOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(Effect.map((error) => error._tag))

// [INV-TRK-5] ADR-0140: a reservation may hold named lots or serials, which nothing else can take.
it.effect.skipIf(databaseUrl === undefined)(
  "holds named lots and serials against every other command, and fulfils exactly them",
  () =>
    withTrackedStock(({ client, tenantId, from, to, milk, laptop }) =>
      Effect.gen(function* () {
        const inventory = yield* InventoryService
        const stock = yield* StockKeepingService
        const scope = { principal, tenantId }

        const reserve = (
          itemId: string,
          quantity: string,
          identity?: Identity,
          idempotencyKey?: string,
        ) =>
          inventory.reserveStock({
            ...scope,
            warehouseId: from,
            itemId,
            quantity,
            businessDate: "2027-01-05",
            ...omitUndefined({ identity, idempotencyKey }),
          })

        const deliver = (itemId: string, quantity: string, identity: Identity) =>
          stock.issueValued({
            ...scope,
            warehouseId: from,
            postingDate: "2027-01-05",
            deliveredOn: "2027-01-05",
            source: { type: "sales.delivery", id: uuidv7() },
            counterRole: "cost_of_goods_sold",
            lines: [{ itemId, quantity, identity }],
          })

        const lotHeld = (code: string) =>
          Effect.promise(
            () => client<{ on_hand: string; reserved: string }[]>`
              select b.on_hand::text, b.reserved::text from inventory.lot_balances b
              join inventory.lots l on l.tenant_id = b.tenant_id and l.id = b.lot_id
              where b.tenant_id = ${tenantId} and b.warehouse_id = ${from} and l.code = ${code}
            `,
          ).pipe(Effect.map((rows) => [rows[0]!.on_hand, rows[0]!.reserved]))

        // ---- A serial held by one reservation is not available to anything else.
        const held = yield* reserve(laptop, "1", { serials: ["SN-1"] }, "hold-sn1")
        assert.deepStrictEqual(held.identity, { serials: ["SN-1"] })

        assert.strictEqual(
          yield* tagOf(reserve(laptop, "1", { serials: ["SN-1"] })),
          "TrackedIdentityUnavailable",
        )

        assert.strictEqual(
          yield* tagOf(deliver(laptop, "1", { serials: ["SN-1"] })),
          "TrackedIdentityUnavailable",
        )

        const moving = yield* inventory.createTransfer({
          ...scope,
          sourceWarehouseId: from,
          destinationWarehouseId: to,
          lines: [{ itemId: laptop, quantity: "1", identity: { serials: ["SN-1"] } }],
        })

        assert.strictEqual(
          yield* tagOf(inventory.confirmTransfer({ ...scope, transferId: moving.id })),
          "TrackedIdentityUnavailable",
        )

        const adjust = (itemId: string, adjustment: string, identity: Identity) =>
          inventory.adjustStock({
            ...scope,
            warehouseId: from,
            itemId,
            adjustment,
            identity,
            unitOfMeasure: "EA",
            reason: "damaged",
            commandId: uuidv7(),
            correlationId: uuidv7(),
            idempotencyKey: uuidv7(),
          })

        assert.strictEqual(
          yield* tagOf(adjust(laptop, "-1", { serials: ["SN-1"] })),
          "TrackedIdentityUnavailable",
        )

        // ---- A retry is the same request; the same key naming another serial conflicts.
        assert.deepStrictEqual(yield* reserve(laptop, "1", { serials: ["SN-1"] }, "hold-sn1"), held)

        assert.strictEqual(
          yield* tagOf(reserve(laptop, "1", { serials: ["SN-2"] }, "hold-sn1")),
          "StockReservationIdempotencyConflict",
        )

        // ---- Releasing frees the serial for others. Serials need no business date.
        const second = yield* inventory.reserveStock({
          ...scope,
          warehouseId: from,
          itemId: laptop,
          quantity: "1",
          identity: { serials: ["SN-2"] },
        })

        yield* inventory.releaseReservation({ ...scope, reservationId: second.id })
        const again = yield* reserve(laptop, "1", { serials: ["SN-2"] })

        // ---- Fulfilment moves exactly what was held, and only that.
        assert.strictEqual(
          yield* tagOf(
            inventory.fulfillReservation({
              ...scope,
              reservationId: held.id,
              identity: { serials: ["SN-3"] },
            }),
          ),
          "TrackedIdentityInvalid",
        )

        const fulfilled = yield* inventory.fulfillReservation({ ...scope, reservationId: held.id })
        assert.strictEqual(fulfilled.status, "fulfilled")

        const [issued] = yield* stock.lookupSerial({ ...scope, serial: "SN-1" })
        assert.strictEqual(issued!.status, "issued")
        assert.deepStrictEqual(issued!.issuedBy, { type: "inventory.reservation", id: held.id })

        // ---- A quantity hold of a tracked item takes its identity at fulfilment.
        yield* inventory.releaseReservation({ ...scope, reservationId: again.id })
        const quantityOnly = yield* reserve(laptop, "1")
        assert.isNull(quantityOnly.identity)

        assert.strictEqual(
          yield* tagOf(inventory.fulfillReservation({ ...scope, reservationId: quantityOnly.id })),
          "TrackedIdentityRequired",
        )

        yield* inventory.fulfillReservation({
          ...scope,
          reservationId: quantityOnly.id,
          identity: { serials: ["SN-3"] },
        })

        assert.strictEqual(
          (yield* stock.lookupSerial({ ...scope, serial: "SN-3" }))[0]!.status,
          "issued",
        )

        // ---- A lot holds part of its stock; the rest of the lot can still move.
        const lot = yield* reserve(milk, "4", { lots: [{ code: "L1", quantity: "4" }] })
        assert.deepStrictEqual(yield* lotHeld("L1"), ["6", "4"])

        assert.strictEqual(
          yield* tagOf(deliver(milk, "3", { lots: [{ code: "L1", quantity: "3" }] })),
          "TrackedIdentityUnavailable",
        )

        yield* deliver(milk, "2", { lots: [{ code: "L1", quantity: "2" }] })
        assert.deepStrictEqual(yield* lotHeld("L1"), ["4", "4"])

        // A count that finds the held lot gone cannot write it off while it is held.
        assert.strictEqual(
          yield* tagOf(
            stock.countStock({
              ...scope,
              warehouseId: from,
              postingDate: "2027-01-05",
              countId: uuidv7(),
              lines: [
                {
                  itemId: milk,
                  countedQuantity: "4",
                  identity: { lots: [{ code: "L2", quantity: "4" }] },
                },
              ],
            }),
          ),
          "TrackedIdentityUnavailable",
        )

        // Naming lots needs the business date to check their expiry.
        assert.strictEqual(
          yield* tagOf(
            inventory.reserveStock({
              ...scope,
              warehouseId: from,
              itemId: milk,
              quantity: "1",
              identity: { lots: [{ code: "L2", quantity: "1" }] },
            }),
          ),
          "SchemaError",
        )

        yield* inventory.fulfillReservation({
          ...scope,
          reservationId: lot.id,
          businessDate: "2027-01-06",
        })

        assert.deepStrictEqual(yield* lotHeld("L1"), ["0", "0"])
      }),
    ),
  { timeout: 300_000 },
)

// [INV-TRK-6] ADR-0140: a lot expired before the business date is not delivered or reserved.
it.effect.skipIf(databaseUrl === undefined)(
  "refuses an expired lot at delivery, reservation, and fulfilment, but lets it be removed",
  () =>
    withTrackedStock(({ client, tenantId, from, milk }) =>
      Effect.gen(function* () {
        const inventory = yield* InventoryService
        const stock = yield* StockKeepingService
        const scope = { principal, tenantId }
        const l2 = (quantity: string) => ({ lots: [{ code: "L2", quantity }] })

        const deliver = (on: string, quantity: string) =>
          stock.issueValued({
            ...scope,
            warehouseId: from,
            postingDate: on,
            deliveredOn: on,
            source: { type: "sales.delivery", id: uuidv7() },
            counterRole: "cost_of_goods_sold",
            lines: [{ itemId: milk, quantity, identity: l2(quantity) }],
          })

        const written = () =>
          Effect.promise(
            () => client<{ lot: string; movements: number; journals: number }[]>`
              select
                (select b.on_hand::text from inventory.lot_balances b
                   join inventory.lots l on l.tenant_id = b.tenant_id and l.id = b.lot_id
                   where b.tenant_id = ${tenantId} and l.code = 'L2') as lot,
                (select count(*)::int from inventory.lot_movements where tenant_id = ${tenantId})
                  as movements,
                (select count(*)::int from accounting.journal_entries where tenant_id = ${tenantId})
                  as journals
            `,
          ).pipe(Effect.map((rows) => rows[0]!))

        // ---- A reservation made while the lot is in date may not be fulfilled after it expires.
        const early = yield* inventory.reserveStock({
          ...scope,
          warehouseId: from,
          itemId: milk,
          quantity: "1",
          identity: l2("1"),
          businessDate: "2027-02-01",
        })

        const late = yield* Effect.flip(
          inventory.fulfillReservation({
            ...scope,
            reservationId: early.id,
            businessDate: "2027-03-02",
          }),
        )

        assert.strictEqual(late._tag, "LotExpired")
        yield* inventory.releaseReservation({ ...scope, reservationId: early.id })

        // ---- After the expiry date, delivering or reserving the lot fails and writes nothing.
        const before = yield* written()
        const refused = yield* Effect.flip(deliver("2027-03-02", "1"))
        assert.instanceOf(refused, LotExpired)

        assert.deepStrictEqual(
          [refused.lot, refused.expiryDate, refused.businessDate],
          ["L2", "2027-03-01", "2027-03-02"],
        )

        assert.deepStrictEqual(yield* written(), before)

        assert.strictEqual(
          yield* tagOf(
            inventory.reserveStock({
              ...scope,
              warehouseId: from,
              itemId: milk,
              quantity: "1",
              identity: l2("1"),
              businessDate: "2027-03-02",
            }),
          ),
          "LotExpired",
        )

        // ---- On its expiry date the lot is still in date.
        yield* deliver("2027-03-01", "1")

        // ---- An issue that is not a delivery, and an adjustment, can still remove expired stock.
        yield* stock.issueValued({
          ...scope,
          warehouseId: from,
          postingDate: "2027-03-05",
          source: { type: "procurement.return", id: uuidv7() },
          counterRole: "goods_received_not_invoiced",
          lines: [{ itemId: milk, quantity: "1", unitCost: "10.00", identity: l2("1") }],
        })

        yield* inventory.adjustStock({
          ...scope,
          warehouseId: from,
          itemId: milk,
          adjustment: "-2",
          identity: l2("2"),
          unitOfMeasure: "EA",
          reason: "expired",
          commandId: "expire-l2",
          correlationId: "expire-l2",
          idempotencyKey: "expire-l2",
        })

        assert.strictEqual((yield* written()).lot, "0")
      }),
    ),
  { timeout: 300_000 },
)

// [INV-TRK-5] [INV-TRK-6] The list counts named holds only and reads expiry as delivery does.
it.effect.skipIf(databaseUrl === undefined)(
  "lists lots in stock by expiry with what is reserved",
  () =>
    withTrackedStock(({ client, tenantId, from, to, milk, laptop }) =>
      Effect.gen(function* () {
        const inventory = yield* InventoryService
        const stock = yield* StockKeepingService
        const scope = { principal, tenantId }

        const codes = (expiry: "expired" | "expiring", businessDate: string) =>
          stock
            .listLots({ ...scope, expiry, businessDate })
            .pipe(Effect.map(({ lots }) => lots.map(({ code }) => code)))

        yield* inventory.reserveStock({
          ...scope,
          warehouseId: from,
          itemId: milk,
          quantity: "2",
          identity: { lots: [{ code: "L1", quantity: "2" }] },
          businessDate: "2027-01-01",
        })
        yield* inventory.reserveStock({ ...scope, warehouseId: from, itemId: milk, quantity: "1" })

        // A lot without an expiry.
        yield* stock.receiveValued({
          ...scope,
          warehouseId: to,
          postingDate: "2027-01-02",
          source: { type: "test.receipt", id: uuidv7() },
          counterRole: "goods_received_not_invoiced",
          lines: [
            {
              itemId: milk,
              quantity: "3",
              unitCost: "10.00",
              identity: { lots: [{ code: "L0", quantity: "3" }] },
            },
          ],
        })

        const all = yield* stock.listLots(scope)
        assert.isFalse(all.more)
        assert.deepStrictEqual(
          all.lots.map((lot) => [
            lot.code,
            lot.warehouseName,
            lot.onHand,
            lot.reserved,
            lot.expiryDate,
          ]),
          [
            ["L1", "Main", "6", "2", "2027-01-10"],
            ["L2", "Main", "4", "0", "2027-03-01"],
            ["L0", "Branch", "3", "0", null],
          ],
        )
        assert.isTrue((yield* stock.listLots({ ...scope, limit: 2 })).more)

        // ---- [INV-TRK-9] What to take: L1 has four free units, and expires first.
        const propose = (on: string, quantity: string, daysLeft = 0) =>
          stock
            .proposeLots({
              ...scope,
              warehouseId: from,
              on,
              daysLeft,
              lines: [
                { itemId: milk, quantity },
                { itemId: laptop, quantity: "1" },
              ],
            })
            .pipe(
              Effect.map(({ lines: [first, second] }) => {
                assert.deepStrictEqual([second!.tracking, second!.short], ["serial", null])

                return [
                  first!.lots.map((lot) => [lot.code, lot.quantity]),
                  first!.short,
                  first!.passedOver.map((lot) => [lot.code, lot.free]),
                ]
              }),
            )

        assert.deepStrictEqual(yield* propose("2027-01-10", "3"), [[["L1", "3"]], "0", []])
        assert.deepStrictEqual(yield* propose("2027-01-10", "9"), [
          [
            ["L1", "4"],
            ["L2", "4"],
          ],
          "1",
          [],
        ])
        assert.deepStrictEqual(yield* propose("2027-01-11", "3"), [
          [["L2", "3"]],
          "0",
          [["L1", "4"]],
        ])
        // A customer who wants thirty more days gets L2, and with ninety there is nothing.
        assert.deepStrictEqual(yield* propose("2027-01-05", "1", 30), [
          [["L2", "1"]],
          "0",
          [["L1", "4"]],
        ])
        assert.deepStrictEqual(yield* propose("2027-01-05", "1", 90), [
          [],
          "1",
          [
            ["L1", "4"],
            ["L2", "4"],
          ],
        ])
        assert.strictEqual(
          yield* tagOf(
            stock.proposeLots({
              ...scope,
              warehouseId: from,
              on: "2027-01-05",
              lines: [{ itemId: uuidv7(), quantity: "1" }],
            }),
          ),
          "InventoryReferenceNotFound",
        )
        assert.lengthOf((yield* stock.listLots({ ...scope, warehouseId: to })).lots, 1)
        assert.lengthOf((yield* stock.listLots({ ...scope, itemId: uuidv7() })).lots, 0)

        // The expiry day is in date; 60 days ahead is soon and 61 is not.
        assert.deepStrictEqual(yield* codes("expired", "2027-01-10"), [])
        assert.deepStrictEqual(yield* codes("expired", "2027-01-11"), ["L1"])
        assert.deepStrictEqual(yield* codes("expiring", "2027-01-10"), ["L1", "L2"])
        assert.deepStrictEqual(yield* codes("expiring", "2026-12-31"), ["L1", "L2"])
        assert.deepStrictEqual(yield* codes("expiring", "2026-12-30"), ["L1"])
        assert.strictEqual(
          yield* tagOf(stock.listLots({ ...scope, expiry: "expired" })),
          "SchemaError",
        )

        // Without the right to read stock there, the list is refused.
        const { tenantId: other } = yield* seedErpFixture(client, { periodEndsOn: "2027-12-31" })
        assert.strictEqual(
          yield* tagOf(stock.listLots({ principal, tenantId: other })),
          "AuthorizationDenied",
        )
      }),
    ),
  { timeout: 300_000 },
)
