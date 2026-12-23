import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"

import { uuidv7 } from "../../../../framework/foundation/mod.ts"
import { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import {
  PrintLayoutOptionNotReleased,
  PrintLayoutVersionConflict,
} from "../../../../framework/modules/print-layouts/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { AccountingCapabilities, GeneralLedgerService } from "../../accounting/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../../inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../party/mod.ts"
import { OrderToCashService } from "../../process/mod.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import { SalesCapabilities, SalesDocumentService, SalesService } from "../../sales/mod.ts"
import { TaxCapabilities } from "../../tax/mod.ts"
import { BillingCapabilities, BillingInvoiceLayout, BillingService } from "../mod.ts"
import { addFixtureBillingAddress, seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { postgresCode, postgresConstraint } from "../../../../tests/support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const admin = { userAccountId: "layout-admin", sessionId: "layout-admin-session" }
const clerk = { userAccountId: "layout-clerk", sessionId: "layout-clerk-session" }

const settings = {
  headerText: "Thank you for your business",
  footerText: "Bank transfer to BCA 123",
  fields: ["due_date", "payment_terms"],
  columns: ["description", "quantity", "net_amount"],
  paperSize: "A4" as const,
}

// [BIL-PRINT-1]
it.effect.skipIf(databaseUrl === undefined)(
  "keeps the layout an invoice was issued with and refuses unreleased, stale, or unauthorized layouts",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const [warehouse] = yield* Effect.promise(
          () => client<{ id: string }[]>`
            insert into inventory.warehouses (tenant_id, legal_entity_id, name)
            values (${tenantId}, ${legalEntityId}, 'Main') returning id
          `,
        )

        const grants = [
          ...[
            ...Object.values(AccountingCapabilities),
            ...Object.values(BillingCapabilities),
            ...Object.values(InventoryCapabilities),
            ...Object.values(PartyCapabilities),
            ...Object.values(ProductCapabilities),
            ...Object.values(SalesCapabilities),
            ...Object.values(TaxCapabilities),
          ].map((capability) => ({ userAccountId: admin.userAccountId, tenantId, capability })),
          // The clerk reads invoices but may not configure their layout.
          {
            userAccountId: clerk.userAccountId,
            tenantId,
            capability: BillingCapabilities.documentRead,
          },
        ]

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const salesDocuments = yield* SalesDocumentService
          const sales = yield* SalesService
          const orderToCash = yield* OrderToCashService
          const billing = yield* BillingService
          const layouts = yield* BillingInvoiceLayout
          const scope = { principal: admin, tenantId }

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Pembeli" })
          yield* addFixtureBillingAddress(scope, buyer.id)
          yield* party.assignRole({ ...scope, partyId: buyer.id, role: "customer" })

          const relationship = yield* party.createRelationship({
            ...scope,
            partyId: buyer.id,
            legalEntityId,
            kind: "customer",
          })

          const customer = yield* salesDocuments.createPartyCustomer({
            ...scope,
            partyRelationshipId: relationship.id,
            email: "finance@pembeli.test",
          })

          const widget = yield* products.createProduct({
            ...scope,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...scope, productId: widget.id })
          yield* stock.receiveValued({
            ...scope,
            warehouseId: warehouse!.id,
            postingDate: "2026-10-01",
            source: { type: "inventory.opening_stock", id: uuidv7() },
            counterRole: "inventory_adjustment",
            lines: [{ itemId: widget.id, quantity: "100", unitCost: "6.00" }],
          })

          const priceList = yield* salesDocuments.createPriceList({
            ...scope,
            name: "Retail IDR",
            currency: "IDR",
          })

          yield* salesDocuments.setPrice({
            today: "2026-10-01",
            ...scope,
            priceListId: priceList.id,
            productId: widget.id,
            unitPrice: "10.00",
          })
          yield* salesDocuments.assignCustomerPriceList({
            ...scope,
            customerId: customer.id,
            priceListId: priceList.id,
          })

          /** Quotes, confirms, delivers, and invoices one widget order. */
          const invoiceAnOrder = (invoiceDate: string) =>
            Effect.gen(function* () {
              const quotation = yield* salesDocuments.draftQuotation({
                today: "2026-10-01",
                ...scope,
                customerId: customer.id,
                validUntil: "2026-10-31",
                lines: [{ productId: widget.id, quantity: "2" }],
              })

              yield* salesDocuments.sendQuotation({ ...scope, quotationId: quotation.id })
              yield* salesDocuments.acceptQuotation({
                today: "2026-10-01",
                ...scope,
                quotationId: quotation.id,
              })

              const { orderId } = yield* salesDocuments.convertQuotation({
                ...scope,
                quotationId: quotation.id,
              })

              yield* sales.confirmOrder({
                ...scope,
                orderId,
                commandId: uuidv7(),
                correlationId: uuidv7(),
                idempotencyKey: `confirm-${orderId}`,
              })

              const order = yield* salesDocuments.getFulfillment({ ...scope, orderId })

              yield* orderToCash.deliverOrder({
                ...scope,
                orderId,
                warehouseId: warehouse!.id,
                deliveryDate: invoiceDate,
                lines: [{ orderLineId: order.lines[0]!.orderLineId, quantity: "2" }],
              })

              return yield* billing.invoiceSalesOrder({ ...scope, orderId, invoiceDate })
            })

          // An invoice issued before any layout prints with the built-in sheet.
          const legacy = yield* invoiceAnOrder("2026-10-05")

          assert.isNull(
            (yield* billing.getPrintedDocument({ ...scope, invoiceId: legacy.id })).layout,
          )

          const first = yield* layouts.saveLayout({
            ...scope,
            legalEntityId,
            expectedVersion: 0,
            settings,
          })

          assert.strictEqual(first.version, 1)
          assert.strictEqual(first.createdBy, admin.userAccountId)

          const issued = yield* invoiceAnOrder("2026-10-06")

          const printedBefore = yield* billing.getPrintedDocument({
            ...scope,
            invoiceId: issued.id,
          })

          assert.strictEqual(printedBefore.layout?.id, first.id)
          assert.isNotNull(printedBefore.issuance)

          // A new layout is the active one, but the issued invoice reprints with its own.
          const second = yield* layouts.saveLayout({
            ...scope,
            legalEntityId,
            expectedVersion: 1,
            settings: { ...settings, headerText: "New letterhead", paperSize: "Letter" },
          })

          assert.strictEqual(second.version, 2)
          assert.deepStrictEqual(
            yield* billing.getPrintedDocument({ ...scope, invoiceId: issued.id }),
            printedBefore,
          )
          assert.strictEqual(
            (yield* layouts.getLayout({ ...scope, legalEntityId })).active?.id,
            second.id,
          )

          const next = yield* invoiceAnOrder("2026-10-07")

          assert.strictEqual(
            (yield* billing.getPrintedDocument({ ...scope, invoiceId: next.id })).layout?.id,
            second.id,
          )

          // A layout may name only what Billing released.
          const unreleased = yield* Effect.flip(
            layouts.saveLayout({
              ...scope,
              legalEntityId,
              expectedVersion: 2,
              settings: { ...settings, columns: ["description", "discount"] },
            }),
          )

          assert.instanceOf(unreleased, PrintLayoutOptionNotReleased)
          assert.strictEqual(unreleased.name, "discount")

          const unreleasedField = yield* Effect.flip(
            layouts.saveLayout({
              ...scope,
              legalEntityId,
              expectedVersion: 2,
              settings: { ...settings, fields: ["discount_code"] },
            }),
          )

          assert.instanceOf(unreleasedField, PrintLayoutOptionNotReleased)
          assert.strictEqual(unreleasedField.option, "field")

          assert.instanceOf(
            yield* Effect.flip(
              layouts.saveLayout({
                ...scope,
                legalEntityId,
                expectedVersion: 2,
                settings: { ...settings, columns: ["description", "description"] },
              }),
            ),
            PrintLayoutOptionNotReleased,
          )

          // A change made from an older version is refused, and of two saves from the same
          // version only one is kept.
          assert.instanceOf(
            yield* Effect.flip(
              layouts.saveLayout({ ...scope, legalEntityId, expectedVersion: 1, settings }),
            ),
            PrintLayoutVersionConflict,
          )

          const racing = yield* Effect.all(
            [1, 2].map(() =>
              Effect.result(
                layouts.saveLayout({ ...scope, legalEntityId, expectedVersion: 2, settings }),
              ),
            ),
            { concurrency: "unbounded" },
          )

          assert.strictEqual(racing.filter(Result.isSuccess).length, 1)

          for (const lost of racing.filter(Result.isFailure)) {
            assert.instanceOf(lost.failure, PrintLayoutVersionConflict)
          }

          assert.strictEqual(
            (yield* layouts.getLayout({ ...scope, legalEntityId })).active?.version,
            3,
          )

          // The clerk reads invoices but may not change their layout.
          assert.instanceOf(
            yield* Effect.flip(
              layouts.saveLayout({
                principal: clerk,
                tenantId,
                legalEntityId,
                expectedVersion: 3,
                settings,
              }),
            ),
            AuthorizationDenied,
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))

        // A saved version never changes; a change is a new version.
        const failure = yield* Effect.tryPromise({
          try: () => client`update print_layouts.print_layout_versions set version = version + 10`,
          catch: (cause) => cause,
        }).pipe(Effect.flip)

        assert.strictEqual(postgresCode(failure), "55000")
        assert.strictEqual(postgresConstraint(failure), "print_layout_versions_immutable")
      }),
    ),
)
