import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"

import { uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  ApprovalCapabilities,
  ApprovalService,
} from "../../../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { addFixtureBillingAddress, seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { AccountingCapabilities, GeneralLedgerService } from "../../accounting/mod.ts"
import { BillingCapabilities, BillingService } from "../../billing/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../../inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../party/mod.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../procurement/mod.ts"
import { SalesCapabilities, SalesDocumentService, SalesService } from "../../sales/mod.ts"
import { SettlementCapabilities, SettlementService } from "../../settlement/mod.ts"
import { TaxCapabilities } from "../../tax/mod.ts"
import { DocumentsService } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const admin = person("references-admin")
const biller = person("references-biller")
const approver = person("references-approver")
const nobody = person("references-nobody")

it.effect.skipIf(databaseUrl === undefined)(
  "names the documents that work points at, within the caller's tenant and reads",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const other = yield* seedErpFixture(client)

        const [warehouse] = yield* Effect.promise(
          () => client<{ id: string }[]>`
            insert into inventory.warehouses (tenant_id, legal_entity_id, name)
            values (${tenantId}, ${legalEntityId}, 'Main') returning id
          `,
        )

        const everything = [
          AccountingCapabilities,
          ApprovalCapabilities,
          BillingCapabilities,
          InventoryCapabilities,
          PartyCapabilities,
          ProcurementCapabilities,
          ProductCapabilities,
          SalesCapabilities,
          SettlementCapabilities,
          TaxCapabilities,
        ].flatMap((capabilities) => Object.values(capabilities))

        const grant = (who: typeof admin, tenant: string, capabilities: ReadonlyArray<string>) =>
          capabilities.map((capability) => ({
            userAccountId: who.userAccountId,
            tenantId: tenant,
            capability,
          }))

        const grants = [
          ...grant(admin, tenantId, everything),
          ...grant(admin, other.tenantId, everything),
          // Reads billing documents, but neither parties nor the accounting configuration.
          ...grant(biller, tenantId, [BillingCapabilities.documentRead]),
          // Sees approval requests, but not the purchase orders they are about.
          ...grant(approver, tenantId, [ApprovalCapabilities.requestRead]),
        ]

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService
          const billing = yield* BillingService
          const documents = yield* DocumentsService
          const party = yield* PartyService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const sales = yield* SalesService
          const salesDocuments = yield* SalesDocumentService
          const settlement = yield* SettlementService
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const scope = { principal: admin, tenantId }

          const read = (
            references: ReadonlyArray<{ readonly type: string; readonly id: string }>,
            as: { readonly principal: typeof admin; readonly tenantId: string } = scope,
          ) => documents.references({ ...as, references })

          yield* TestClock.setTime(Date.parse("2026-10-01T03:00:00.000Z"))

          yield* (yield* GeneralLedgerService).applyChartTemplate({
            ...scope,
            legalEntityId,
            template: "neutral_trading",
          })

          const widget = yield* products.createProduct({
            ...scope,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...scope, productId: widget.id })

          const partner = (name: string, kind: "customer" | "supplier") =>
            Effect.gen(function* () {
              const created = yield* party.create({ ...scope, kind: "organization", name })

              yield* party.assignRole({ ...scope, partyId: created.id, role: kind })

              const relationship = yield* party.createRelationship({
                ...scope,
                partyId: created.id,
                legalEntityId,
                kind,
              })

              return { partyId: created.id, relationshipId: relationship.id }
            })

          const buyer = yield* partner("PT Pembeli", "customer")
          const vendor = yield* partner("PT Pemasok", "supplier")

          yield* addFixtureBillingAddress(scope, buyer.partyId)

          // ---- A draft purchase order waiting for approval has no number and no legal entity of
          // its own yet, and still shows its supplier and a currency.
          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...scope,
            subjectType: "procurement.purchase_order",
            threshold: "10.00",
            approverCapability: ProcurementCapabilities.purchaseOrderApprove,
          })

          const supplier = yield* procurement.createSupplierAccount({
            ...scope,
            supplierRelationshipId: vendor.relationshipId,
          })

          yield* purchasing.setSupplierPrice({
            ...scope,
            supplierAccountId: supplier.id,
            productId: widget.id,
            currency: "IDR",
            unitPrice: "6.00",
          })

          const drafted = yield* purchasing.draftPurchaseOrder({
            ...scope,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ productId: widget.id, quantity: "5" }],
          })

          const waiting = {
            type: "procurement.purchase_order" as const,
            id: drafted.purchaseOrderId,
            number: null,
            state: "draft",
            legalEntityId,
            partyId: vendor.partyId,
            partyName: "PT Pemasok",
            party: "shown" as const,
            amount: "30.00",
            currency: "IDR",
            date: null,
          }

          const request = { type: "approvals.request", id: drafted.approval!.id }

          // The request stands for its purchase order; asking twice answers twice, in order.
          assert.deepStrictEqual(
            yield* read([
              request,
              { type: "procurement.purchase_order", id: drafted.purchaseOrderId },
              request,
            ]),
            [
              { ...request, access: "shown", document: waiting },
              {
                type: "procurement.purchase_order",
                id: drafted.purchaseOrderId,
                access: "shown",
                document: waiting,
              },
              { ...request, access: "shown", document: waiting },
            ],
          )

          // Seeing the request is not seeing the order; not seeing requests hides both.
          for (const principal of [approver, nobody]) {
            assert.deepStrictEqual(yield* read([request], { principal, tenantId }), [
              { ...request, access: "denied", document: null },
            ])
          }

          // ---- The sales side: order, delivery, invoice, and payment.
          const customer = yield* salesDocuments.createPartyCustomer({
            ...scope,
            partyRelationshipId: buyer.relationshipId,
            email: "buyer@pembeli.test",
          })

          const order = yield* sales.createOrder({
            ...scope,
            customerId: customer.id,
            currency: "IDR",
            lines: [{ itemId: widget.id, quantity: "10", unitPrice: "10.00" }],
          })

          const confirmed = yield* sales.confirmOrder({
            ...scope,
            orderId: order.id,
            commandId: uuidv7(),
            correlationId: uuidv7(),
            idempotencyKey: `confirm-${order.id}`,
          })

          const line = (yield* salesDocuments.getFulfillment({ ...scope, orderId: order.id }))
            .lines[0]!

          const delivery = yield* salesDocuments.recordDelivery({
            ...scope,
            orderId: order.id,
            warehouseId: warehouse!.id,
            deliveryDate: "2026-10-05",
            lines: [{ orderLineId: line.orderLineId, quantity: "4" }],
          })

          const invoice = yield* billing.invoiceSalesOrder({
            ...scope,
            orderId: order.id,
            invoiceDate: "2026-10-06",
          })

          const payment = yield* settlement.receivePayment({
            ...scope,
            legalEntityId,
            partyId: buyer.partyId,
            paymentDate: "2026-10-07",
            amount: "10.00",
            allocations: [],
          })

          const shown = yield* read([
            { type: "sales.order", id: order.id },
            { type: "sales.delivery", id: delivery.id },
            { type: "billing.document", id: invoice.id },
            { type: "settlement.payment", id: payment.id },
          ])

          assert.deepStrictEqual(
            shown.map(({ document }) => [
              document?.type,
              document?.number,
              document?.state,
              document?.partyName,
              document?.amount,
              document?.currency,
              document?.date,
            ]),
            [
              [
                "sales.order",
                confirmed.number,
                "confirmed",
                customer.name,
                "100.00",
                "IDR",
                confirmed.confirmedAt!.slice(0, 10),
              ],
              // A delivery has no amount, so it has no currency either.
              [
                "sales.delivery",
                delivery.number,
                "delivered",
                customer.name,
                null,
                null,
                "2026-10-05",
              ],
              [
                "billing.customer_invoice",
                invoice.number,
                "open",
                "PT Pembeli",
                invoice.total,
                "IDR",
                "2026-10-06",
              ],
              [
                "settlement.payment",
                payment.number,
                "partly allocated",
                "PT Pembeli",
                "10.00",
                "IDR",
                "2026-10-07",
              ],
            ],
          )

          // ---- What the caller may not read is said, never shown as empty or zero.
          const [partial, refused] = yield* read(
            [
              { type: "billing.document", id: invoice.id },
              { type: "sales.order", id: order.id },
            ],
            { principal: biller, tenantId },
          )

          assert.strictEqual(partial!.document!.number, invoice.number)
          assert.strictEqual(partial!.document!.party, "denied")
          assert.isNull(partial!.document!.partyName)
          assert.isNull(partial!.document!.currency)
          assert.strictEqual(refused!.access, "denied")

          // ---- An id of another tenant, an unknown id, and an id of another type are alike.
          const elsewhere = { principal: admin, tenantId: other.tenantId }

          const access = (
            references: Parameters<typeof read>[0],
            as: Parameters<typeof read>[1] = scope,
          ) =>
            read(references, as).pipe(
              Effect.map((answers) => answers.map((answer) => [answer.access, answer.document])),
            )

          assert.deepStrictEqual(
            yield* access(
              [
                { type: "sales.order", id: order.id },
                { type: "sales.delivery", id: delivery.id },
                { type: "billing.document", id: invoice.id },
                { type: "settlement.payment", id: payment.id },
                { type: "procurement.purchase_order", id: drafted.purchaseOrderId },
                request,
              ],
              elsewhere,
            ),
            Array.from({ length: 6 }, () => ["missing", null]),
          )

          assert.deepStrictEqual(
            yield* access([
              { type: "sales.order", id: uuidv7() },
              { type: "billing.supplier_bill", id: invoice.id },
              // A ticket's subject type is free text: an odd one never fails the rows beside it.
              { type: "helpdesk.ticket", id: uuidv7() },
              { type: " ", id: uuidv7() },
            ]),
            [
              ["missing", null],
              ["missing", null],
              ["unsupported", null],
              ["unsupported", null],
            ],
          )

          // ---- The purchase side below the threshold: receipt, return, bill, and the bill's variance.
          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...scope,
            subjectType: "procurement.purchase_order",
            threshold: "1000.00",
            approverCapability: ProcurementCapabilities.purchaseOrderApprove,
          })

          const bought = yield* purchasing.draftPurchaseOrder({
            ...scope,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ productId: widget.id, quantity: "5" }],
          })

          const released = yield* purchasing.releasePurchaseOrder({
            ...scope,
            purchaseOrderId: bought.purchaseOrderId,
            idempotencyKey: `release-${bought.purchaseOrderId}`,
          })

          const purchaseLine = released.lines[0]!.purchaseOrderLineId

          const receipt = yield* purchasing.receiveValued({
            ...scope,
            purchaseOrderId: bought.purchaseOrderId,
            warehouseId: warehouse!.id,
            receiptDate: "2026-10-08",
            lines: [{ purchaseOrderLineId: purchaseLine, quantity: "5" }],
          })

          const [recorded] = yield* procurement.listPurchaseReceipts({
            ...scope,
            purchaseOrderId: bought.purchaseOrderId,
          })

          const returned = yield* purchasing.returnToSupplier({
            ...scope,
            purchaseOrderId: bought.purchaseOrderId,
            warehouseId: warehouse!.id,
            returnDate: "2026-10-09",
            lines: [{ purchaseOrderLineId: purchaseLine, quantity: "1" }],
          })

          const bill = yield* billing.billPurchaseOrder({
            ...scope,
            purchaseOrderId: bought.purchaseOrderId,
            billDate: "2026-10-10",
            lines: [{ purchaseOrderLineId: purchaseLine, quantity: "4", unitPrice: "6.00" }],
            supplierReference: "S-1",
          })

          const priceList = yield* salesDocuments.createPriceList({
            ...scope,
            name: "Retail",
            currency: "IDR",
          })

          yield* salesDocuments.setPrice({
            ...scope,
            today: "2026-10-01",
            priceListId: priceList.id,
            productId: widget.id,
            unitPrice: "10.00",
          })

          yield* salesDocuments.assignCustomerPriceList({
            ...scope,
            customerId: customer.id,
            priceListId: priceList.id,
          })

          const quotation = yield* salesDocuments.draftQuotation({
            ...scope,
            today: "2026-10-01",
            customerId: customer.id,
            validUntil: "2026-12-31",
            lines: [{ productId: widget.id, quantity: "2" }],
          })

          assert.deepStrictEqual(
            (yield* read([
              { type: "procurement.receipt", id: receipt.id },
              { type: "procurement.return", id: returned.id },
              { type: "billing.supplier_bill_variance", id: bill.id },
              { type: "sales.quotation", id: quotation.id },
            ])).map(({ document }) => [
              document?.type,
              document?.number,
              document?.state,
              document?.partyName,
              document?.amount,
              document?.currency,
              document?.date,
            ]),
            [
              [
                "procurement.receipt",
                receipt.number,
                "received",
                "PT Pemasok",
                null,
                null,
                recorded!.receivedAt.slice(0, 10),
              ],
              [
                "procurement.return",
                returned.number,
                "returned",
                "PT Pemasok",
                null,
                null,
                "2026-10-09",
              ],
              [
                "billing.supplier_bill",
                bill.number,
                "open",
                "PT Pemasok",
                bill.total,
                "IDR",
                "2026-10-10",
              ],
              ["sales.quotation", null, "draft", customer.name, "20.00", "IDR", null],
            ],
          )

          // ---- At most 100 at once.
          const tooMany = yield* Effect.flip(
            read(Array.from({ length: 101 }, () => ({ type: "sales.order", id: order.id }))),
          )

          assert.strictEqual(tooMany._tag, "SchemaError")
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 240_000 },
)
