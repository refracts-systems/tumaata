import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import { BillingCapabilities, BillingService } from "../../erp/modules/billing/mod.ts"
import { InventoryCapabilities, InventoryService } from "../../erp/modules/inventory/mod.ts"
import {
  PartyCapabilities,
  PartyContactService,
  PartyService,
} from "../../erp/modules/party/mod.ts"
import { OrderToCashService } from "../../erp/modules/process/mod.ts"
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
import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const seller = { userAccountId: "stage-seller", sessionId: "stage-seller-session" }

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [SAL-LINE-1] ADR-0231: a stage of the work is a line that says which stage it is.
it.effect.skipIf(databaseUrl === undefined)(
  "charges each stage of a service once its customer accepted it, and names the stage",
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
          ProcurementCapabilities,
          ProductCapabilities,
          SalesCapabilities,
          SettlementCapabilities,
          TaxCapabilities,
        ]
          .flatMap((owner) => Object.values(owner))
          .map((capability) => ({ userAccountId: seller.userAccountId, tenantId, capability }))

        yield* Effect.gen(function* () {
          const scope = { principal: seller, tenantId }
          const party = yield* PartyService
          const contacts = yield* PartyContactService
          const sales = yield* SalesService
          const documents = yield* SalesDocumentService
          const process = yield* OrderToCashService
          const billing = yield* BillingService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService

          yield* TestClock.setTime(Date.parse("2026-12-01T03:00:00.000Z"))

          yield* (yield* GeneralLedgerService).applyChartTemplate({
            ...scope,
            legalEntityId,
            template: "neutral_trading",
          })

          const main = yield* (yield* InventoryService).createWarehouse({
            ...scope,
            legalEntityId,
            name: "Utama",
          })

          const build = yield* (yield* ProductService).createProduct({
            ...scope,
            code: "BUILD",
            name: "Pembangunan",
            type: "service",
          })

          const relate = (name: string, kind: "customer" | "supplier") =>
            Effect.gen(function* () {
              const { id } = yield* party.create({ ...scope, kind: "organization", name })
              yield* party.assignRole({ ...scope, partyId: id, role: kind })

              yield* contacts.addAddress({
                ...scope,
                partyId: id,
                purpose: "billing",
                primary: true,
                line1: "Jl. Tahap 1",
                city: "Jakarta",
                countryCode: "ID",
              })

              const relationship = yield* party.createRelationship({
                ...scope,
                partyId: id,
                legalEntityId,
                kind,
              })

              return relationship.id
            })

          const customer = yield* documents.createPartyCustomer({
            ...scope,
            partyRelationshipId: yield* relate("PT Pembeli", "customer"),
            email: "finance@pembeli.test",
          })

          // What the customer did not accept is not charged.
          yield* documents.setInvoicingTerms({
            ...scope,
            customerId: customer.id,
            basis: "proof",
            cadence: "order",
          })

          // ---- One service in two stages at their own price, and a line that needs no text.
          const draft = (description: string) =>
            documents.draftQuotation({
              ...scope,
              customerId: customer.id,
              today: "2026-12-01",
              validUntil: "2026-12-31",
              currency: "IDR",
              lines: [
                { productId: build.id, quantity: "1", listPrice: "300.00", description },
                {
                  productId: build.id,
                  quantity: "1",
                  listPrice: "700.00",
                  description: "Tahap 2, serah terima",
                },
                { productId: build.id, quantity: "1", listPrice: "50.00" },
              ],
            })

          assert.strictEqual(yield* refusal(draft("  ")), "SchemaError")
          assert.strictEqual(yield* refusal(draft("x".repeat(201))), "SchemaError")

          const quotation = yield* draft("Tahap 1, desain")
          const onQuotation = { ...scope, quotationId: quotation.id }
          yield* documents.sendQuotation(onQuotation)
          yield* documents.acceptQuotation({ ...onQuotation, today: "2026-12-02" })
          const { orderId } = yield* documents.convertQuotation(onQuotation)

          yield* sales.confirmOrder({
            ...scope,
            orderId,
            commandId: uuidv7(),
            correlationId: uuidv7(),
            idempotencyKey: "confirm-stages",
          })

          const { lines } = yield* documents.getFulfillment({ ...scope, orderId })

          const stage = (unitPrice: string) => lines.find((line) => line.unitPrice === unitPrice)!

          assert.deepStrictEqual(
            ["300.00", "700.00", "50.00"].map((price) => stage(price).description),
            ["Tahap 1, desain", "Tahap 2, serah terima", null],
          )

          assert.deepStrictEqual(
            (yield* sales.getOrder({ ...scope, orderId })).lines
              .map(({ description }) => description ?? "-")
              .toSorted(),
            ["-", "Tahap 1, desain", "Tahap 2, serah terima"],
          )

          // ---- Each stage has its own day, and only the one that is accepted is charged.
          const finish = (orderLineId: string, on: string) =>
            Effect.map(
              process.deliverOrder({
                ...scope,
                orderId,
                warehouseId: main.id,
                deliveryDate: on,
                lines: [{ orderLineId, quantity: "1" }],
              }),
              ({ delivery }) => delivery.id,
            )

          const accept = (deliveryId: string, receivedOn: string) =>
            documents.recordDeliveryProof({
              ...scope,
              deliveryId,
              receivedOn,
              receivedBy: "Ibu Sari",
              differences: [],
            })

          const invoice = (invoiceDate: string) =>
            billing.invoiceSalesOrder({ ...scope, orderId, invoiceDate })

          const design = yield* finish(stage("300.00").orderLineId, "2026-12-10")
          assert.strictEqual(yield* refusal(invoice("2026-12-10")), "NothingToInvoice")

          yield* accept(design, "2026-12-11")
          const first = yield* invoice("2026-12-11")

          assert.deepStrictEqual(
            first.lines.map(({ description, netAmount }) => [description, netAmount]),
            [["BUILD Pembangunan: Tahap 1, desain", "300.00"]],
          )

          yield* accept(yield* finish(stage("700.00").orderLineId, "2026-12-20"), "2026-12-20")
          yield* accept(yield* finish(stage("50.00").orderLineId, "2026-12-20"), "2026-12-20")

          assert.deepStrictEqual(
            (yield* invoice("2026-12-20")).lines
              .map(({ description, netAmount }) => [description, netAmount])
              .toSorted(([, left], [, right]) => Number(left) - Number(right)),
            [
              ["BUILD Pembangunan", "50.00"],
              ["BUILD Pembangunan: Tahap 2, serah terima", "700.00"],
            ],
          )

          // ---- The same on an order to a supplier, in its print and in the bill.
          const supplier = yield* procurement.createSupplierAccount({
            ...scope,
            supplierRelationshipId: yield* relate("PT Pelaksana", "supplier"),
          })

          const { purchaseOrderId } = yield* purchasing.draftPurchaseOrder({
            ...scope,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [
              {
                productId: build.id,
                quantity: "1",
                unitPrice: "200.00",
                description: "Tahap 1, fondasi",
              },
              { productId: build.id, quantity: "1", unitPrice: "20.00" },
            ],
          })

          const released = yield* purchasing.releasePurchaseOrder({
            ...scope,
            purchaseOrderId,
            idempotencyKey: "release-stages",
          })

          const printed = yield* purchasing.printPurchaseOrder({ ...scope, purchaseOrderId })
          assert.deepStrictEqual(
            printed.lines.map(({ description }) => description),
            ["Tahap 1, fondasi", null],
          )

          const [ground] = released.lines
          assert.strictEqual(ground!.description, "Tahap 1, fondasi")
          const received = { purchaseOrderLineId: ground!.purchaseOrderLineId, quantity: "1" }

          yield* purchasing.receiveValued({
            ...scope,
            purchaseOrderId,
            warehouseId: main.id,
            receiptDate: "2026-12-20",
            lines: [received],
          })

          const bill = yield* billing.billPurchaseOrder({
            ...scope,
            purchaseOrderId,
            billDate: "2026-12-21",
            supplierReference: "PL-1",
            lines: [{ ...received, unitPrice: "200.00" }],
          })

          assert.deepStrictEqual(
            bill.lines.map(({ description }) => description),
            ["BUILD Pembangunan: Tahap 1, fondasi"],
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 120_000 },
)
