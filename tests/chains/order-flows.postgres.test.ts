import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as TestClock from "effect/testing/TestClock"

import {
  AccountingCapabilities,
  AccountingService,
  GeneralLedgerService,
} from "../../erp/modules/accounting/mod.ts"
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
import {
  OrderToCashService,
  ProcessCapabilities,
  ProcessLive,
  ProcessService,
} from "../../erp/modules/process/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { SalesCapabilities, SalesDocumentService } from "../../erp/modules/sales/mod.ts"
import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { SituationsCapabilities } from "../../erp/modules/situations/mod.ts"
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
const day = "2026-12-20"
const later = "2026-12-22"

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// ADR-0033, ADR-0101
it.effect.skipIf(databaseUrl === undefined)(
  "does not deliver an order whose revenue its confirmation already posted",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          AccountingCapabilities,
          BillingCapabilities,
          InventoryCapabilities,
          PartyCapabilities,
          ProductCapabilities,
          SalesCapabilities,
          SettlementCapabilities,
          SituationsCapabilities,
          TaxCapabilities,
          ApprovalCapabilities,
          ProcessCapabilities,
        ]
          .flatMap((owner) => Object.values(owner))
          .map((capability) => ({ userAccountId: seller.userAccountId, tenantId, capability }))

        yield* Effect.gen(function* () {
          const scope = { principal: seller, tenantId }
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
            const { lines } = yield* documents.getFulfillment({ ...scope, orderId })

            return { orderId, orderLineId: lines[0]!.orderLineId }
          })

          const { orderId, orderLineId } = yield* order(widget, "10")

          const accounts = yield* Effect.promise(
            () => client<{ id: string; role: string }[]>`
            select account_id as id, role from accounting.posting_rules
            where legal_entity_id = ${legalEntityId} and role in ('receivable', 'revenue')
          `,
          )

          yield* (yield* AccountingService).configureRevenuePosting({
            ...scope,
            legalEntityId,
            receivableAccountId: accounts.find(({ role }) => role === "receivable")!.id,
            revenueAccountId: accounts.find(({ role }) => role === "revenue")!.id,
          })
          yield* TestClock.setTime(Date.parse(`${day}T05:00:00Z`))
          const lifecycle = yield* ProcessService
          yield* lifecycle.confirmOrder({
            ...scope,
            orderId,
            legalEntityId,
            warehouseId: main.id,
            commandId: uuidv7(),
            correlationId: uuidv7(),
            causationId: uuidv7(),
            idempotencyKey: `process-${orderId}`,
          })

          assert.strictEqual(
            yield* refusal(
              process
                .deliverOrder({
                  ...scope,
                  orderId,
                  warehouseId: main.id,
                  deliveryDate: day,
                  lines: [{ orderLineId, quantity: "10" }],
                })
                .pipe(
                  Effect.andThen(
                    billing.invoiceSalesOrder({ ...scope, orderId, invoiceDate: day }),
                  ),
                ),
            ),
            "OrderRevenueAlreadyPosted",
          )

          const posted = yield* Effect.promise(
            () => client<{ revenue: string }[]>`
              select sum(line.credit - line.debit)::text as revenue
              from accounting.journal_lines line
              join accounting.accounts account on account.id = line.account_id
              where line.tenant_id = ${tenantId} and account.type = 'revenue'
            `,
          )

          assert.strictEqual(posted[0]?.revenue, "100.00")
          assert.deepStrictEqual(
            (yield* documents.getFulfillment({ ...scope, orderId })).lines.map(
              ({ delivered }) => delivered,
            ),
            ["0"],
          )
        }).pipe(
          Effect.provide(ProcessLive.pipe(Layer.provideMerge(erpChainLayers(client, grants)))),
        )
      }),
    ),
  180_000,
)
