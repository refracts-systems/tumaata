import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities } from "../../erp/modules/accounting/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const keeper = { userAccountId: "product-keeper", sessionId: "product-keeper-session" }
const adder = { userAccountId: "product-adder", sessionId: "product-adder-session" }

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [PRD-CHG-1] [PRD-ACT-1] ADR-0220: a product changes with a reason, and stopping it refuses only new promises.
it.effect.skipIf(databaseUrl === undefined)(
  "changes a product with a kept reason and promises nothing new with a stopped one",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...[
            AccountingCapabilities,
            InventoryCapabilities,
            PartyCapabilities,
            ProcurementCapabilities,
            ProductCapabilities,
            SalesCapabilities,
            TaxCapabilities,
          ]
            .flatMap((capabilities) => Object.values(capabilities))
            .map((capability) => ({ userAccountId: keeper.userAccountId, tenantId, capability })),
          // Adding products does not include deciding that one is no longer used.
          ...[ProductCapabilities.productCreate, ProductCapabilities.productRead].map(
            (capability) => ({ userAccountId: adder.userAccountId, tenantId, capability }),
          ),
        ]

        yield* Effect.gen(function* () {
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const party = yield* PartyService
          const sales = yield* SalesService
          const documents = yield* SalesDocumentService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const scope = { principal: keeper, tenantId }

          const { id: productId } = yield* products.createProduct({
            ...scope,
            code: "PAINT",
            name: "Cat Tembk",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...scope, productId })
          const onPaint = { ...scope, productId }

          // ---- Only what differs is recorded, with what it was.
          const corrected = yield* products.changeProduct({
            ...onPaint,
            name: "Cat Tembok",
            category: "Cat",
            reason: "Salah ketik",
          })

          assert.deepStrictEqual(
            [corrected.code, corrected.name, corrected.category, corrected.active],
            ["PAINT", "Cat Tembok", "Cat", true],
          )
          yield* products.changeProduct({ ...onPaint, name: "Cat Tembok", reason: "Ulang" })
          assert.deepStrictEqual(
            (yield* products.listChanges(onPaint)).map(({ before, reason, changedBy }) => ({
              ...before,
              reason,
              changedBy,
            })),
            [
              {
                name: "Cat Tembk",
                category: null,
                active: true,
                reason: "Salah ketik",
                changedBy: keeper.userAccountId,
              },
            ],
          )

          // ---- The item of Inventory is called what its product is called.
          const itemName = Effect.promise(
            async () =>
              await client<{ name: string }[]>`
                select name from inventory.items where id = ${productId}`,
          )

          assert.deepStrictEqual(
            (yield* itemName).map(({ name }) => name),
            ["Cat Tembok"],
          )

          assert.strictEqual(
            yield* refusal(
              products.changeProduct({ ...onPaint, principal: adder, active: false, reason: "x" }),
            ),
            "AuthorizationDenied",
          )

          // ---- A customer, a supplier, and what was promised while the paint was still used.
          const related = Effect.fnUntraced(function* (
            name: string,
            role: "customer" | "supplier",
          ) {
            const { id: partyId } = yield* party.create({ ...scope, kind: "organization", name })
            yield* party.assignRole({ ...scope, partyId, role })

            return yield* party.createRelationship({ ...scope, partyId, legalEntityId, kind: role })
          })

          const buyer = yield* related("PT Pembeli", "customer")
          const vendor = yield* related("PT Pemasok", "supplier")

          const customer = yield* documents.createPartyCustomer({
            ...scope,
            partyRelationshipId: buyer.id,
            email: "pembeli@pembeli.test",
          })

          const supplier = yield* procurement.createSupplierAccount({
            ...scope,
            supplierRelationshipId: vendor.id,
          })

          const quote = documents.draftQuotation({
            ...scope,
            customerId: customer.id,
            today: "2026-12-24",
            validUntil: "2026-12-31",
            currency: "IDR",
            lines: [{ productId, quantity: "2", listPrice: "50.00" }],
          })

          const order = sales.createOrder({
            ...scope,
            customerId: customer.id,
            currency: "IDR",
            lines: [{ itemId: productId, quantity: "1", unitPrice: "50.00" }],
          })

          const buy = purchasing.draftPurchaseOrder({
            ...scope,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ productId, quantity: "5", unitPrice: "30.00" }],
          })

          const buyDirectly = procurement.createPurchaseOrder({
            ...scope,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ itemId: productId, quantity: "5", unitPrice: "30.00" }],
          })

          const promised = yield* quote
          yield* documents.sendQuotation({ ...scope, quotationId: promised.id })
          yield* documents.acceptQuotation({
            ...scope,
            quotationId: promised.id,
            today: "2026-12-24",
          })
          const bought = yield* buy

          // ---- Stopped: nothing new, while the accepted quotation and the purchase go on.
          yield* products.changeProduct({ ...onPaint, active: false, reason: "Tidak diproduksi" })
          assert.strictEqual(yield* refusal(quote), "ProductInactive")
          assert.strictEqual(yield* refusal(order), "ProductInactive")
          assert.strictEqual(yield* refusal(buy), "ProductInactive")
          assert.strictEqual(yield* refusal(buyDirectly), "ProductInactive")

          const { orderId } = yield* documents.convertQuotation({
            ...scope,
            quotationId: promised.id,
          })

          assert.isString(orderId)

          const released = yield* purchasing.releasePurchaseOrder({
            ...scope,
            purchaseOrderId: bought.purchaseOrderId,
            idempotencyKey: "release-paint",
          })

          assert.strictEqual(released.status, "confirmed")

          // ---- Used again, it is promised again.
          yield* products.changeProduct({ ...onPaint, active: true, reason: "Diproduksi lagi" })
          assert.isNull(yield* refusal(order))
          assert.deepStrictEqual(
            (yield* products.listChanges(onPaint)).map(({ before }) => before.active),
            [false, true, true],
          )

          // ---- No other way to change a product, and no way to change what was recorded.
          const refusedBy = (statement: string) =>
            Effect.promise(() =>
              client.unsafe(statement).then(
                () => null,
                (failure: Error) => postgresConstraint(failure),
              ),
            )

          for (const [statement, constraint] of [
            ["update product.products set name = 'Lain'", "products_change_required"],
            ["update product.products set active = false", "products_change_required"],
            ["update product.products set unit_of_measure = 'KG'", "products_identity_fixed"],
            ["update product.product_changes set reason = 'Lain'", "product_changes_immutable"],
            ["delete from product.product_changes", "product_changes_immutable"],
            ["truncate product.product_changes", "product_changes_immutable"],
          ] as const) {
            assert.strictEqual(yield* refusedBy(statement), constraint, statement)
          }
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 300_000 },
)
