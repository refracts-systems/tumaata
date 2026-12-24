import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  AccountingCapabilities,
  AccountingService,
  GeneralLedgerService,
} from "../../erp/modules/accounting/mod.ts"
import { BillingCapabilities, BillingService } from "../../erp/modules/billing/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  makeStockConditionService,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import { OrderToCashService, ProcessLive } from "../../erp/modules/process/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { SettlementCapabilities, SettlementService } from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import {
  AuthorizationCapabilities,
  AuthorizationDenied,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { addFixtureBillingAddress, seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const day = "2026-03-10"

const staff = [
  "sales",
  "sales_manager",
  "buyer",
  "purchasing_manager",
  "warehouse_staff",
  "warehouse_manager",
  "receivables",
  "payables",
  "accountant",
  "finance_manager",
  "director",
] as const

// ADR-0199 decision 8: a template is only useful when its holder can do the work it is named after.
it.effect.skipIf(databaseUrl === undefined)(
  "lets a trading company work with the shipped templates and nothing else",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, templates, tenantId, people, allow, as } =
          yield* accessFixture(client, ["admin", ...staff])

        const admin = as(people.admin)

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleRead,
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          ...Object.values(AccountingCapabilities),
          ...Object.values(BillingCapabilities),
          ...Object.values(InventoryCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(ProcurementCapabilities),
          ...Object.values(ProductCapabilities),
          ...Object.values(SalesCapabilities),
          ...Object.values(SettlementCapabilities),
          ...Object.values(TaxCapabilities),
        ])

        yield* Effect.gen(function* () {
          const accounting = yield* AccountingService
          const billing = yield* BillingService
          const conditions = yield* makeStockConditionService
          const inventory = yield* InventoryService
          const ledger = yield* GeneralLedgerService
          const orderToCash = yield* OrderToCashService
          const party = yield* PartyService
          const procurement = yield* ProcurementService
          const products = yield* ProductService
          const purchasing = yield* PurchaseDocumentService
          const sales = yield* SalesService
          const selling = yield* SalesDocumentService
          const settlement = yield* SettlementService
          const stock = yield* StockKeepingService

          // ---- What an administrator sets up once.
          const { legalEntityId } = yield* Effect.promise(() =>
            seedLegalEntity(client, tenantId, "PT Contoh"),
          )

          const legal = { ...admin, legalEntityId }

          const roleOf = (template: string) =>
            templates.copy({ ...admin, template, name: template })

          type Holder = Omit<Parameters<typeof roles.grant>[0], "principal" | "tenantId" | "reason">

          const give = (holder: Holder) => roles.grant({ ...admin, ...holder, reason: "Jabatan" })
          const shared = yield* roleOf("shared_records")

          const accounts = yield* ledger.applyChartTemplate({
            ...legal,
            template: "neutral_trading",
          })

          const period = yield* accounting.openPeriod({
            ...legal,
            startsOn: "2026-01-01",
            endsOn: "2026-12-31",
          })

          const past = yield* accounting.openPeriod({
            ...legal,
            startsOn: "2025-01-01",
            endsOn: "2025-12-31",
          })

          const warehouse = yield* inventory.createWarehouse({ ...legal, name: "Gudang" })
          const second = yield* inventory.createWarehouse({ ...legal, name: "Toko" })
          const other = yield* inventory.createWarehouse({ ...legal, name: "Gudang lain" })

          // ---- Everybody reads the shared records, and does their work in their own place only.
          for (const template of staff) {
            const { id: roleId } = yield* roleOf(template)
            const userAccountId = people[template]
            yield* give({ roleId: shared.id, userAccountId })

            const places = template.startsWith("warehouse")
              ? [{ warehouseId: warehouse.id }, { warehouseId: second.id }]
              : [{ legalEntityId }]

            for (const place of places) yield* give({ roleId, userAccountId, ...place })
          }

          const documents = yield* roleOf("warehouse_documents")
          yield* give({
            roleId: documents.id,
            userAccountId: people.warehouse_staff,
            legalEntityId,
          })

          const widget = yield* products.createProduct({
            ...admin,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...admin, productId: widget.id })

          const relationshipOf = Effect.fnUntraced(function* (kind: "customer" | "supplier") {
            const { id: partyId } = yield* party.create({
              ...admin,
              kind: "organization",
              name: kind,
            })

            yield* party.assignRole({ ...admin, partyId, role: kind })
            const { id } = yield* party.createRelationship({ ...legal, partyId, kind })

            return { id, partyId }
          })

          const buyer = yield* relationshipOf("customer")
          const vendor = yield* relationshipOf("supplier")
          yield* addFixtureBillingAddress(admin, buyer.partyId)

          // ---- Managers make the accounts that the others work with.
          const customer = yield* selling.createPartyCustomer({
            ...as(people.sales_manager),
            partyRelationshipId: buyer.id,
            email: "beli@contoh.test",
          })

          const supplier = yield* procurement.createSupplierAccount({
            ...as(people.purchasing_manager),
            supplierRelationshipId: vendor.id,
          })

          yield* purchasing.setSupplierPrice({
            ...as(people.purchasing_manager),
            supplierAccountId: supplier.id,
            productId: widget.id,
            currency: "IDR",
            unitPrice: "6.00",
          })

          // ---- Buy, receive, and pay the supplier.
          const buying = as(people.buyer)

          const { purchaseOrderId } = yield* purchasing.draftPurchaseOrder({
            ...buying,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ productId: widget.id, quantity: "20", unitPrice: "6.00", taxCodeId: null }],
          })

          const released = yield* purchasing.releasePurchaseOrder({
            ...buying,
            purchaseOrderId,
            idempotencyKey: purchaseOrderId,
          })

          const { purchaseOrderLineId } = released.lines[0]!
          const receivingStaff = as(people.warehouse_staff)

          const receive = (warehouseId: string) =>
            purchasing.receiveValued({
              ...receivingStaff,
              purchaseOrderId,
              warehouseId,
              receiptDate: day,
              lines: [{ purchaseOrderLineId, quantity: "20" }],
            })

          // The person may read the order, but only their own warehouses take its goods.
          assert.instanceOf(yield* Effect.flip(receive(other.id)), AuthorizationDenied)
          yield* receive(warehouse.id)

          yield* purchasing.returnToSupplier({
            ...buying,
            returnId: uuidv7(),
            purchaseOrderId,
            warehouseId: warehouse.id,
            returnDate: day,
            lines: [{ purchaseOrderLineId, quantity: "1" }],
          })

          const paying = as(people.payables)

          const bill = yield* billing.billPurchaseOrder({
            ...paying,
            billId: uuidv7(),
            purchaseOrderId,
            supplierReference: "INV-1",
            billDate: day,
            lines: [{ purchaseOrderLineId, quantity: "19", unitPrice: "6.00" }],
          })

          yield* settlement.makePayment({
            ...paying,
            legalEntityId,
            partyId: vendor.partyId,
            paymentDate: day,
            amount: bill.total,
            allocations: [{ invoiceId: bill.id, amount: bill.total }],
          })

          // ---- Sell, deliver, invoice, and collect.
          const vending = as(people.sales)

          const quotation = yield* selling.draftQuotation({
            ...vending,
            customerId: customer.id,
            today: day,
            validUntil: "2026-12-31",
            currency: "IDR",
            lines: [{ productId: widget.id, quantity: "4", listPrice: "10.00", taxCodeId: null }],
          })

          const quotationId = quotation.id
          yield* selling.sendQuotation({ ...vending, quotationId })
          yield* selling.acceptQuotation({ ...vending, quotationId, today: day })
          const { orderId } = yield* selling.convertQuotation({ ...vending, quotationId })

          yield* sales.confirmOrder({
            ...vending,
            orderId,
            commandId: orderId,
            correlationId: orderId,
            causationId: null,
            idempotencyKey: orderId,
          })

          const { lines } = yield* selling.getFulfillment({ ...receivingStaff, orderId })

          const deliver = (warehouseId: string) =>
            orderToCash.deliverOrder({
              ...receivingStaff,
              orderId,
              warehouseId,
              deliveryDate: day,
              lines: [{ orderLineId: lines[0]!.orderLineId, quantity: "4" }],
            })

          assert.instanceOf(yield* Effect.flip(deliver(other.id)), AuthorizationDenied)
          yield* deliver(warehouse.id)

          const collecting = as(people.receivables)

          const invoice = yield* billing.invoiceSalesOrder({
            ...collecting,
            orderId,
            invoiceDate: day,
          })

          yield* settlement.receivePayment({
            ...collecting,
            legalEntityId,
            partyId: buyer.partyId,
            paymentDate: day,
            amount: "30.00",
            allocations: [{ invoiceId: invoice.id, amount: "30.00" }],
          })

          yield* billing.creditInvoice({
            ...collecting,
            invoiceId: invoice.id,
            creditDate: day,
            lines: [{ invoiceLineId: invoice.lines[0]!.id, quantity: "1" }],
          })

          // ---- Count, hold, and correct stock, and move it between warehouses.
          yield* stock.countStock({
            ...receivingStaff,
            countId: uuidv7(),
            warehouseId: warehouse.id,
            postingDate: day,
            lines: [{ itemId: widget.id, countedQuantity: "14" }],
          })

          const keeping = as(people.warehouse_manager)

          const condition = (scope: typeof admin, from: "available" | "blocked") =>
            conditions.change({
              ...scope,
              changeId: uuidv7(),
              warehouseId: warehouse.id,
              itemId: widget.id,
              from,
              to: from === "available" ? "blocked" : "available",
              quantity: "1",
              reason: "Kemasan rusak",
            })

          yield* condition(receivingStaff, "available")
          yield* condition(keeping, "blocked")

          yield* inventory.adjustStock({
            ...keeping,
            warehouseId: warehouse.id,
            itemId: widget.id,
            adjustment: "-1",
            unitOfMeasure: "EA",
            reason: "Pecah",
            commandId: uuidv7(),
            correlationId: uuidv7(),
            idempotencyKey: uuidv7(),
          })

          const { id: transferId } = yield* inventory.createTransfer({
            ...receivingStaff,
            sourceWarehouseId: warehouse.id,
            destinationWarehouseId: second.id,
            lines: [{ itemId: widget.id, quantity: "2" }],
          })

          yield* inventory.confirmTransfer({ ...keeping, transferId })
          yield* inventory.completeTransfer({ ...keeping, transferId })

          // ---- Keep the books and look at them.
          const accountOf = (index: number) => accounts[index]!.id

          yield* ledger.postManualEntry({
            ...as(people.accountant),
            legalEntityId,
            postingDate: day,
            reference: "MEMO-1",
            lines: [
              { accountId: accountOf(0), debit: "5.00", credit: "0.00" },
              { accountId: accountOf(1), debit: "0.00", credit: "5.00" },
            ],
          })

          yield* accounting.closePeriod({
            ...as(people.finance_manager),
            legalEntityId,
            periodId: past.id,
          })
          assert.notStrictEqual(period.id, past.id)

          for (const reader of [people.accountant, people.finance_manager, people.director]) {
            const balance = yield* ledger.trialBalance({ ...as(reader), legalEntityId, to: day })
            assert.isAbove(balance.rows.length, 0)
          }
        }).pipe(
          Effect.provide(
            ProcessLive.pipe(Layer.provideMerge(erpChainLayers(client, [], authorization))),
          ),
        )
      }),
    ),
  { timeout: 300_000 },
)
