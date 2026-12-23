import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { uuidv7 } from "../../../../framework/foundation/mod.ts"
import { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import {
  PriceChanged,
  PriceDatePassed,
  PriceListNotFound,
  PricePeriodInvalid,
  PriceProductNotFound,
  SalesCapabilities,
  SalesDocumentService,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "price-admin", sessionId: "price-admin-session" }
const reader = { userAccountId: "price-reader", sessionId: "price-reader-session" }
const outsider = { userAccountId: "price-outsider", sessionId: "price-outsider-session" }

// [SAL-PRICE-1] [SAL-PRICE-2] [SAL-PRICE-3] [SAL-AUTH-1]
it.effect.skipIf(databaseUrl === undefined)(
  "reads, saves, schedules and cancels the prices of a list",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId } = yield* seedErpFixture(client)
        const { tenantId: otherTenantId } = yield* seedErpFixture(client)

        const grants = [
          ...[...Object.values(ProductCapabilities), ...Object.values(SalesCapabilities)].flatMap(
            (capability) =>
              [tenantId, otherTenantId].map((tenant) => ({
                userAccountId: principal.userAccountId,
                tenantId: tenant,
                capability,
              })),
          ),
          {
            userAccountId: reader.userAccountId,
            tenantId,
            capability: SalesCapabilities.priceListRead,
          },
        ]

        yield* Effect.gen(function* () {
          const products = yield* ProductService
          const documents = yield* SalesDocumentService
          const today = "2026-12-23"
          const scope = { principal, tenantId, today }

          const retail = yield* documents.createPriceList({
            ...scope,
            name: "Retail",
            currency: "IDR",
          })

          const export_ = yield* documents.createPriceList({
            ...scope,
            name: "Export",
            currency: "USD",
          })

          const createProduct = (code: string, category: string) =>
            Effect.map(
              products.createProduct({
                ...scope,
                code,
                name: `Product ${code}`,
                type: "stockable",
                category,
              }),
              (product) => product.id,
            )

          const a = yield* createProduct("A", "Paint")
          const b = yield* createProduct("B", "Paint")
          const c = yield* createProduct("C", "Steel")

          const price = (
            productId: string,
            unitPrice: string | null,
            expectedPrice: string | null,
            priceListId = retail.id,
          ) => ({ priceListId, productId, unitPrice, expectedPrice })

          const read = Effect.gen(function* () {
            const page = yield* documents.listPrices({ ...scope, priceListId: retail.id })

            return Object.fromEntries(
              page.prices.map(({ productId, ...rest }) => [productId, rest] as const),
            )
          })

          // Several lists are saved at once, and the counts follow the prices in effect.
          assert.deepStrictEqual(
            yield* documents.savePrices({
              ...scope,
              prices: [
                price(a, "10", null),
                price(b, "20.00", null),
                price(c, "3.50", null, export_.id),
              ],
            }),
            { saved: 3 },
          )
          assert.deepStrictEqual(
            (yield* documents.listPriceLists(scope)).map((list) => [
              list.name,
              list.priceCount,
              list.customerCount,
            ]),
            [
              ["Export", 1, 0],
              ["Retail", 2, 0],
            ],
          )

          // One price that changed since it was read stops the whole save.
          const stale = yield* Effect.flip(
            documents.savePrices({
              ...scope,
              prices: [price(a, "11.00", "10.00"), price(b, "21.00", "19.00")],
            }),
          )

          assert.instanceOf(stale, PriceChanged)
          assert.deepStrictEqual(stale.prices, [{ priceListId: retail.id, productId: b }])
          assert.strictEqual((yield* read)[a]!.unitPrice, "10.00")

          // A temporary price returns to the regular one, and repeating the save changes nothing.
          const temporary = {
            ...scope,
            effectiveFrom: "2027-01-01",
            effectiveTo: "2027-01-31",
            prices: [price(a, "8.00", "10.00")],
          }

          yield* documents.savePrices(temporary)
          const scheduled = yield* read
          yield* documents.savePrices(temporary)
          assert.deepStrictEqual(yield* read, scheduled)
          assert.deepStrictEqual(scheduled[a], {
            unitPrice: "10.00",
            effectiveFrom: today,
            scheduled: [
              { effectiveFrom: "2027-01-01", unitPrice: "8.00" },
              { effectiveFrom: "2027-02-01", unitPrice: "10.00" },
            ],
          })

          // Removing a price leaves the product without one from that day.
          yield* documents.savePrices({ ...scope, prices: [price(b, null, "20.00")] })
          assert.isNull((yield* read)[b]!.unitPrice)
          assert.strictEqual((yield* documents.listPriceLists(scope))[1]!.priceCount, 1)

          // Cancelling removes what starts later and keeps today's price.
          assert.deepStrictEqual(
            yield* documents.cancelScheduledPrices({
              ...scope,
              priceListId: retail.id,
              productIds: [a, b],
            }),
            { cancelled: 1 },
          )
          assert.deepStrictEqual((yield* read)[a], {
            unitPrice: "10.00",
            effectiveFrom: today,
            scheduled: [],
          })

          // A price from before dates has no start date to show.
          yield* Effect.promise(
            () => client`
              insert into sales.price_list_items
                (tenant_id, price_list_id, product_id, effective_from, unit_price)
              values (${tenantId}, ${retail.id}, ${c}, '1970-01-01', 5)
            `,
          )
          assert.deepStrictEqual((yield* read)[c], {
            unitPrice: "5.00",
            effectiveFrom: null,
            scheduled: [],
          })

          // Pages follow each other without a gap or a repeat.
          const first = yield* documents.listPrices({ ...scope, priceListId: retail.id, limit: 2 })
          assert.strictEqual(first.nextAfterProductId, first.prices[1]!.productId)

          const second = yield* documents.listPrices({
            ...scope,
            priceListId: retail.id,
            limit: 2,
            afterProductId: first.nextAfterProductId!,
          })

          assert.isNull(second.nextAfterProductId)
          assert.deepStrictEqual(
            [...first.prices, ...second.prices].map((row) => row.productId),
            [a, b, c].toSorted(),
          )

          // Two people who read the same price cannot both change it.
          const race = yield* Effect.all(
            ["12.00", "13.00"].map((unitPrice) =>
              Effect.result(
                documents.savePrices({ ...scope, prices: [price(a, unitPrice, "10.00")] }),
              ),
            ),
            { concurrency: 2 },
          )

          assert.deepStrictEqual(race.map((result) => result._tag).toSorted(), [
            "Failure",
            "Success",
          ])

          // Refusals.
          const save = (
            change: { effectiveFrom?: string; effectiveTo?: string },
            prices = [price(c, "6.00", "5.00")],
          ) => Effect.flip(documents.savePrices({ ...scope, prices, ...change }))

          assert.instanceOf(yield* save({ effectiveFrom: "2026-12-22" }), PriceDatePassed)
          assert.instanceOf(yield* save({ effectiveTo: "2026-12-22" }), PricePeriodInvalid)
          assert.instanceOf(yield* save({ effectiveTo: "9999-12-31" }), PricePeriodInvalid)
          assert.instanceOf(yield* save({}, [price(uuidv7(), "6.00", null)]), PriceProductNotFound)
          assert.instanceOf(yield* save({}, [price(c, "6.00", null, uuidv7())]), PriceListNotFound)
          assert.strictEqual(
            (yield* save({}, [price(c, "6.00", "5.00"), price(c, "7.00", "5.00")]))._tag,
            "SchemaError",
          )

          // Another tenant sees no list and cannot reach this one by its id.
          const foreign = { principal, tenantId: otherTenantId, today }
          assert.deepStrictEqual(yield* documents.listPriceLists(foreign), [])

          for (const refused of [
            Effect.asVoid(documents.listPrices({ ...foreign, priceListId: retail.id })),
            Effect.asVoid(documents.savePrices({ ...foreign, prices: [price(c, "6.00", null)] })),
            Effect.asVoid(
              documents.cancelScheduledPrices({
                ...foreign,
                priceListId: retail.id,
                productIds: [c],
              }),
            ),
          ]) {
            assert.instanceOf(yield* Effect.flip(refused), PriceListNotFound)
          }

          // Reading does not allow changing, and an outsider can do neither.
          yield* documents.listPriceLists({ ...scope, principal: reader })

          for (const denied of [
            Effect.asVoid(
              documents.savePrices({
                ...scope,
                principal: reader,
                prices: [price(c, "6.00", "5.00")],
              }),
            ),
            Effect.asVoid(
              documents.cancelScheduledPrices({
                ...scope,
                principal: reader,
                priceListId: retail.id,
                productIds: [c],
              }),
            ),
            Effect.asVoid(documents.listPriceLists({ ...scope, principal: outsider })),
            Effect.asVoid(
              documents.listPrices({ ...scope, principal: outsider, priceListId: retail.id }),
            ),
          ]) {
            assert.instanceOf(yield* Effect.flip(denied), AuthorizationDenied)
          }

          // The product side of the screen: category, and paging by code.
          assert.deepStrictEqual(yield* products.listCategories(scope), ["Paint", "Steel"])
          assert.deepStrictEqual(
            (yield* products.listProducts({ ...scope, category: "Paint", afterCode: "A" })).map(
              (product) => product.code,
            ),
            ["B"],
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 180_000 },
)
