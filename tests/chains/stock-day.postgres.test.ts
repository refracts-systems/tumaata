import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"

import {
  InventoryCapabilities,
  InventoryService,
  StockDaysLive,
  StockDayService,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import {
  LegalEntityDaysLive,
  LegalEntityDayService,
  PartyCapabilities,
} from "../../erp/modules/party/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { addDays, calendarDateIn, uuidv7 } from "../../framework/foundation/mod.ts"
import { AuthService, type AuthServiceContract } from "../../framework/modules/auth/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { partial } from "../support/partial.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const zone = "Asia/Jakarta"

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [INV-DAY-1]
it.effect.skipIf(databaseUrl === undefined)(
  "refuses every receipt and issue of a closed stock day until it is reopened",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "here",
        ])

        yield* allow(people.admin, [
          ...Object.values(InventoryCapabilities),
          ...Object.values(ProductCapabilities),
          PartyCapabilities.legalEntityConfigure,
          PartyCapabilities.partyRead,
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
        ])

        const admin = as(people.admin)
        // Undated movements are read by the database's clock, so the test runs at the real time.
        const now = Date.now()
        yield* TestClock.setTime(now)
        const today = calendarDateIn(zone, now)!
        const yesterday = addDays(today, -1)

        const addEntity = (name: string) =>
          Effect.promise(() => seedLegalEntity(client, tenantId, name)).pipe(
            Effect.map(({ legalEntityId }) => legalEntityId),
          )

        const legalEntityId = yield* addEntity("PT Sini")
        const elsewhere = yield* addEntity("PT Sana")

        const chain = erpChainLayers(client, [], authorization)

        const tenantDay = Layer.succeed(
          AuthService,
          partial<AuthServiceContract>()({
            currentTenantDay: () => Effect.succeed({ date: today, timeZone: "UTC" }),
          }),
        )

        const days = LegalEntityDaysLive.pipe(Layer.provide(Layer.merge(chain, tenantDay)))
        const stockDaysLayer = StockDaysLive.pipe(Layer.provide(Layer.merge(chain, days)))

        yield* Effect.gen(function* () {
          const stock = yield* StockKeepingService
          const inventory = yield* InventoryService
          const products = yield* ProductService
          const stockDays = yield* StockDayService
          const entityDays = yield* LegalEntityDayService
          const entity = { ...admin, legalEntityId }

          // ---- The entity's own zone, else the tenant's.
          assert.deepStrictEqual(yield* entityDays.get(entity), {
            legalEntityId,
            timeZone: "UTC",
            own: false,
            today,
          })
          assert.deepStrictEqual(yield* entityDays.setTimeZone({ ...entity, timeZone: zone }), {
            legalEntityId,
            timeZone: zone,
            own: true,
            today,
          })
          assert.strictEqual(
            yield* refusal(entityDays.setTimeZone({ ...entity, timeZone: "Asia/Nowhere" })),
            "SchemaError",
          )

          const product = yield* products.createProduct({
            ...admin,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          const item = yield* stock.registerProductItem({ ...admin, productId: product.id })
          const warehouse = yield* inventory.createWarehouse({ ...entity, name: "Utama" })

          const other = yield* inventory.createWarehouse({
            ...admin,
            legalEntityId: elsewhere,
            name: "Lain",
          })

          const loose = yield* inventory.createItem({ ...admin, sku: "LOOSE", name: "Loose" })

          const receive = (warehouseId = warehouse.id) =>
            refusal(
              inventory.receiveStock({ ...admin, warehouseId, itemId: loose.id, quantity: "5" }),
            )

          let counted = 0

          /** A count that always gains a unit, which belongs to the date it names. */
          const count = (postingDate: string) => {
            counted += 1

            return refusal(
              stock.countStock({
                ...admin,
                warehouseId: warehouse.id,
                countId: uuidv7(),
                postingDate,
                lines: [{ itemId: item.id, countedQuantity: String(counted), unitCost: "0.00" }],
              }),
            )
          }

          assert.deepStrictEqual([yield* receive(), yield* count(yesterday)], [null, null])

          // ---- Yesterday closed: nothing dated then or earlier, today goes on.
          const closed = yield* stockDays.close({ ...entity, day: yesterday })
          assert.deepStrictEqual(
            [closed.closedThrough, closed.timeZone, closed.changes.length],
            [yesterday, zone, 1],
          )
          assert.deepStrictEqual(
            [
              yield* count(yesterday),
              yield* count(addDays(yesterday, -3)),
              yield* count(today),
              yield* receive(),
            ],
            ["StockDayClosed", "StockDayClosed", null, null],
          )

          // ---- Again changes nothing; an earlier or a later day cannot be closed.
          assert.strictEqual(
            (yield* stockDays.close({ ...entity, day: yesterday })).changes.length,
            1,
          )
          assert.deepStrictEqual(
            [
              yield* refusal(stockDays.close({ ...entity, day: addDays(yesterday, -1) })),
              yield* refusal(stockDays.close({ ...entity, day: addDays(today, 1) })),
              yield* refusal(stockDays.reopen({ ...entity, day: today, reason: "salah" })),
            ],
            ["StockDayInvalid", "StockDayInvalid", "StockDayInvalid"],
          )

          // ---- Today closed: an undated movement is refused too, in this entity alone.
          yield* stockDays.close({ ...entity, day: today })
          assert.deepStrictEqual(
            [yield* receive(), yield* count(today), yield* receive(other.id)],
            ["StockDayClosed", "StockDayClosed", null],
          )

          const reserved = yield* inventory.reserveStock({
            ...admin,
            warehouseId: warehouse.id,
            itemId: loose.id,
            quantity: "2",
          })

          const fulfil = refusal(
            inventory.fulfillReservation({ ...admin, reservationId: reserved.id }),
          )

          assert.strictEqual(yield* fulfil, "StockDayClosed")

          // ---- Reopening today leaves yesterday closed, and the history says why.
          const reopened = yield* stockDays.reopen({ ...entity, day: today, reason: "Truk telat" })
          assert.strictEqual(reopened.closedThrough, yesterday)
          assert.deepStrictEqual(
            reopened.changes.map(({ action, reason, actedBy }) => [action, reason, actedBy]),
            [
              ["reopened", "Truk telat", people.admin],
              ["closed", null, people.admin],
              ["closed", null, people.admin],
            ],
          )
          assert.deepStrictEqual(
            [yield* fulfil, yield* receive(), yield* count(yesterday)],
            [null, null, "StockDayClosed"],
          )

          // ---- A person limited to one entity closes only that one's days.
          const role = yield* roles.create({
            ...admin,
            name: "Kepala gudang",
            capabilities: [InventoryCapabilities.stockDayClose],
          })

          yield* roles.grant({
            ...admin,
            roleId: role.id,
            userAccountId: people.here,
            legalEntityId,
            reason: "Jabatan",
          })

          const limited = { ...as(people.here), day: today }

          assert.deepStrictEqual(
            [
              yield* refusal(stockDays.close({ ...limited, legalEntityId })),
              yield* refusal(stockDays.close({ ...limited, legalEntityId: elsewhere })),
              yield* refusal(stockDays.reopen({ ...limited, legalEntityId, reason: "coba" })),
            ],
            [null, "AuthorizationDenied", "AuthorizationDenied"],
          )

          const tampered = yield* Effect.flip(
            Effect.tryPromise({
              try: async () => await client`delete from inventory.stock_day_changes`,
              // SAFETY: driver errors carry the violated constraint name.
              catch: (cause) => cause as { constraint_name?: string },
            }),
          )

          assert.strictEqual(tampered.constraint_name, "stock_day_changes_immutable")
        }).pipe(Effect.provide(Layer.mergeAll(chain, days, stockDaysLayer)))
      }),
    ),
  { timeout: 300_000 },
)
