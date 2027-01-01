import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { uuidv7 } from "../../../../framework/foundation/mod.ts"
import { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { PartyCapabilities, PartyService } from "../../party/mod.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import { TaxCapabilities, TaxService } from "../../tax/mod.ts"
import {
  CustomerPartyRoleInvalid,
  OrderLineNotFound,
  PriceDatePassed,
  PriceListAlreadyExists,
  ProductPriceNotFound,
  QuotationInvalidState,
  QuotationLapsed,
  SalesCapabilities,
  SalesDocumentService,
  SalesOrderInvalidState,
  SalesPriceCurrencyConflict,
  SalesService,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "sales-docs-user", sessionId: "sales-docs-session" }
const outsider = { userAccountId: "sales-docs-outsider", sessionId: "sales-docs-outsider-session" }

// [SAL-CUST-2] [SAL-PRICE-1] [SAL-QUOT-1] [SAL-QUOT-2] [SAL-QUOT-3] [SAL-DLV-1] [SAL-AUTH-1]
it.effect.skipIf(databaseUrl === undefined)(
  "refuses invalid customer roles, prices, quotation transitions, and deliveries",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const [warehouse] = yield* Effect.promise(
          () => client<{ id: string }[]>`
            insert into inventory.warehouses (tenant_id, legal_entity_id, name)
            values (${tenantId}, ${legalEntityId}, 'Main') returning id
          `,
        )

        const grants = [
          ...Object.values(PartyCapabilities),
          ...Object.values(ProductCapabilities),
          ...Object.values(SalesCapabilities),
          ...Object.values(TaxCapabilities),
        ].map((capability) => ({ userAccountId: principal.userAccountId, tenantId, capability }))

        yield* Effect.gen(function* () {
          const party = yield* PartyService
          const products = yield* ProductService
          const tax = yield* TaxService
          const documents = yield* SalesDocumentService
          const sales = yield* SalesService
          const scope = { principal, tenantId }

          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Buyer" })
          yield* party.assignRole({ ...scope, partyId: buyer.id, role: "customer" })
          yield* party.assignRole({ ...scope, partyId: buyer.id, role: "supplier" })

          const customerRelationship = yield* party.createRelationship({
            ...scope,
            partyId: buyer.id,
            legalEntityId,
            kind: "customer",
          })

          const supplierRelationship = yield* party.createRelationship({
            ...scope,
            partyId: buyer.id,
            legalEntityId,
            kind: "supplier",
          })

          // A customer comes only from a customer relationship, once per relationship.
          const wrongRole = yield* Effect.flip(
            documents.createPartyCustomer({
              ...scope,
              partyRelationshipId: supplierRelationship.id,
              email: "buyer@example.test",
            }),
          )

          assert.instanceOf(wrongRole, CustomerPartyRoleInvalid)

          const customer = yield* documents.createPartyCustomer({
            ...scope,
            partyRelationshipId: customerRelationship.id,
            email: "buyer@example.test",
          })

          const sameCustomer = yield* documents.createPartyCustomer({
            ...scope,
            partyRelationshipId: customerRelationship.id,
            email: "buyer@example.test",
          })

          assert.strictEqual(sameCustomer.id, customer.id)

          const widget = yield* products.createProduct({
            ...scope,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          const unpriced = yield* products.createProduct({
            ...scope,
            code: "UNPRICED",
            name: "Unpriced",
            type: "service",
          })

          const vat = yield* tax.createTaxCode({
            ...scope,
            code: "VAT11",
            name: "Output VAT 11%",
            rate: "11",
            direction: "sales",
          })

          for (const product of [widget, unpriced]) {
            yield* tax.setProductTaxDefault({
              ...scope,
              productId: product.id,
              direction: "sales",
              taxCodeId: vat.id,
            })
          }

          // Price list names are unique, and a quotation needs a price for every line.
          const priceList = yield* documents.createPriceList({
            ...scope,
            name: "Retail",
            currency: "IDR",
          })

          const duplicateList = yield* Effect.flip(
            documents.createPriceList({ ...scope, name: "Retail", currency: "IDR" }),
          )

          assert.instanceOf(duplicateList, PriceListAlreadyExists)
          yield* documents.setPrice({
            today: "2026-10-01",
            ...scope,
            priceListId: priceList.id,
            productId: widget.id,
            unitPrice: "10.00",
          })
          yield* documents.assignCustomerPriceList({
            ...scope,
            customerId: customer.id,
            priceListId: priceList.id,
          })

          const missingPrice = yield* Effect.flip(
            documents.draftQuotation({
              today: "2026-10-01",
              ...scope,
              customerId: customer.id,
              validUntil: "2026-12-31",
              lines: [{ productId: unpriced.id, quantity: "1" }],
            }),
          )

          assert.instanceOf(missingPrice, ProductPriceNotFound)

          // SAL-PRICE-1: off its list, the customer has no prices; the list itself is not changed.
          const onList = { ...scope, customerId: customer.id, priceListId: priceList.id }

          const draftWidget = documents.draftQuotation({
            today: "2026-10-01",
            ...scope,
            customerId: customer.id,
            validUntil: "2026-12-31",
            lines: [{ productId: widget.id, quantity: "1" }],
          })

          assert.isNull(
            (yield* documents.assignCustomerPriceList({ ...onList, priceListId: null }))
              .priceListId,
          )
          assert.strictEqual((yield* Effect.flip(draftWidget))._tag, "ProductPriceNotFound")
          yield* documents.assignCustomerPriceList(onList)

          // A price applies from its start date. The same start date replaces it, an earlier one
          // stays, a row without a price removes it, and the past cannot be set.
          const price = { ...scope, priceListId: priceList.id, productId: widget.id }
          const today = "2026-10-01"
          yield* documents.setPrice({
            ...price,
            today,
            effectiveFrom: "2026-10-10",
            unitPrice: "11.00",
          })

          const replacement = yield* documents.setPrice({
            ...price,
            today,
            effectiveFrom: "2026-10-10",
            unitPrice: "12.00",
          })

          assert.strictEqual(replacement.effectiveFrom, "2026-10-10")
          yield* Effect.promise(
            () => client`
              insert into sales.price_list_items
                (tenant_id, price_list_id, product_id, effective_from, unit_price)
              values (${tenantId}, ${priceList.id}, ${widget.id}, '1970-01-01', 9.00),
                (${tenantId}, ${priceList.id}, ${widget.id}, '2026-10-20', null)
            `,
          )

          const passed = yield* Effect.flip(
            documents.setPrice({
              ...price,
              today,
              effectiveFrom: "2026-09-30",
              unitPrice: "1.00",
            }),
          )

          assert.instanceOf(passed, PriceDatePassed)

          const draftOn = (date: string, line: { listPrice?: string } = {}, currency = "IDR") =>
            documents.draftQuotation({
              ...scope,
              customerId: customer.id,
              today: date,
              validUntil: "2026-12-31",
              currency,
              lines: [{ productId: widget.id, quantity: "1", ...line }],
            })

          for (const [date, expected] of [
            ["2026-09-30", "9.00"],
            ["2026-10-01", "10.00"],
            ["2026-10-09", "10.00"],
            ["2026-10-10", "12.00"],
            ["2026-10-19", "12.00"],
          ] as const) {
            assert.strictEqual((yield* draftOn(date)).total, expected, date)
          }

          assert.instanceOf(yield* Effect.flip(draftOn("2026-10-20")), ProductPriceNotFound)

          // The list still decides the currency when none of its prices is in effect.
          assert.strictEqual((yield* draftOn("2026-10-20", { listPrice: "7.00" })).total, "7.00")
          assert.instanceOf(
            yield* Effect.flip(draftOn("1969-12-31", { listPrice: "7.00" }, "USD")),
            SalesPriceCurrencyConflict,
          )

          // Without the capability, nothing is drafted.
          const denied = yield* Effect.flip(
            documents.draftQuotation({
              today: "2026-10-01",
              principal: outsider,
              tenantId,
              customerId: customer.id,
              validUntil: "2026-12-31",
              lines: [{ productId: widget.id, quantity: "1" }],
            }),
          )

          assert.instanceOf(denied, AuthorizationDenied)

          // Sending again is a no-op; a rejected quotation can be neither accepted nor converted.
          const rejected = yield* documents.draftQuotation({
            today: "2026-10-01",
            ...scope,
            customerId: customer.id,
            validUntil: "2026-12-31",
            lines: [{ productId: widget.id, quantity: "2" }],
          })

          yield* documents.sendQuotation({ ...scope, quotationId: rejected.id })
          const sentAgain = yield* documents.sendQuotation({ ...scope, quotationId: rejected.id })
          assert.strictEqual(sentAgain.status, "sent")

          const unacceptedConversion = yield* Effect.flip(
            documents.convertQuotation({ ...scope, quotationId: rejected.id }),
          )

          assert.instanceOf(unacceptedConversion, QuotationInvalidState)

          const decided = yield* documents.rejectQuotation({ ...scope, quotationId: rejected.id })
          assert.strictEqual(decided.status, "rejected")

          const lateAccept = yield* Effect.flip(
            documents.acceptQuotation({ today: "2026-10-01", ...scope, quotationId: rejected.id }),
          )

          assert.instanceOf(lateAccept, QuotationInvalidState)

          // A delivery needs a confirmed order and lines that belong to it.
          const quotation = yield* documents.draftQuotation({
            today: "2026-10-01",
            ...scope,
            customerId: customer.id,
            validUntil: "2026-12-31",
            lines: [{ productId: widget.id, quantity: "5" }],
          })

          yield* documents.sendQuotation({ ...scope, quotationId: quotation.id })

          const acceptOn = (today: string) =>
            documents.acceptQuotation({ ...scope, today, quotationId: quotation.id })

          assert.instanceOf(yield* Effect.flip(acceptOn("2027-01-01")), QuotationLapsed)
          // The last valid day still counts, and repeating later returns the accepted quotation.
          assert.strictEqual((yield* acceptOn("2026-12-31")).status, "accepted")
          assert.strictEqual((yield* acceptOn("2027-01-01")).status, "accepted")

          const { orderId } = yield* documents.convertQuotation({
            ...scope,
            quotationId: quotation.id,
          })

          const fulfillment = yield* documents.getFulfillment({ ...scope, orderId })
          const orderLineId = fulfillment.lines[0]!.orderLineId

          const draftDelivery = yield* Effect.flip(
            documents.recordDelivery({
              ...scope,
              orderId,
              warehouseId: warehouse!.id,
              deliveryDate: "2026-11-01",
              lines: [{ orderLineId, quantity: "1" }],
            }),
          )

          assert.instanceOf(draftDelivery, SalesOrderInvalidState)
          yield* sales.confirmOrder({
            ...scope,
            orderId,
            commandId: uuidv7(),
            correlationId: uuidv7(),
            idempotencyKey: `confirm-${orderId}`,
          })

          const foreignLine = yield* Effect.flip(
            documents.recordDelivery({
              ...scope,
              orderId,
              warehouseId: warehouse!.id,
              deliveryDate: "2026-11-01",
              lines: [{ orderLineId: uuidv7(), quantity: "1" }],
            }),
          )

          assert.instanceOf(foreignLine, OrderLineNotFound)

          const deliveryId = uuidv7()

          const delivered = yield* documents.recordDelivery({
            ...scope,
            deliveryId,
            orderId,
            warehouseId: warehouse!.id,
            deliveryDate: "2026-11-01",
            lines: [{ orderLineId, quantity: "2" }],
          })

          const replayed = yield* documents.recordDelivery({
            ...scope,
            deliveryId,
            orderId,
            warehouseId: warehouse!.id,
            deliveryDate: "2026-11-01",
            lines: [{ orderLineId, quantity: "2" }],
          })

          assert.strictEqual(replayed.number, delivered.number)

          const { number, lines } = yield* documents.getDelivery({ ...scope, deliveryId })
          assert.strictEqual(number, delivered.number)
          assert.deepStrictEqual(
            lines.map(({ orderId: of, quantity }) => [of, Number(quantity)]),
            [[orderId, 2]],
          )

          const missing = yield* Effect.flip(
            documents.getDelivery({ ...scope, deliveryId: uuidv7() }),
          )

          assert.strictEqual(missing._tag, "DeliveryNotFound")

          // The warehouse's courier hears of it once, whoever asked twice (ADR-0312).
          const told = yield* Effect.promise(
            () => client`select aggregate_id, legal_entity_id, payload from messaging.event_outbox
              where event_type = 'sales.delivery.shipped'`,
          )

          assert.deepStrictEqual(
            [...told],
            [
              {
                aggregate_id: deliveryId,
                legal_entity_id: delivered.legalEntityId,
                payload: { deliveryId, warehouseId: warehouse!.id, orderIds: [orderId] },
              },
            ],
          )

          const after = yield* documents.getFulfillment({ ...scope, orderId })
          assert.strictEqual(after.lines[0]!.delivered, "2")
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 180_000 },
)
