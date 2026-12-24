import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  IdentityAssignmentService,
  IdentityAssignmentsLive,
  InspectionClaims,
  InventoryCapabilities,
  InventoryService,
  StockConditionService,
  StockArrivalCheck,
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
const inspector = { userAccountId: "inspecting-user", sessionId: "inspecting-session" }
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
      readonly reasonCode?: string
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
  quality: Layer.Layer<never> = Layer.empty,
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
        {
          userAccountId: inspector.userAccountId,
          tenantId,
          capability: InventoryCapabilities.conditionInspect,
        },
      ]

      const chain = erpChainLayers(client, grants).pipe(Layer.provide(quality))

      const services = Layer.mergeAll(StockConditionsLive, IdentityAssignmentsLive).pipe(
        Layer.provide(quality),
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
        // The unit in inspection was not usable before, and keeps its condition.
        assert.deepStrictEqual(yield* balance(milk), [11, 3, 1, 5])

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
          ["L1 main 6 5", "L1 shop 5 5", "L2 main 4 0"],
        )

        // ---- Writing off part of the held lot leaves what is still promised.
        assert.strictEqual(
          yield* refusal(count(milk, "0", "blocked")),
          "TrackedIdentityUnavailable",
        )
        yield* inventory.releaseReservation({ ...scope, reservationId: promised.id })
        yield* count(milk, "1", "blocked", lot("L1", "1"))
        assert.deepStrictEqual(yield* balance(milk), [6, 0, 1, 1])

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

// [INV-COND-1] [INV-COND-3] ADR-0197: a held lot stays held, and unusable goods can move and go back.
it.effect.skipIf(databaseUrl === undefined)(
  "holds what arrives of a held lot and moves unusable stock without freeing it",
  () => {
    const inspection = { type: "quality.inspection", id: uuidv7() }
    const inspected = new Set<string>()

    // What a quality module does: these items wait for an inspection when they arrive.
    const arrivals = Layer.succeed(StockArrivalCheck, ({ lines }) =>
      Effect.succeed(
        lines
          .filter(({ itemId }) => inspected.has(itemId))
          .map(({ itemId }) => ({
            itemId,
            to: "inspection" as const,
            reason: "Inspection on receipt",
            source: inspection,
          })),
      ),
    )

    return withErp(
      ({ client, scope, main, shop, stock, conditions, inventory, item, ...erp }) =>
        Effect.gen(function* () {
          const { receive, deliver, change, count, balance } = erp
          const milk = yield* item("MILK", "lot")
          const chair = yield* item("CHAIR")
          const laptop = yield* item("LAPTOP", "serial")
          const recall = { ...scope, itemId: milk, lot: "L1", reason: "Recall pemasok" }

          // ---- The tenant's own reasons; one it does not have, or no longer uses, is refused.
          const reason = { code: "recall", label: "Recall", active: true }
          assert.deepStrictEqual(yield* conditions.setReason({ ...scope, ...reason }), reason)

          const hold = (reasonCode: string) =>
            conditions.holdLot({ ...recall, to: "blocked", reasonCode })

          yield* receive(main.id, milk, "5", lot("L1", "5"))
          assert.strictEqual(yield* refusal(hold("unknown")), "StockConditionReasonUnknown")
          const held = yield* hold("recall")
          assert.deepStrictEqual(
            held.changes.map(({ quantity, reasonCode }) => [quantity, reasonCode]),
            [["5", "recall"]],
          )

          yield* conditions.setReason({ ...scope, ...reason, active: false })
          assert.strictEqual(
            yield* refusal(change(milk, "1", ["blocked", "inspection"], { reasonCode: "recall" })),
            "StockConditionReasonUnknown",
          )
          assert.deepStrictEqual(yield* conditions.listReasons(scope), [
            { ...reason, active: false },
          ])

          // ---- A new receipt, also in another warehouse, is held; the other lot in it is not.
          const both = { lots: [...lot("L1", "2").lots, ...lot("L2", "3").lots] }
          yield* receive(main.id, milk, "5", both)
          yield* receive(shop.id, milk, "4", lot("L1", "4"))
          // A surplus found by a count is held as well.
          yield* count(milk, "11", undefined, {
            lots: [...lot("L1", "8").lots, ...lot("L2", "3").lots],
          })
          assert.deepStrictEqual(yield* balance(milk), [11, 0, 0, 8])

          const lots = () =>
            stock
              .listLots({ ...scope, itemId: milk })
              .pipe(
                Effect.map((page) =>
                  page.lots
                    .map(({ code, warehouseId, onHand, blocked, heldIn }) =>
                      [
                        code,
                        warehouseId === main.id ? "main" : "shop",
                        onHand,
                        blocked,
                        heldIn,
                      ].join(" "),
                    )
                    .toSorted(),
                ),
              )

          assert.deepStrictEqual(yield* lots(), [
            "L1 main 8 8 blocked",
            "L1 shop 4 4 blocked",
            "L2 main 3 0 ",
          ])

          // ---- Its units are not freed one by one, nor by a direct write.
          assert.strictEqual(
            yield* refusal(
              change(milk, "1", ["blocked", "available"], { identity: lot("L1", "1") }),
            ),
            "LotOnHold",
          )
          assert.deepStrictEqual(
            [
              yield* constraintOf(async () => {
                await client.begin(async (tx) => {
                  await tx`
                    update inventory.stock_balances set blocked = 7
                    where item_id = ${milk} and warehouse_id = ${main.id}
                  `
                  await tx`
                    update inventory.lot_balances set blocked = 7
                    where warehouse_id = ${main.id} and blocked = 8
                  `
                  await tx`
                    insert into inventory.stock_condition_changes
                      (tenant_id, warehouse_id, item_id, quantity, from_condition, to_condition,
                        reason, changed_by)
                    values (${scope.tenantId}, ${main.id}, ${milk}, 1, 'blocked', 'available', 'x', 'x')
                  `
                })
              }),
              yield* constraintOf(async () => await client`delete from inventory.lot_holds`),
              yield* constraintOf(
                async () => await client`update inventory.lot_holds set condition = 'inspection'`,
              ),
            ],
            ["lot_holds_none_available", "lot_holds_immutable", "lot_holds_immutable"],
          )

          // ---- Held goods move to another warehouse and stay what they are.
          const move = (itemId: string, quantity: string, identity?: Identity) =>
            Effect.gen(function* () {
              const { id: transferId } = yield* inventory.createTransfer({
                ...scope,
                sourceWarehouseId: main.id,
                destinationWarehouseId: shop.id,
                lines: [{ itemId, quantity, condition: "blocked", ...named(identity) }],
              })

              yield* inventory.confirmTransfer({ ...scope, transferId })

              return yield* inventory.completeTransfer({ ...scope, transferId })
            })

          const moved = yield* move(milk, "2", lot("L1", "2"))
          assert.deepStrictEqual(moved.lines, [
            { itemId: milk, quantity: "2", identity: lot("L1", "2"), condition: "blocked" },
          ])
          assert.strictEqual(yield* refusal(move(milk, "7", lot("L1", "7"))), "StockUnavailable")
          assert.strictEqual(
            yield* refusal(move(milk, "1", lot("L2", "1"))),
            "TrackedIdentityUnavailable",
          )

          yield* receive(main.id, chair, "10")
          yield* change(chair, "4", ["available", "blocked"])
          assert.strictEqual(yield* refusal(move(chair, "5")), "StockUnavailable")
          yield* move(chair, "3")
          assert.deepStrictEqual(yield* balance(chair), [7, 0, 0, 1])

          yield* receive(main.id, laptop, "2", { serials: ["S1", "S2"] })
          yield* change(laptop, "1", ["available", "blocked"], { identity: { serials: ["S1"] } })
          assert.strictEqual(
            yield* refusal(move(laptop, "1", { serials: ["S2"] })),
            "TrackedIdentityUnavailable",
          )
          yield* move(laptop, "1", { serials: ["S1"] })
          const [unit] = yield* stock.lookupSerial({ ...scope, serial: "S1" })
          assert.deepStrictEqual([unit!.warehouseId, unit!.condition], [shop.id, "blocked"])

          // ---- Rejected goods go back to the supplier; a customer never gets them.
          const issue = (counterRole: "goods_received_not_invoiced" | "cost_of_goods_sold") =>
            stock.issueValued({
              ...scope,
              warehouseId: main.id,
              source: { type: "procurement.return", id: uuidv7() },
              counterRole,
              postingDate: "2026-12-24",
              lines: [{ itemId: chair, quantity: "1", unitCost: "10.00", condition: "blocked" }],
            })

          assert.strictEqual(yield* refusal(issue("cost_of_goods_sold")), "SchemaError")
          yield* issue("goods_received_not_invoiced")
          assert.deepStrictEqual(yield* balance(chair), [6, 0, 0, 0])
          assert.strictEqual(
            yield* refusal(issue("goods_received_not_invoiced")),
            "StockUnavailable",
          )

          // ---- The hold ends for every warehouse, and what arrives next is available again.
          const release = (to?: "available") =>
            conditions.releaseLot({ ...recall, reason: "Aman", ...omitUndefined({ to }) })

          const released = yield* release("available")
          assert.deepStrictEqual(released.changes.map(({ quantity }) => quantity).toSorted(), [
            "6",
            "6",
          ])
          assert.strictEqual(yield* refusal(release()), "LotNotOnHold")
          yield* receive(main.id, milk, "1", lot("L1", "1"))
          assert.deepStrictEqual(yield* balance(milk), [10, 0, 0, 0])

          // ---- Without a condition only the hold ends; damaged units stay blocked.
          yield* conditions.holdLot({ ...recall, to: "inspection" })
          yield* conditions.holdLot({ ...recall, to: "blocked" })
          assert.deepStrictEqual(yield* release(), { changes: [] })
          assert.deepStrictEqual(yield* balance(milk), [10, 0, 0, 7])
          yield* change(milk, "1", ["blocked", "available"], { identity: lot("L1", "1") })

          // ---- Goods to inspect are never available, and name the document that decides.
          inspected.add(chair).add(milk)
          yield* receive(main.id, chair, "4")
          assert.deepStrictEqual(yield* balance(chair), [10, 0, 4, 0])
          assert.strictEqual(yield* refusal(deliver(main.id, chair, "7")), "StockUnavailable")
          const [arrived] = yield* conditions.list({ ...scope, itemId: chair, limit: 1 })
          assert.deepStrictEqual(
            [arrived!.source, arrived!.changedBy],
            [inspection, principal.userAccountId],
          )
          yield* receive(main.id, milk, "2", lot("L3", "2"))
          assert.include(yield* lots(), "L3 main 2 0 ")
          assert.deepStrictEqual(yield* balance(milk), [12, 0, 2, 6])
        }),
      arrivals,
    )
  },
  { timeout: 300_000 },
)

// [INV-COND-2] [INV-COND-4] ADR-0197: units under inspection wait for the document that decides.
it.effect.skipIf(databaseUrl === undefined)(
  "keeps units under inspection where they are until their document decides",
  () => {
    const claims = new Map<
      string,
      { readonly warehouseId: string; readonly quantity: string; readonly identity?: Identity }
    >()

    return withErp(
      ({
        scope,
        main,
        shop,
        stock,
        conditions,
        inventory,
        item,
        receive,
        change,
        count,
        balance,
      }) =>
        Effect.gen(function* () {
          const chair = yield* item("CHAIR")
          const milk = yield* item("MILK", "lot")
          const laptop = yield* item("LAPTOP", "serial")
          const source = { type: "quality.inspection", id: uuidv7() }

          const claim = (itemId: string, quantity: string, identity?: Identity) =>
            Effect.sync(() => {
              claims.set(itemId, { warehouseId: main.id, quantity, ...named(identity) })
            })

          const inspect = (itemId: string, quantity: string, identity?: Identity) =>
            change(itemId, quantity, ["available", "inspection"], named(identity))

          const free = (itemId: string, quantity: string, identity?: Identity) =>
            change(itemId, quantity, ["inspection", "available"], named(identity))

          // ---- Three of four units have a document; one was put there by hand.
          yield* receive(main.id, chair, "6")
          yield* inspect(chair, "4")
          yield* claim(chair, "3")

          const leave = (quantity: string) =>
            Effect.all([
              refusal(free(chair, quantity)),
              refusal(change(chair, quantity, ["inspection", "blocked"])),
              refusal(count(chair, String(4 - Number(quantity)), "inspection")),
              refusal(
                stock.issueValued({
                  ...scope,
                  warehouseId: main.id,
                  source: { type: "procurement.return", id: uuidv7() },
                  counterRole: "goods_received_not_invoiced",
                  postingDate: "2026-12-24",
                  lines: [{ itemId: chair, quantity, condition: "inspection" }],
                }),
              ),
              inventory
                .createTransfer({
                  ...scope,
                  sourceWarehouseId: main.id,
                  destinationWarehouseId: shop.id,
                  lines: [{ itemId: chair, quantity, condition: "inspection" }],
                })
                .pipe(
                  Effect.flatMap(({ id: transferId }) =>
                    refusal(inventory.confirmTransfer({ ...scope, transferId })),
                  ),
                ),
            ])

          assert.deepStrictEqual(yield* leave("2"), [
            "StockUnavailable",
            "StockUnavailable",
            "StockUnavailable",
            "StockUnavailable",
            "StockUnavailable",
          ])
          yield* free(chair, "1")

          // ---- The document itself decides, with the grant to inspect alone.
          const decide = (by: typeof principal, to: "available" | "blocked") =>
            conditions.change({
              principal: by,
              tenantId: scope.tenantId,
              changeId: uuidv7(),
              warehouseId: main.id,
              itemId: chair,
              quantity: "1",
              from: "inspection",
              to,
              reason: "Lulus periksa",
              source,
            })

          assert.strictEqual(yield* refusal(decide(receiver, "blocked")), "AuthorizationDenied")
          yield* decide(inspector, "available")
          yield* decide(inspector, "blocked")
          assert.strictEqual(
            yield* refusal(
              conditions.change({
                principal: inspector,
                tenantId: scope.tenantId,
                changeId: uuidv7(),
                warehouseId: main.id,
                itemId: chair,
                quantity: "1",
                from: "blocked",
                to: "available",
                reason: "tanpa dokumen",
                source,
              }),
            ),
            "AuthorizationDenied",
          )
          assert.deepStrictEqual(yield* balance(chair), [6, 0, 1, 1])

          // ---- By lot and by serial, only what the document names waits.
          yield* receive(main.id, milk, "9", {
            lots: [...lot("L1", "4").lots, ...lot("L2", "5").lots],
          })
          yield* inspect(milk, "3", lot("L1", "3"))
          yield* inspect(milk, "2", lot("L2", "2"))
          yield* claim(milk, "2", lot("L1", "2"))
          assert.strictEqual(yield* refusal(free(milk, "2", lot("L1", "2"))), "StockUnavailable")
          yield* free(milk, "2", lot("L2", "2"))
          yield* free(milk, "1", lot("L1", "1"))

          yield* receive(main.id, laptop, "3", { serials: ["S1", "S2", "S3"] })
          yield* inspect(laptop, "2", { serials: ["S1", "S2"] })
          yield* claim(laptop, "1", { serials: ["S1"] })
          assert.strictEqual(
            yield* refusal(free(laptop, "1", { serials: ["S1"] })),
            "StockUnavailable",
          )
          yield* free(laptop, "1", { serials: ["S2"] })

          // ---- Holding and releasing the lot leaves what waits for its document in inspection.
          const recall = { ...scope, itemId: milk, lot: "L1", reason: "Recall" }
          const hold = (to: "inspection" | "blocked") => conditions.holdLot({ ...recall, to })

          yield* hold("inspection")
          assert.deepStrictEqual(yield* balance(milk), [9, 0, 4, 0])
          const released = yield* conditions.releaseLot({ ...recall, to: "available" })
          assert.deepStrictEqual(
            released.changes.map(({ quantity }) => quantity),
            ["2"],
          )
          yield* hold("inspection")
          yield* hold("blocked")
          assert.deepStrictEqual(yield* balance(milk), [9, 0, 2, 2])
        }),
      Layer.succeed(InspectionClaims, (_tx, { itemId }) =>
        Promise.resolve(claims.has(itemId) ? [claims.get(itemId)!] : []),
      ),
    )
  },
  { timeout: 300_000 },
)
