import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import { BillingCapabilities, BillingService } from "../../erp/modules/billing/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import {
  PartyCapabilities,
  PartyContactService,
  PartyService,
} from "../../erp/modules/party/mod.ts"
import { OrderToCashService } from "../../erp/modules/process/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities, TaxService } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities } from "../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const seller = person("seller")
const director = person("director")
const day = "2026-12-20"
const later = "2026-12-22"

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [BIL-MONTH-1] ADR-0200
it.effect.skipIf(databaseUrl === undefined)(
  "joins the deliveries of several orders in one invoice and charges each of them once",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...[
            AccountingCapabilities,
            BillingCapabilities,
            InventoryCapabilities,
            PartyCapabilities,
            ProductCapabilities,
            SalesCapabilities,
            SettlementCapabilities,
            TaxCapabilities,
            ApprovalCapabilities,
          ]
            .flatMap((owner) => Object.values(owner))
            .map((capability) => ({ userAccountId: seller.userAccountId, tenantId, capability })),
          {
            userAccountId: director.userAccountId,
            tenantId,
            capability: SalesCapabilities.creditLimitConfigure,
          },
        ]

        yield* Effect.gen(function* () {
          const scope = { principal: seller, tenantId }
          const sales = yield* SalesService
          const documents = yield* SalesDocumentService
          const process = yield* OrderToCashService
          const billing = yield* BillingService
          const inventory = yield* InventoryService
          const stock = yield* StockKeepingService
          const products = yield* ProductService
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const contacts = yield* PartyContactService
          const tax = yield* TaxService

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })
          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Pembeli" })
          yield* party.assignRole({ ...scope, partyId: buyer.id, role: "customer" })
          yield* contacts.addAddress({
            ...scope,
            partyId: buyer.id,
            purpose: "billing",
            primary: true,
            line1: "Jl. Retur 1",
            city: "Jakarta",
            countryCode: "ID",
          })

          const { id: partyRelationshipId } = yield* party.createRelationship({
            ...scope,
            partyId: buyer.id,
            legalEntityId,
            kind: "customer",
          })

          const customer = yield* documents.createPartyCustomer({
            ...scope,
            partyRelationshipId,
            email: "finance@pembeli.test",
          })

          const vat = yield* tax.createTaxCode({
            ...scope,
            code: "VAT11",
            name: "VAT 11%",
            rate: "11",
            direction: "sales",
          })

          const item = Effect.fnUntraced(function* (code: string) {
            const { id: productId } = yield* products.createProduct({
              ...scope,
              code,
              name: code,
              type: "stockable",
            })

            yield* stock.registerProductItem({
              ...scope,
              productId,
              tracking: "none",
            })
            yield* stock.receiveValued({
              ...scope,
              warehouseId: main.id,
              postingDate: day,
              source: { type: "inventory.opening_stock", id: uuidv7() },
              counterRole: "inventory_adjustment",
              lines: [
                {
                  itemId: productId,
                  quantity: "100",
                  unitCost: "6.00",
                },
              ],
            })

            return productId
          })

          const widget = yield* item("WIDGET")

          /** A confirmed order of one product at 10.00 with tax, and its only line. */
          const order = Effect.fnUntraced(function* (productId: string, quantity: string) {
            const { id: quotationId } = yield* documents.draftQuotation({
              ...scope,
              today: day,
              customerId: customer.id,
              validUntil: later,
              currency: "IDR",
              lines: [{ productId, quantity, listPrice: "10.00", taxCodeId: vat.id }],
            })

            yield* documents.sendQuotation({ ...scope, quotationId })
            yield* documents.acceptQuotation({ ...scope, today: day, quotationId })
            const { orderId } = yield* documents.convertQuotation({ ...scope, quotationId })
            yield* sales.confirmOrder({
              ...scope,
              orderId,
              commandId: uuidv7(),
              correlationId: uuidv7(),
              idempotencyKey: `confirm-${orderId}`,
            })
            const { lines } = yield* documents.getFulfillment({ ...scope, orderId })

            return { orderId, orderLineId: lines[0]!.orderLineId }
          })

          type Order = Effect.Success<ReturnType<typeof order>>

          const deliver = ({ orderId, orderLineId }: Order, quantity: string, deliveryDate = day) =>
            process
              .deliverOrder({
                ...scope,
                orderId,
                warehouseId: main.id,
                deliveryDate,
                lines: [{ orderLineId, quantity }],
              })
              .pipe(Effect.map(({ delivery }) => delivery.id))

          const invoice = ({ orderId }: Order) =>
            billing.invoiceSalesOrder({ ...scope, orderId, invoiceDate: later })

          const TERMS = { ...scope, customerId: customer.id, basis: "delivery" as const }
          yield* documents.setInvoicingTerms({ ...TERMS, cadence: "month" })

          const propose = (through: string, excludeDeliveryIds: ReadonlyArray<string> = []) =>
            billing.proposeCombinedInvoices({
              ...scope,
              legalEntityId,
              through,
              excludeDeliveryIds,
            })

          const post = (
            through: string,
            fingerprint: string,
            more: { readonly invoiceId?: string; readonly excludeDeliveryIds?: string[] } = {},
          ) =>
            billing.postCombinedInvoice({
              ...scope,
              legalEntityId,
              customerId: customer.id,
              through,
              fingerprint,
              invoiceDate: later,
              ...more,
            })

          const first = yield* order(widget, "10")
          const second = yield* order(widget, "5")
          const early = yield* deliver(first, "4")
          const late = yield* deliver(first, "6", later)
          const other = yield* deliver(second, "5")

          // ---- What is delivered after the cutoff or kept off is listed, never lost.
          const upToDay = yield* propose(day, [other])
          assert.deepStrictEqual(
            [
              upToDay.proposals.map(({ subtotal, lines }) => [
                subtotal,
                lines.map((row) => [row.deliveryId, row.quantity]),
              ]),
              upToDay.leftOut
                .map((row) => [row.deliveryId, row.quantity, row.reason])
                .toSorted(([, left], [, right]) => String(left).localeCompare(String(right))),
            ],
            [
              [["40.00", [[early, "4"]]]],
              [
                [other, "5", "excluded"],
                [late, "6", "after_cutoff"],
              ],
            ],
          )
          assert.deepStrictEqual(yield* propose(day, [other]), upToDay)

          // ---- One invoice for two orders, posted as it was shown.
          const shown = (yield* propose(day)).proposals[0]!
          assert.deepStrictEqual([shown.subtotal, shown.lines.length], ["90.00", 2])
          assert.strictEqual(
            yield* refusal(post(day, upToDay.proposals[0]!.fingerprint)),
            "CombinedInvoiceChanged",
          )

          const invoiceId = uuidv7()
          const joined = yield* post(day, shown.fingerprint, { invoiceId })
          assert.deepStrictEqual(
            [joined.total, joined.sourceType, joined.sourceId],
            ["99.90", "sales.customer", customer.id],
          )
          assert.deepStrictEqual(
            joined.lines.map((row) => [row.orderId, row.deliveryId, row.quantity]).toSorted(),
            [
              [first.orderId, early, "4"],
              [second.orderId, other, "5"],
            ].toSorted(),
          )
          // The same command returns the same invoice; the same proposal is not due twice.
          assert.deepStrictEqual(yield* post(day, shown.fingerprint, { invoiceId }), joined)
          assert.strictEqual(yield* refusal(post(day, shown.fingerprint)), "CombinedInvoiceChanged")
          assert.deepStrictEqual((yield* propose(day)).proposals, [])
          assert.strictEqual(yield* refusal(invoice(second)), "NothingToInvoice")

          // ---- Whoever reads by order finds the invoice that charges it.
          for (const { orderId } of [first, second]) {
            assert.deepStrictEqual(
              (yield* billing.listDocuments({ ...scope, legalEntityId, sourceId: orderId })).map(
                ({ id }) => id,
              ),
              [invoiceId],
            )
          }

          const standing = documents.getCreditStanding({ ...scope, customerId: customer.id })
          assert.deepStrictEqual(
            yield* standing.pipe(
              Effect.map((row) => [row.receivableBalance, row.confirmedNotInvoiced]),
            ),
            ["99.90", "60.00"],
          )

          // ---- An invoice for the order alone and one for the month charge each unit once.
          assert.strictEqual((yield* invoice(first)).total, "66.60")
          assert.deepStrictEqual((yield* propose(later)).proposals, [])

          // ---- A return credits the joined invoice, and nothing becomes due again.
          const back = yield* documents.requestReturn({
            ...scope,
            deliveryId: other,
            origin: "customer",
            requestedOn: later,
            reason: "Tidak sesuai",
            lines: [
              {
                orderLineId: second.orderLineId,
                quantity: "2",
                goodsBack: false,
                resolution: "credit",
              },
            ],
          })

          const [note] = yield* billing.creditReturn({
            ...scope,
            returnId: back.id,
            creditDate: later,
          })

          assert.deepStrictEqual([note?.total, note?.creditedInvoiceId], ["22.20", invoiceId])
          assert.deepStrictEqual(yield* propose(later), { proposals: [], leftOut: [] })
          assert.strictEqual((yield* standing).confirmedNotInvoiced, "0.00")

          // ---- An order invoiced on proof waits for it, and the proposal says so.
          yield* documents.setInvoicingTerms({ ...TERMS, basis: "proof", cadence: "month" })
          const third = yield* order(widget, "3")
          const unproven = yield* deliver(third, "3")
          assert.deepStrictEqual(
            (yield* propose(later)).leftOut.map((row) => [row.deliveryId, row.reason]),
            [[unproven, "not_proven"]],
          )

          // ---- Without the monthly cadence the customer is proposed only when asked for.
          yield* documents.recordDeliveryProof({
            ...scope,
            deliveryId: unproven,
            receivedOn: day,
            receivedBy: "Ibu Sari",
            evidence: "Surat jalan bertanda tangan",
            differences: [],
          })
          yield* documents.setInvoicingTerms({ ...TERMS, cadence: "order" })
          assert.deepStrictEqual((yield* propose(later)).proposals, [])
          assert.deepStrictEqual(
            (yield* billing.proposeCombinedInvoices({
              ...scope,
              legalEntityId,
              customerId: customer.id,
              through: later,
            })).proposals.map(({ subtotal }) => subtotal),
            ["30.00"],
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  180_000,
)
