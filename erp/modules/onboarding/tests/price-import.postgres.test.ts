import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { XlsxReaderLive } from "../../../runtime/spreadsheet/xlsx-reader.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import { PriceChanged, SalesCapabilities, SalesDocumentService } from "../../sales/mod.ts"
import {
  ImportBatchHasBlockingErrors,
  OnboardingCapabilities,
  OnboardingLive,
  OnboardingService,
  PriceMappingRevision,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "price-importer", sessionId: "price-importer-session" }
const clerk = { userAccountId: "price-clerk", sessionId: "price-clerk-session" }
const today = "2026-12-23"

// [SAL-PRICE-1]
it.effect.skipIf(databaseUrl === undefined)(
  "imports the first prices of a list, and never replaces another price",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId } = yield* seedErpFixture(client)

        const grant = (userAccountId: string, capabilities: ReadonlyArray<string>) =>
          capabilities.map((capability) => ({ userAccountId, tenantId, capability }))

        const chain = erpChainLayers(client, [
          ...grant(principal.userAccountId, [
            ...Object.values(OnboardingCapabilities),
            ...Object.values(ProductCapabilities),
            ...Object.values(SalesCapabilities),
          ]),
          ...grant(clerk.userAccountId, [
            ...Object.values(OnboardingCapabilities),
            ProductCapabilities.productRead,
            SalesCapabilities.priceListRead,
          ]),
        ])

        yield* Effect.gen(function* () {
          const products = yield* ProductService
          const sales = yield* SalesDocumentService
          const onboarding = yield* OnboardingService
          const scope = { principal, tenantId, today }

          const createList = (name: string, currency: string) =>
            sales.createPriceList({ ...scope, name, currency })

          const retail = yield* createList("Retail", "IDR")
          const wholesale = yield* createList("Grosir", "IDR")

          const createProduct = (code: string) =>
            products.createProduct({ ...scope, code, name: code, type: "service" })

          const a = yield* createProduct("A")
          const b = yield* createProduct("B")
          const c = yield* createProduct("C")

          const prepare = (lines: ReadonlyArray<string>, sourceInstance = "accurate-prod") =>
            Effect.gen(function* () {
              const staged = yield* onboarding.stage({
                ...scope,
                sourceInstance,
                objectKind: "price",
                mappingRevision: PriceMappingRevision,
                csv: ["source_id,price_list,product_code,unit_price,effective_from", ...lines].join(
                  "\n",
                ),
              })

              const { batch } = yield* onboarding.rehearse({
                ...scope,
                batchId: staged.summary.batch.id,
              })

              return { batchId: batch.id, rehearsal: batch.rehearsal! }
            })

          const apply = (batchId: string, date = today) =>
            onboarding.apply({ ...scope, today: date, batchId })

          const prices = (priceListId: string) =>
            Effect.map(sales.listPrices({ ...scope, priceListId }), (page) =>
              Object.fromEntries(
                page.prices.map((price) => [
                  price.productId,
                  [price.unitPrice, price.scheduled.map((later) => Object.values(later))],
                ]),
              ),
            )

          const lines = [
            "H-1,Retail,a,1500,",
            "H-2,Grosir,A,1400.5,",
            "H-3,Retail,B,2000,2027-01-01",
          ]

          const first = yield* prepare(lines)
          assert.strictEqual(first.rehearsal.accepted, 3)
          assert.deepStrictEqual(yield* prices(retail.id), {})

          // The identity map fails after the price: neither may remain.
          yield* Effect.promise(
            () => client`alter table onboarding.source_identities
              add constraint refuse_identities check (false) not valid`,
          )
          assert.instanceOf(yield* Effect.flip(apply(first.batchId)), DatabaseFailure)
          assert.deepStrictEqual(yield* prices(retail.id), {})
          yield* Effect.promise(
            () =>
              client`alter table onboarding.source_identities drop constraint refuse_identities`,
          )

          // The operator's own grants apply.
          assert.instanceOf(
            yield* Effect.flip(
              onboarding.apply({ ...scope, principal: clerk, batchId: first.batchId }),
            ),
            AuthorizationDenied,
          )

          assert.strictEqual((yield* apply(first.batchId)).created, 3)
          assert.deepStrictEqual(yield* prices(retail.id), {
            [a.id]: ["1500.00", []],
            [b.id]: [null, [["2027-01-01", "2000.00"]]],
          })
          assert.deepStrictEqual(yield* prices(wholesale.id), { [a.id]: ["1400.50", []] })

          const mapped = yield* Effect.promise(
            () => client<{ total: number }[]>`
              select count(*)::int as total from onboarding.source_identities i
              join sales.price_list_items p on p.tenant_id = i.tenant_id and p.id = i.native_id
              where i.object_kind = 'price'
            `,
          )

          assert.strictEqual(mapped[0]!.total, 3)

          // The same records link, written otherwise and after their start date has passed.
          const later = yield* prepare([
            "H-1,Retail,A,1500.00,",
            "H-3,Retail,B,2000,2027-01-01",
            "H-4,Retail,C,7,2027-03-01",
          ])

          const linked = yield* apply(later.batchId, "2027-02-01")
          assert.deepStrictEqual([linked.created, linked.linked], [1, 2])

          // The simulation names what Sales would refuse.
          const blocked = yield* prepare([
            "X-1,retail,A,1,",
            "X-2,Retail,NOPE,1,",
            "X-3,Retail,A,1,",
            "X-4,Retail,B,1,2027-06-01",
            "X-5,Grosir,B,1,2026-12-22",
            "X-6,Grosir,A,1400.50,",
            "H-2,Grosir,C,9,",
          ])

          assert.deepStrictEqual(blocked.rehearsal.errors, [
            { code: "date_passed", count: 1 },
            { code: "price_list_unknown", count: 1 },
            { code: "price_taken", count: 2 },
            { code: "product_unknown", count: 1 },
            { code: "source_record_changed", count: 1 },
          ])
          assert.strictEqual(blocked.rehearsal.accepted, 1)

          // A price set by hand after the simulation stops the apply, which then names the row.
          const raced = yield* prepare(["R-1,Grosir,B,5,", "R-2,Grosir,C,6,"])

          yield* sales.setPrice({
            ...scope,
            priceListId: wholesale.id,
            productId: c.id,
            unitPrice: "8.00",
          })
          assert.instanceOf(yield* Effect.flip(apply(raced.batchId)), ImportBatchHasBlockingErrors)
          assert.deepStrictEqual(yield* prices(wholesale.id), {
            [a.id]: ["1400.50", []],
            [c.id]: ["8.00", []],
          })

          const [named] = yield* onboarding.listRows({
            ...scope,
            batchId: raced.batchId,
            status: "invalid",
          })

          assert.deepStrictEqual(
            [named?.rowNumber, named?.errors.map((error) => error.code)],
            [2, ["price_taken"]],
          )

          // Once the cause is gone, a new simulation of the same batch accepts the row.
          yield* sales.savePrices({
            ...scope,
            prices: [
              {
                priceListId: wholesale.id,
                productId: c.id,
                unitPrice: null,
                expectedPrice: "8.00",
              },
            ],
          })
          yield* onboarding.rehearse({ ...scope, batchId: raced.batchId })
          assert.strictEqual((yield* apply(raced.batchId)).created, 2)

          const early = yield* prepare(["E-1,Export,LATER,3,"])

          assert.deepStrictEqual(early.rehearsal.errors, [
            { code: "price_list_unknown", count: 1 },
            { code: "product_unknown", count: 1 },
          ])
          yield* createList("Export", "USD")

          const half = yield* onboarding.rehearse({ ...scope, batchId: early.batchId })

          assert.deepStrictEqual(half.batch.rehearsal?.errors, [
            { code: "product_unknown", count: 1 },
          ])
          yield* createProduct("LATER")

          const whole = yield* onboarding.rehearse({ ...scope, batchId: early.batchId })

          assert.deepStrictEqual(
            [whole.batch.rehearsal?.accepted, whole.batch.rehearsal?.blocking],
            [1, 0],
          )
          assert.strictEqual((yield* apply(early.batchId)).created, 1)

          // An import does not end a promotion, not even one with the same price.
          const promoted = yield* createProduct("PROMO")

          yield* sales.savePrices({
            ...scope,
            effectiveTo: "2026-12-31",
            prices: [
              {
                priceListId: retail.id,
                productId: promoted.id,
                unitPrice: "4.00",
                expectedPrice: null,
              },
            ],
          })
          assert.deepStrictEqual((yield* prepare(["M-1,Retail,PROMO,4,"])).rehearsal.errors, [
            { code: "price_taken", count: 1 },
          ])

          // The owner refuses another price too, whoever asks.
          assert.instanceOf(
            yield* Effect.flip(
              sales.setPrice({
                ...scope,
                priceListId: wholesale.id,
                productId: c.id,
                unitPrice: "9.00",
                expectedPrice: null,
              }),
            ),
            PriceChanged,
          )

          // Two files with the same record at once create its price once.
          const one = yield* prepare(["T-1,Export,B,5,"])
          const two = yield* prepare(["T-1,Export,B,5.00,"])

          const both = yield* Effect.all([apply(one.batchId), apply(two.batchId)], {
            concurrency: 2,
          })

          assert.strictEqual(both[0].created + both[1].created, 1)
          assert.strictEqual(both[0].linked + both[1].linked, 1)
        }).pipe(
          Effect.provide(
            OnboardingLive.pipe(Layer.provide(XlsxReaderLive), Layer.provideMerge(chain)),
          ),
        )
      }),
    ),
  { timeout: 120_000 },
)
