import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"

import { uuidv7 } from "../../framework/foundation/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import { BillingCapabilities, BillingService } from "../../erp/modules/billing/mod.ts"
import { InsightsService } from "../../erp/modules/insights/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../../erp/modules/inventory/mod.ts"
import { OrgUnitService, PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities, TaxService } from "../../erp/modules/tax/mod.ts"
import {
  addFixtureBillingAddress,
  seedErpFixture,
  seedLegalEntity,
} from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "ic-user", sessionId: "ic-session" }
const billingReader = { userAccountId: "ic-billing", sessionId: "ic-billing-session" }
const treeReader = { userAccountId: "ic-tree", sessionId: "ic-tree-session" }

// ADR-0139: a group read eliminates what two legal entities of the unit recorded with each other.
it.effect.skipIf(databaseUrl === undefined)(
  "eliminates intercompany sales, receivables, and payables in a group read",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const seller = yield* seedErpFixture(client)
        const { tenantId } = seller
        const buyer = yield* Effect.promise(() => seedLegalEntity(client, tenantId, "Subsidiary"))

        const warehouses = yield* Effect.promise(async () => {
          await client`
            insert into accounting.accounting_periods (tenant_id, legal_entity_id, starts_on, ends_on)
            values (${tenantId}, ${buyer.legalEntityId}, '2026-01-01', '2026-12-31')
          `

          return client<{ id: string; legal_entity_id: string }[]>`
            insert into inventory.warehouses (tenant_id, legal_entity_id, name)
            values (${tenantId}, ${seller.legalEntityId}, 'Seller'),
              (${tenantId}, ${buyer.legalEntityId}, 'Buyer')
            returning id, legal_entity_id
          `
        })

        const warehouseOf = (legalEntityId: string) =>
          warehouses.find((row) => row.legal_entity_id === legalEntityId)!.id

        const grant = (userAccountId: string, capabilities: ReadonlyArray<string>) =>
          capabilities.map((capability) => ({ userAccountId, tenantId, capability }))

        const tree = [PartyCapabilities.partyRead, AccountingCapabilities.legalEntityRead]

        const grants = [
          ...grant(principal.userAccountId, [
            ...Object.values(AccountingCapabilities),
            ...Object.values(BillingCapabilities),
            ...Object.values(InventoryCapabilities),
            ...Object.values(PartyCapabilities),
            ...Object.values(ProcurementCapabilities),
            ...Object.values(ProductCapabilities),
            ...Object.values(SalesCapabilities),
            ...Object.values(SettlementCapabilities),
            ...Object.values(TaxCapabilities),
          ]),
          ...grant(billingReader.userAccountId, [...tree, BillingCapabilities.documentRead]),
          ...grant(treeReader.userAccountId, tree),
        ]

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const tax = yield* TaxService
          const salesDocuments = yield* SalesDocumentService
          const sales = yield* SalesService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const billing = yield* BillingService
          const units = yield* OrgUnitService
          const insights = yield* InsightsService
          const scope = { principal, tenantId }

          yield* TestClock.setTime(Date.parse("2026-10-01T03:00:00.000Z"))

          // ---- The group holds both entities; the unit under it only the buyer.
          const group = yield* units.create({ ...scope, kind: "group", name: "G", currency: "IDR" })

          const unit = yield* units.create({
            ...scope,
            kind: "business_unit",
            name: "U",
            parentId: group.id,
          })

          for (const [legalEntityId, unitId] of [
            [seller.legalEntityId, group.id],
            [buyer.legalEntityId, unit.id],
          ] as const) {
            yield* units.assignLegalEntity({ ...scope, legalEntityId, unitId })
            yield* ledger.applyChartTemplate({
              ...scope,
              legalEntityId,
              template: "neutral_trading",
            })
          }

          // ---- Masters: a product without tax, so both sides record the same total.
          const widget = yield* products.createProduct({
            ...scope,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...scope, productId: widget.id })

          for (const direction of ["sales", "purchase"] as const) {
            const taxCode = yield* tax.createTaxCode({
              ...scope,
              code: `${direction}0`,
              name: direction,
              rate: "0",
              direction,
            })

            yield* tax.setProductTaxDefault({
              ...scope,
              productId: widget.id,
              direction,
              taxCodeId: taxCode.id,
            })
          }

          const outsider = yield* party.create({
            ...scope,
            kind: "organization",
            // The same name as the buyer: a name never makes a party intercompany.
            name: "Subsidiary",
          })

          const customerOf = Effect.fn("Test.customerOf")(function* (partyId: string) {
            yield* addFixtureBillingAddress(scope, partyId)
            yield* party.assignRole({ ...scope, partyId, role: "customer" })

            const relationship = yield* party.createRelationship({
              ...scope,
              partyId,
              legalEntityId: seller.legalEntityId,
              kind: "customer",
            })

            return yield* salesDocuments.createPartyCustomer({
              ...scope,
              partyRelationshipId: relationship.id,
              email: `${partyId}@buyer.test`,
            })
          })

          // The buyer is a customer, and the seller a supplier, as the parties they already are.
          const intercompanyCustomer = yield* customerOf(buyer.organizationId)
          const outsideCustomer = yield* customerOf(outsider.id)

          yield* party.assignRole({ ...scope, partyId: seller.organizationId, role: "supplier" })

          const supplierRelationship = yield* party.createRelationship({
            ...scope,
            partyId: seller.organizationId,
            legalEntityId: buyer.legalEntityId,
            kind: "supplier",
          })

          const supplier = yield* procurement.createSupplierAccount({
            ...scope,
            supplierRelationshipId: supplierRelationship.id,
          })

          yield* purchasing.setSupplierPrice({
            ...scope,
            supplierAccountId: supplier.id,
            productId: widget.id,
            currency: "IDR",
            unitPrice: "10.00",
          })

          const sell = Effect.fn("Test.sell")(function* (
            customerId: string,
            quantity: string,
            day: string,
          ) {
            yield* TestClock.setTime(Date.parse(`${day}T03:00:00.000Z`))

            const order = yield* sales.createOrder({
              ...scope,
              customerId,
              currency: "IDR",
              lines: [{ itemId: widget.id, quantity, unitPrice: "10.00" }],
            })

            yield* sales.confirmOrder({
              ...scope,
              orderId: order.id,
              commandId: uuidv7(),
              correlationId: uuidv7(),
              idempotencyKey: `confirm-${order.id}`,
            })

            const { lines } = yield* salesDocuments.getFulfillment({ ...scope, orderId: order.id })

            yield* salesDocuments.recordDelivery({
              ...scope,
              orderId: order.id,
              warehouseId: warehouseOf(seller.legalEntityId),
              deliveryDate: day,
              lines: [{ orderLineId: lines[0]!.orderLineId, quantity }],
            })

            return yield* billing.invoiceSalesOrder({
              ...scope,
              orderId: order.id,
              invoiceDate: day,
            })
          })

          const buy = Effect.fn("Test.buy")(function* (quantity: string, day: string) {
            const drafted = yield* purchasing.draftPurchaseOrder({
              ...scope,
              supplierAccountId: supplier.id,
              currency: "IDR",
              lines: [{ productId: widget.id, quantity }],
            })

            const released = yield* purchasing.releasePurchaseOrder({
              ...scope,
              purchaseOrderId: drafted.purchaseOrderId,
              idempotencyKey: `release-${drafted.purchaseOrderId}`,
            })

            const purchaseOrderLineId = released.lines[0]!.purchaseOrderLineId

            yield* purchasing.receiveValued({
              ...scope,
              purchaseOrderId: drafted.purchaseOrderId,
              warehouseId: warehouseOf(buyer.legalEntityId),
              receiptDate: day,
              lines: [{ purchaseOrderLineId, quantity }],
            })

            yield* billing.billPurchaseOrder({
              ...scope,
              purchaseOrderId: drafted.purchaseOrderId,
              billDate: day,
              supplierReference: `S-${day}`,
              lines: [{ purchaseOrderLineId, quantity, unitPrice: "10.00" }],
            })
          })

          // ---- October: both sides record the same 4; the seller also sells 2 outside the group.
          yield* sell(intercompanyCustomer.id, "4", "2026-10-06")
          yield* buy("4", "2026-10-06")
          yield* sell(outsideCustomer.id, "2", "2026-10-07")

          const pair = { sellerId: seller.legalEntityId, buyerId: buyer.legalEntityId }

          const october = yield* insights.groupKpis({
            ...scope,
            unitId: group.id,
            period: "2026-10",
          })

          assert.deepStrictEqual(october.intercompany, [
            {
              kind: "trade",
              previous: false,
              ...pair,
              sellerAmount: "40.00",
              buyerAmount: "40.00",
              eliminated: "40.00",
              difference: "0.00",
            },
            {
              kind: "overdue",
              previous: false,
              ...pair,
              sellerAmount: "40.00",
              buyerAmount: "40.00",
              eliminated: "40.00",
              difference: "0.00",
            },
          ])

          // The combined total stays beside the consolidated one.
          const figures = (read: typeof october, suffix = "") =>
            ["netSales", "receivableOverdue", "payableOverdue"].map((key) => [
              read.totals[`${key}${suffix}`],
              read.consolidated[`${key}${suffix}`],
              read.intercompanyEliminated[`${key}${suffix}`],
            ])

          assert.deepStrictEqual(figures(october), [
            ["60.00", "20.00", true],
            ["60.00", "20.00", true],
            ["40.00", "0.00", true],
          ])

          // Cash is never eliminated, and the read says so.
          assert.strictEqual(october.consolidated["cash"], october.totals["cash"])
          assert.isFalse(october.intercompanyEliminated["cash"])

          // ---- November: the seller invoices 3, the buyer has billed only 1 of them.
          yield* sell(intercompanyCustomer.id, "3", "2026-11-04")
          yield* buy("1", "2026-11-04")

          const november = yield* insights.groupKpis({
            ...scope,
            unitId: group.id,
            period: "2026-11",
          })

          assert.deepStrictEqual(
            november.intercompany
              .filter((line) => !line.previous)
              .map((line) => [
                line.sellerAmount,
                line.buyerAmount,
                line.eliminated,
                line.difference,
              ]),
            [
              ["30.00", "10.00", "10.00", "20.00"],
              ["70.00", "50.00", "50.00", "20.00"],
            ],
          )

          assert.deepStrictEqual(figures(november), [
            ["30.00", "20.00", true],
            ["90.00", "40.00", true],
            ["50.00", "0.00", true],
          ])

          // The month before is eliminated the same way.
          assert.deepStrictEqual(figures(november, "Previous"), figures(october))

          // ---- A unit that holds only one side eliminates nothing.
          const alone = yield* insights.groupKpis({ ...scope, unitId: unit.id, period: "2026-11" })
          assert.deepStrictEqual(alone.intercompany, [])
          assert.deepStrictEqual(alone.consolidated, alone.totals)
          assert.strictEqual(alone.consolidated["payableOverdue"], "50.00")

          // ---- A caller who may not read Settlement gets sales eliminated and the rest marked.
          const partial = yield* insights.groupKpis({
            principal: billingReader,
            tenantId,
            unitId: group.id,
            period: "2026-10",
          })

          assert.deepStrictEqual(figures(partial), [
            ["60.00", "20.00", true],
            ["0.00", "0.00", false],
            ["0.00", "0.00", false],
          ])
          assert.deepStrictEqual(
            partial.intercompany.map((line) => line.kind),
            ["trade"],
          )

          // ---- A caller denied by every owner still gets a valid read, with every entity marked.
          const blind = yield* insights.groupKpis({
            principal: treeReader,
            tenantId,
            unitId: group.id,
            period: "2026-10",
          })

          assert.strictEqual(blind.from, "2026-10-01")
          assert.deepStrictEqual(
            blind.entities.map((entity) => entity.status),
            ["denied", "denied"],
          )
          assert.deepStrictEqual(blind.intercompany, [])
          assert.isFalse(blind.intercompanyEliminated["netSales"])
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 300_000 },
)
