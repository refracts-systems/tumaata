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
  StockConditionService,
  StockConditionsLive,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { omitUndefined, uuidv7 } from "../../framework/foundation/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "condition-user", sessionId: "condition-session" }
const receiver = { userAccountId: "receiving-user", sessionId: "receiving-session" }

type Identity = {
  readonly lots?: ReadonlyArray<{ readonly code: string; readonly quantity: string }>
  readonly serials?: ReadonlyArray<string>
}

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

const lot = (code: string, quantity: string) => ({ lots: [{ code, quantity }] })
const named = (identity: Identity | undefined) => omitUndefined({ identity })

/** Two warehouses, and the commands the scenarios below repeat. */
const scenario = Effect.fn("scenario")(function* (tenantId: string, legalEntityId: string) {
  const products = yield* ProductService
  const stock = yield* StockKeepingService
  const inventory = yield* InventoryService
  const conditions = yield* StockConditionService
  const ledger = yield* GeneralLedgerService
  const scope = { principal, tenantId }

  yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })

  const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })
  const shop = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Toko" })

  const item = (code: string, tracking: "none" | "lot" | "serial" = "none") =>
    Effect.gen(function* () {
      const { id: productId } = yield* products.createProduct({
        ...scope,
        code,
        name: code,
        type: "stockable",
      })

      const { id: itemId } = yield* stock.registerProductItem({ ...scope, productId })

      if (tracking !== "none") yield* stock.setItemTracking({ ...scope, itemId, tracking })

      return itemId
    })

  const receive = (warehouseId: string, itemId: string, quantity: string, identity?: Identity) =>
    stock.receiveValued({
      ...scope,
      warehouseId,
      source: { type: "procurement.receipt", id: uuidv7() },
      postingDate: "2026-12-24",
      counterRole: "goods_received_not_invoiced",
      lines: [{ itemId, quantity, unitCost: "10.00", ...named(identity) }],
    })

  const deliver = (
    warehouseId: string,
    itemId: string,
    quantity: string,
    identity?: Identity,
    id = uuidv7(),
  ) =>
    stock.issueValued({
      ...scope,
      warehouseId,
      source: { type: "sales.delivery", id },
      counterRole: "cost_of_goods_sold",
      postingDate: "2026-12-24",
      lines: [{ itemId, quantity, ...named(identity) }],
    })

  const reserve = (warehouseId: string, itemId: string, quantity: string, identity?: Identity) =>
    inventory.reserveStock({
      ...scope,
      warehouseId,
      itemId,
      quantity,
      businessDate: "2026-12-24",
      ...named(identity),
    })

  const transfer = (itemId: string, quantity: string, identity?: Identity) =>
    inventory
      .createTransfer({
        ...scope,
        sourceWarehouseId: main.id,
        destinationWarehouseId: shop.id,
        lines: [{ itemId, quantity, ...named(identity) }],
      })
      .pipe(
        Effect.flatMap(({ id: transferId }) => inventory.confirmTransfer({ ...scope, transferId })),
      )

  const change = (
    itemId: string,
    quantity: string,
    [from, to]: readonly [Condition, Condition],
    more: {
      readonly identity?: Identity
      readonly changeId?: string
      readonly reason?: string
    } = {},
  ) =>
    conditions.change({
      ...scope,
      changeId: uuidv7(),
      warehouseId: main.id,
      itemId,
      quantity,
      from,
      to,
      reason: "Kemasan penyok",
      ...more,
    })

  const count = (
    itemId: string,
    countedQuantity: string,
    condition?: "inspection" | "blocked",
    identity?: Identity,
  ) =>
    stock.countStock({
      ...scope,
      countId: uuidv7(),
      warehouseId: main.id,
      postingDate: "2026-12-24",
      lines: [
        {
          itemId,
          countedQuantity,
          ...omitUndefined({ condition, identity }),
        },
      ],
    })

  /** On hand, reserved, in inspection, and blocked in the main warehouse. */
  const balance = (itemId: string) =>
    inventory.listStockBalances({ ...scope, warehouseId: main.id }).pipe(
      Effect.map((balances) => {
        const found = balances.find((row) => row.itemId === itemId)!

        return [found.onHand, found.reserved, found.inspection, found.blocked].map(Number)
      }),
    )

  return {
    scope,
    main,
    shop,
    stock,
    inventory,
    conditions,
    item,
    receive,
    deliver,
    reserve,
    transfer,
    change,
    count,
    balance,
  }
})

type Condition = "available" | "inspection" | "blocked"

const withErp = <A, E, R>(
  body: (
    context: Effect.Success<ReturnType<typeof scenario>> & {
      readonly client: Parameters<typeof runMigrations>[0]
      readonly tenantId: string
    },
  ) => Effect.Effect<A, E, R>,
) =>
  withTemporaryDatabase(databaseUrl!, (client) =>
    Effect.gen(function* () {
      yield* runMigrations(client)
      const { tenantId, legalEntityId } = yield* seedErpFixture(client)

      const grants = [
        ...[
          ...Object.values(InventoryCapabilities),
          ...Object.values(ProductCapabilities),
          AccountingCapabilities.chartApply,
          AccountingCapabilities.postingRuleConfigure,
          AccountingCapabilities.documentJournalPost,
          AccountingCapabilities.ledgerRead,
        ].map((capability) => ({ userAccountId: principal.userAccountId, tenantId, capability })),
        {
          userAccountId: receiver.userAccountId,
          tenantId,
          capability: InventoryCapabilities.conditionHold,
        },
      ]

      const chain = erpChainLayers(client, grants)

      const services = Layer.mergeAll(StockConditionsLive, IdentityAssignmentsLive).pipe(
        Layer.provideMerge(chain),
      )

      return yield* Effect.gen(function* () {
        const context = yield* scenario(tenantId, legalEntityId)

        return yield* body({ ...context, client, tenantId })
      }).pipe(Effect.provide(services))
    }),
  )

/** The constraint a statement fails on, also one that is checked at commit. */
const constraintOf = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    // SAFETY: driver errors carry the violated constraint name.
    catch: (cause) => cause as { constraint_name?: string },
  }).pipe(
    Effect.match({ onSuccess: () => null, onFailure: (error) => error.constraint_name ?? null }),
  )

// [INV-COND-1] [INV-COND-2] ADR-0197: only available stock is promised or leaves.
it.effect.skipIf(databaseUrl === undefined)(
  "keeps unusable stock on hand, valued, and out of every promise",
  () =>
    withErp(({ client, scope, main, conditions, inventory, item, ...erp }) =>
      Effect.gen(function* () {
        const { receive, deliver, reserve, transfer, change, count, balance } = erp
        const chair = yield* item("CHAIR")
        yield* receive(main.id, chair, "10")

        /** Everything a change of condition must leave as it is. */
        const books = () =>
          Effect.promise(
            () => client`
              select
                (select count(*)::int from inventory.movements) as movements,
                (select count(*)::int from inventory.valuation_entries) as entries,
                (select count(*)::int from accounting.journal_entries) as journals,
                (select string_agg(quantity || ':' || value, ',' order by item_id)
                  from inventory.item_valuations) as valuations
            `,
          ).pipe(Effect.map(([row]) => ({ ...row })))

        const before = yield* books()
        const changeId = uuidv7()
        const source = { type: "quality.inspection", id: uuidv7() }
        const inspect = () => change(chair, "4", ["available", "inspection"], { changeId })
        const first = yield* inspect()

        // ---- A repeated request is the same fact; the same id with other content is refused.
        assert.deepStrictEqual(yield* inspect(), first)
        assert.strictEqual(
          yield* refusal(change(chair, "3", ["available", "inspection"], { changeId })),
          "StockConditionChangeConflict",
        )

        const second = yield* conditions.change({
          ...scope,
          changeId: uuidv7(),
          warehouseId: main.id,
          itemId: chair,
          quantity: "3",
          from: "inspection",
          to: "blocked",
          reason: "Kaki patah",
          source,
        })

        assert.deepStrictEqual(second.change.source, source)
        assert.deepStrictEqual(yield* balance(chair), [10, 0, 1, 3])
        assert.deepStrictEqual(yield* books(), before)
        assert.deepStrictEqual(yield* conditions.list({ ...scope, itemId: chair }), [
          second.change,
          first.change,
        ])

        // ---- Six are available: a seventh cannot be promised, delivered, moved, or changed.
        assert.deepStrictEqual(
          [
            yield* refusal(reserve(main.id, chair, "7")),
            yield* refusal(deliver(main.id, chair, "7")),
            yield* refusal(transfer(chair, "7")),
            yield* refusal(change(chair, "7", ["available", "blocked"])),
            yield* refusal(change(chair, "2", ["inspection", "available"])),
            yield* refusal(
              inventory.adjustStock({
                ...scope,
                warehouseId: main.id,
                itemId: chair,
                adjustment: "-7",
                unitOfMeasure: "EA",
                reason: "tes",
                commandId: uuidv7(),
                correlationId: uuidv7(),
                idempotencyKey: uuidv7(),
              }),
            ),
          ],
          Array.from({ length: 6 }, () => "StockUnavailable"),
        )
        assert.deepStrictEqual(yield* books(), before)

        // ---- To hold and to release are two grants.
        const as = (from: Condition, to: Condition) =>
          refusal(
            conditions.change({
              principal: receiver,
              tenantId: scope.tenantId,
              changeId: uuidv7(),
              warehouseId: main.id,
              itemId: chair,
              quantity: "1",
              from,
              to,
              reason: "tes",
            }),
          )

        assert.deepStrictEqual(
          [yield* as("blocked", "available"), yield* as("available", "blocked")],
          ["AuthorizationDenied", null],
        )
        yield* change(chair, "1", ["blocked", "available"])

        // ---- A promise stays when its goods are held, and is reported until it can be kept.
        const promised = yield* reserve(main.id, chair, "5")
        const held = yield* change(chair, "2", ["available", "inspection"])
        const fulfil = inventory.fulfillReservation({ ...scope, reservationId: promised.id })

        assert.deepStrictEqual(held.reservationIds, [promised.id])
        assert.deepStrictEqual(yield* balance(chair), [10, 5, 3, 3])
        assert.strictEqual(yield* refusal(fulfil), "StockUnavailable")

        const released = yield* change(chair, "2", ["inspection", "available"])
        assert.deepStrictEqual(released.reservationIds, [])
        yield* fulfil
        assert.deepStrictEqual(yield* balance(chair), [5, 0, 1, 3])

        // ---- Goods that were thrown away are a count of what is still blocked, with its journal.
        const written = yield* count(chair, "1", "blocked")
        assert.deepStrictEqual(
          written.lines.map(({ quantity, value }) => [quantity, value]),
          [["-2", "-20.00"]],
        )
        assert.isNotNull(written.journalEntryId)
        assert.deepStrictEqual(yield* balance(chair), [3, 0, 1, 1])

        // ---- A count of everything takes what is short from the available stock.
        yield* count(chair, "2")
        assert.deepStrictEqual(yield* balance(chair), [2, 0, 1, 1])
        assert.strictEqual(yield* refusal(count(chair, "1")), "StockUnavailable")

        // ---- Neither can a direct write use the stock, change its condition, or edit the fact.
        const set = (assignment: string) =>
          constraintOf(
            async () =>
              await client.unsafe(
                `update inventory.stock_balances set ${assignment} where item_id = '${chair}'`,
              ),
          )

        assert.deepStrictEqual(
          [
            yield* set("reserved = 1"),
            yield* set("blocked = 0"),
            yield* set("inspection = 0, blocked = 2"),
            yield* set("blocked = 9"),
            yield* constraintOf(async () => {
              await client.begin(async (tx) => {
                await tx`update inventory.stock_balances set on_hand = 1 where item_id = ${chair}`
                await tx`
                  insert into inventory.movements (tenant_id, warehouse_id, item_id, quantity, kind)
                  values (${scope.tenantId}, ${main.id}, ${chair}, -1, 'issue')
                `
              })
            }),
            yield* constraintOf(
              async () => await client`update inventory.stock_condition_changes set reason = 'x'`,
            ),
            yield* constraintOf(
              async () => await client`truncate inventory.stock_condition_changes`,
            ),
          ],
          [
            "stock_reservation_condition",
            "stock_condition_consistency",
            "stock_condition_consistency",
            "stock_balances_condition_check",
            "stock_balances_condition_check",
            "stock_condition_changes_immutable",
            "stock_condition_changes_immutable",
          ],
        )
      }),
    ),
  { timeout: 300_000 },
)

// [INV-COND-2] [INV-COND-3] ADR-0197: lots and serials have a condition; a recall holds a lot everywhere.
it.effect.skipIf(databaseUrl === undefined)(
  "holds a lot in every warehouse and says who was promised it and where it went",
  () =>
    withErp(({ client, scope, main, shop, stock, conditions, inventory, item, ...erp }) =>
      Effect.gen(function* () {
        const { receive, deliver, reserve, transfer, change, count, balance } = erp
        const identities = yield* IdentityAssignmentService
        const milk = yield* item("MILK", "lot")
        const laptop = yield* item("LAPTOP", "serial")

        yield* receive(main.id, milk, "10", lot("L1", "10"))
        yield* receive(main.id, milk, "5", lot("L2", "5"))
        yield* receive(shop.id, milk, "4", lot("L1", "4"))
        yield* transfer(milk, "1", lot("L1", "1"))

        const deliveryId = uuidv7()
        yield* deliver(main.id, milk, "2", lot("L1", "2"), deliveryId)
        yield* count(milk, "11", undefined, {
          lots: [
            { code: "L1", quantity: "6" },
            { code: "L2", quantity: "5" },
          ],
        })

        const promised = yield* reserve(main.id, milk, "2", lot("L1", "2"))
        const other = yield* reserve(main.id, milk, "1", lot("L2", "1"))
        yield* change(milk, "1", ["available", "inspection"], { identity: lot("L1", "1") })

        const hold = (code: string) =>
          conditions.holdLot({
            ...scope,
            itemId: milk,
            lot: code,
            to: "blocked",
            reason: "Recall pemasok",
          })

        // ---- The transfer and the count are ours; only the delivery left the company.
        const held = yield* hold("L1")

        assert.deepStrictEqual(
          held.changes
            .map(({ warehouseId, from, quantity }) => [warehouseId, from, quantity])
            .toSorted((a, b) => a.join().localeCompare(b.join())),
          [
            [main.id, "available", "5"],
            [main.id, "inspection", "1"],
            [shop.id, "available", "5"],
          ].toSorted((a, b) => a.join().localeCompare(b.join())),
        )
        assert.deepStrictEqual(held.reservationIds, [promised.id])
        assert.deepStrictEqual(
          held.issued.map(({ warehouseId, quantity, source }) => ({
            warehouseId,
            quantity,
            source,
          })),
          [
            {
              warehouseId: main.id,
              quantity: "2",
              source: { type: "sales.delivery", id: deliveryId },
            },
          ],
        )
        assert.isFalse(held.moreIssued)

        const again = yield* hold("L1")
        assert.deepStrictEqual([again.changes, again.reservationIds], [[], [promised.id]])
        assert.strictEqual(yield* refusal(hold("L9")), "TrackedIdentityUnavailable")
        assert.deepStrictEqual(yield* balance(milk), [11, 3, 0, 6])

        // ---- The held lot goes nowhere, also when it was promised before; the other lot does.
        const fulfil = ({ id: reservationId }: { readonly id: string }) =>
          refusal(
            inventory.fulfillReservation({ ...scope, reservationId, businessDate: "2026-12-24" }),
          )

        assert.deepStrictEqual(
          [
            yield* refusal(reserve(main.id, milk, "1", lot("L1", "1"))),
            yield* refusal(deliver(main.id, milk, "1", lot("L1", "1"))),
            yield* refusal(transfer(milk, "1", lot("L1", "1"))),
            yield* fulfil(promised),
            yield* fulfil(other),
          ],
          [...Array.from({ length: 4 }, () => "TrackedIdentityUnavailable"), null],
        )

        const page = yield* stock.listLots({ ...scope, itemId: milk, businessDate: "2026-12-24" })

        assert.deepStrictEqual(
          page.lots
            .map(({ code, warehouseId, onHand, blocked }) =>
              [code, warehouseId === main.id ? "main" : "shop", onHand, blocked].join(" "),
            )
            .toSorted(),
          ["L1 main 6 6", "L1 shop 5 5", "L2 main 4 0"],
        )

        // ---- Writing off part of the held lot leaves what is still promised.
        assert.strictEqual(
          yield* refusal(count(milk, "1", "blocked", lot("L1", "1"))),
          "TrackedIdentityUnavailable",
        )
        yield* inventory.releaseReservation({ ...scope, reservationId: promised.id })
        yield* count(milk, "1", "blocked", lot("L1", "1"))
        assert.deepStrictEqual(yield* balance(milk), [5, 0, 0, 1])

        // ---- A serial is one unit in one condition.
        yield* receive(main.id, laptop, "3", { serials: ["S1", "S2", "S3"] })

        const wanted = yield* reserve(main.id, laptop, "1", { serials: ["S1"] })

        const block = (...serials: ReadonlyArray<string>) =>
          change(laptop, String(serials.length), ["available", "blocked"], {
            identity: { serials },
          })

        assert.deepStrictEqual((yield* block("S1", "S2")).reservationIds, [wanted.id])
        assert.deepStrictEqual(
          [
            yield* refusal(block("S2")),
            yield* refusal(change(laptop, "1", ["available", "blocked"])),
            yield* refusal(deliver(main.id, laptop, "1", { serials: ["S2"] })),
            yield* refusal(reserve(main.id, laptop, "1", { serials: ["S2"] })),
            yield* fulfil(wanted),
          ],
          [
            "TrackedIdentityUnavailable",
            "TrackedIdentityRequired",
            "StockUnavailable",
            "TrackedIdentityUnavailable",
            "TrackedIdentityUnavailable",
          ],
        )
        yield* inventory.releaseReservation({ ...scope, reservationId: wanted.id })

        const conditionOf = (serial: string) =>
          stock
            .lookupSerial({ ...scope, serial })
            .pipe(Effect.map(([unit]) => [unit!.status, unit!.condition]))

        assert.deepStrictEqual(yield* conditionOf("S2"), ["in_stock", "blocked"])
        yield* count(laptop, "1", "blocked", { serials: ["S1"] })
        assert.deepStrictEqual(yield* conditionOf("S2"), ["missing", "available"])
        assert.deepStrictEqual(yield* balance(laptop), [2, 0, 0, 1])

        // ---- A direct write cannot free one unit, or promise it.
        const write = (statement: string) =>
          constraintOf(async () => await client.unsafe(statement))

        assert.deepStrictEqual(
          [
            yield* write(
              "update inventory.serial_units set condition = 'available' where serial = 'S1'",
            ),
            yield* write(
              `update inventory.serial_units set reservation_id = '${wanted.id}' where serial = 'S1'`,
            ),
            yield* write("update inventory.lot_balances set blocked = 0"),
          ],
          ["stock_condition_identity", "stock_reservation_condition", "stock_condition_identity"],
        )

        // ---- A hold that waits for a transfer finds the lot where the transfer put it.
        const cheese = yield* item("CHEESE", "lot")
        yield* receive(main.id, cheese, "3", lot("C1", "3"))

        const moved = yield* inventory.createTransfer({
          ...scope,
          sourceWarehouseId: main.id,
          destinationWarehouseId: shop.id,
          lines: [{ itemId: cheese, quantity: "2", identity: lot("C1", "2") }],
        })

        const locked = Promise.withResolvers<void>()
        const finish = Promise.withResolvers<void>()

        const holding = client.begin(async (tx) => {
          await tx`select 1 from inventory.stock_balances where item_id = ${cheese} for update`
          locked.resolve()
          await finish.promise
        })

        /** Until this many statements wait for a lock. */
        const waiting = (count: number) =>
          Effect.promise(async () => {
            for (;;) {
              const [row] = await client<{ waiting: number }[]>`
                select count(*)::int as waiting from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'
              `

              if (row!.waiting >= count) return
            }
          })

        yield* Effect.promise(() => locked.promise)

        const confirming = yield* Effect.forkChild(
          inventory.confirmTransfer({ ...scope, transferId: moved.id }),
        )

        yield* waiting(1)

        const recall = yield* Effect.forkChild(
          conditions.holdLot({
            ...scope,
            itemId: cheese,
            lot: "C1",
            to: "blocked",
            reason: "Recall",
          }),
        )

        yield* waiting(2)
        finish.resolve()
        yield* Effect.promise(() => holding)
        yield* Fiber.join(confirming)

        assert.deepStrictEqual(
          (yield* Fiber.join(recall)).changes
            .map(({ warehouseId, quantity }) => [warehouseId === main.id, quantity].join())
            .toSorted(),
          ["false,2", "true,1"],
        )

        // ---- Stock that is held gets its identity after it is settled.
        const bread = yield* item("BREAD")
        yield* receive(main.id, bread, "2")
        yield* change(bread, "1", ["available", "blocked"])

        const open = yield* identities
          .assign({
            ...scope,
            itemId: bread,
            tracking: "lot",
            reason: "Mulai lacak",
            countedBy: "Sari",
            lines: [{ warehouseId: main.id, identity: lot("B1", "2") }],
          })
          .pipe(
            Effect.as(undefined),
            Effect.catchTag("StockIdentityWorkOpen", ({ unusableWarehouseIds }) =>
              Effect.succeed(unusableWarehouseIds),
            ),
          )

        assert.deepStrictEqual(open, [main.id])
      }),
    ),
  { timeout: 300_000 },
)

// [INV-COND-1] ADR-0197: the conditions add up to on hand also when commands compete.
it.effect.skipIf(databaseUrl === undefined)(
  "never uses a unit twice when holds, promises, and deliveries compete",
  () =>
    withErp(({ client, main, item, receive, deliver, reserve, change, balance }) =>
      Effect.gen(function* () {
        const chair = yield* item("CHAIR")
        yield* receive(main.id, chair, "12")

        const outcomes = yield* Effect.all(
          Array.from({ length: 10 }, () => [
            refusal(change(chair, "1", ["available", "blocked"])),
            refusal(deliver(main.id, chair, "1")),
            refusal(reserve(main.id, chair, "1")),
          ]).flat(),
          { concurrency: "unbounded" },
        )

        const done = (offset: number) =>
          outcomes.filter((outcome, at) => at % 3 === offset && outcome === null).length

        const [onHand, reserved, inspection, blocked] = yield* balance(chair)

        assert.deepStrictEqual(
          [...new Set(outcomes.filter((outcome) => outcome !== null))],
          ["StockUnavailable"],
        )
        assert.deepStrictEqual(
          [onHand, reserved, inspection, blocked],
          [12 - done(1), done(2), 0, done(0)],
        )
        // Goods that are promised may still be held, so holds and promises have no bound together.
        assert.isAtMost(done(0) + done(1), 12)
        assert.isAtMost(done(1) + done(2), 12)

        const [sums] = yield* Effect.promise(
          () => client`
            select
              (select sum(quantity)::int from inventory.movements
                where item_id = ${chair} and kind in ('receipt', 'issue')) as moved,
              (select sum(quantity)::int from inventory.stock_condition_changes
                where item_id = ${chair}) as changed
          `,
        )

        assert.deepStrictEqual({ ...sums }, { moved: onHand, changed: blocked })
      }),
    ),
  { timeout: 300_000 },
)
