import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Redacted from "effect/Redacted"

import {
  CommunicationTransportFailure,
  Database,
  documentContextFromSnapshot,
  sha256Hex,
  uuidv7,
} from "../../framework/foundation/mod.ts"
import {
  makeSmtpInvoiceEvaluationTransport,
  SmtpInvoiceEvaluationConfiguration,
} from "../../framework/modules/integrations/mod.ts"
import {
  EventIdempotencyConflict,
  MessagingService,
} from "../../framework/modules/messaging/mod.ts"
import {
  AccountingCapabilities,
  DocumentCurrencyMismatch,
  GeneralLedgerService,
} from "../../erp/modules/accounting/mod.ts"
import {
  BillingCapabilities,
  BillingService,
  InvoiceIssuanceConflict,
  InvoiceIssuanceFactsMissing,
  makeInvoiceRenderEvaluationService,
  NothingToInvoice,
} from "../../erp/modules/billing/mod.ts"
import { DocumentNotFound, DocumentsService } from "../../erp/modules/documents/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../../erp/modules/inventory/mod.ts"
import {
  PartyCapabilities,
  PartyContactService,
  PartyService,
} from "../../erp/modules/party/mod.ts"
import { OrderToCashService } from "../../erp/modules/process/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  CreditLimitExceeded,
  DeliveryExceedsOrder,
  QuotationInvalidState,
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import {
  AllocationBeforePayment,
  SettlementCapabilities,
  SettlementService,
} from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities, TaxService } from "../../erp/modules/tax/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { buildInvoiceRenderInput } from "../support/invoice-render-input.ts"
import { makeInvoiceBubblewrapEvaluationRenderer } from "../support/invoice-bubblewrap-evaluation.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { makeSmtpTestServer } from "../support/smtp-test-server.ts"

const databaseUrl = process.env["DATABASE_URL"]
const billingRenderRehearsal = process.env["TUMAATA_TEST_INVOICE_POSTING_UNDER_RENDER"] === "1"

if (billingRenderRehearsal && databaseUrl === undefined) {
  throw new TypeError("Invoice posting rehearsal requires a disposable database URL")
}

const postWhileRendering = <A, E, R>(
  input: Effect.Success<ReturnType<typeof buildInvoiceRenderInput>>,
  post: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const { snapshot, ast, request } = input

    const ready = Promise.withResolvers<void>()
    let launched = 0
    let finished = 0

    const renderer = makeInvoiceBubblewrapEvaluationRenderer(true, () => {
      launched += 1

      if (launched === 2) ready.resolve()
    })

    const render = renderer
      .render({ context: documentContextFromSnapshot(snapshot), ast, request, assets: [] })
      .pipe(
        Effect.ensuring(
          Effect.sync(() => {
            finished += 1
          }),
        ),
      )

    const background = yield* Effect.all([render, render], { concurrency: 2 }).pipe(
      Effect.forkChild,
    )

    yield* Effect.promise(() => ready.promise).pipe(Effect.timeout("30 seconds"))
    assert.strictEqual(finished, 0)

    const start = performance.now()
    const result = yield* post
    const duration = performance.now() - start

    assert.strictEqual(finished, 0)
    yield* Fiber.join(background)
    process.stdout.write(`Billing posting with two renderer processes: ${duration.toFixed(1)} ms\n`)

    return result
  })

/** The prefix and the value of a document number, whatever its fiscal year. */
const documentNumberParts = (number: string | null | undefined) => [
  number?.split("/")[0],
  number?.split("/")[2],
]

const principal = { userAccountId: "o2c-user", sessionId: "o2c-session" }

// [SAL-CREDIT-1] [SAL-CUST-2] [SAL-PRICE-1] [SAL-QUOT-1] [SAL-QUOT-2] [SAL-QUOT-3] [SAL-DLV-1]
// [SAL-DLV-2] [BIL-DOC-1] [BIL-INV-1] [BIL-OPEN-1] [BIL-EVENT-1]
// [SAL-TERM-1] [BIL-ISSUE-1] [SET-AGING-1]
it.effect.skipIf(databaseUrl === undefined)(
  "quotes, confirms, delivers partially, invoices with tax, collects, credits, and reconciles",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const fixture = yield* seedErpFixture(client)
        const { tenantId, legalEntityId } = fixture

        const [warehouse] = yield* Effect.promise(
          () => client<{ id: string }[]>`
            insert into inventory.warehouses (tenant_id, legal_entity_id, name)
            values (${tenantId}, ${legalEntityId}, 'Main') returning id
          `,
        )

        const grants = [
          ...Object.values(AccountingCapabilities),
          ...Object.values(BillingCapabilities),
          ...Object.values(InventoryCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(ProductCapabilities),
          ...Object.values(SalesCapabilities),
          ...Object.values(SettlementCapabilities),
          ...Object.values(TaxCapabilities),
        ].map((capability) => ({ userAccountId: principal.userAccountId, tenantId, capability }))

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const contacts = yield* PartyContactService
          const renderer = yield* makeInvoiceRenderEvaluationService
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const tax = yield* TaxService
          const salesDocuments = yield* SalesDocumentService
          const sales = yield* SalesService
          const orderToCash = yield* OrderToCashService
          const billing = yield* BillingService
          const messaging = yield* MessagingService
          const settlement = yield* SettlementService
          const documents = yield* DocumentsService
          const scope = { principal, tenantId }

          // Masters: chart, customer party role, products, stock, tax, prices, payment terms.
          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Pembeli" })

          const issueAddress = {
            ...scope,
            partyId: buyer.id,
            purpose: "billing" as const,
            primary: true,
            line1: "Jl. Invoice 1",
            city: "Jakarta",
            countryCode: "ID",
          }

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
            email: "Finance@Pembeli.test",
          })

          assert.strictEqual(customer.name, "PT Pembeli")
          assert.strictEqual(customer.email, "finance@pembeli.test")
          assert.strictEqual(customer.legalEntityId, legalEntityId)

          const widget = yield* products.createProduct({
            ...scope,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          const setup = yield* products.createProduct({
            ...scope,
            code: "SETUP",
            name: "Installation",
            type: "service",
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

          const vat = yield* tax.createTaxCode({
            ...scope,
            code: "VAT11",
            name: "Output VAT 11%",
            rate: "11",
            direction: "sales",
          })

          for (const product of [widget, setup]) {
            yield* tax.setProductTaxDefault({
              ...scope,
              productId: product.id,
              direction: "sales",
              taxCodeId: vat.id,
            })
          }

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
          yield* salesDocuments.setPrice({
            today: "2026-10-01",
            ...scope,
            priceListId: priceList.id,
            productId: setup.id,
            unitPrice: "50.00",
          })
          yield* salesDocuments.assignCustomerPriceList({
            ...scope,
            customerId: customer.id,
            priceListId: priceList.id,
          })

          const net30 = yield* settlement.createPaymentTerm({
            ...scope,
            code: "net30",
            name: "Net 30 days",
            netDays: 30,
          })

          yield* settlement.assignPartyTerm({
            reason: "Agreed with finance",
            ...scope,
            partyId: buyer.id,
            side: "receivable",
            paymentTermId: net30.id,
          })

          // Quotation lifecycle: priced from the list with a discount and default taxes.
          const quotation = yield* salesDocuments.draftQuotation({
            today: "2026-10-01",
            ...scope,
            customerId: customer.id,
            validUntil: "2026-10-31",
            lines: [
              { productId: widget.id, quantity: "10", discountPercent: "10" },
              { productId: setup.id, quantity: "1" },
            ],
          })

          assert.deepStrictEqual(
            quotation.lines.map((line) => [line.listPrice, line.unitPrice, line.taxCodeId]),
            [
              ["10.00", "9.00", vat.id],
              ["50.00", "50.00", vat.id],
            ],
          )
          assert.strictEqual(quotation.total, "140.00")
          assert.strictEqual(quotation.currency, "IDR")

          const early = yield* Effect.flip(
            salesDocuments.acceptQuotation({
              today: "2026-10-01",
              ...scope,
              quotationId: quotation.id,
            }),
          )

          assert.instanceOf(early, QuotationInvalidState)
          yield* salesDocuments.sendQuotation({ ...scope, quotationId: quotation.id })

          const accepted = yield* salesDocuments.acceptQuotation({
            today: "2026-10-01",
            ...scope,
            quotationId: quotation.id,
          })

          assert.strictEqual(accepted.status, "accepted")

          const stale = yield* salesDocuments.draftQuotation({
            today: "2026-10-01",
            ...scope,
            customerId: customer.id,
            validUntil: "2026-10-02",
            lines: [{ productId: widget.id, quantity: "1" }],
          })

          yield* salesDocuments.sendQuotation({ ...scope, quotationId: stale.id })
          const expired = yield* salesDocuments.expireQuotations({ ...scope, asOf: "2026-10-03" })
          assert.deepStrictEqual(expired, [stale.id])

          const { orderId } = yield* salesDocuments.convertQuotation({
            ...scope,
            quotationId: quotation.id,
          })

          const again = yield* salesDocuments.convertQuotation({
            ...scope,
            quotationId: quotation.id,
          })

          assert.strictEqual(again.orderId, orderId)

          // A credit limit below the order total stops the confirmation until it is raised.
          const limited = yield* salesDocuments.setCreditLimit({
            ...scope,
            customerId: customer.id,
            creditLimit: "100.00",
          })

          assert.deepStrictEqual(limited, {
            customerId: customer.id,
            creditLimit: "100.00",
            receivableBalance: "0.00",
            confirmedNotInvoiced: "0.00",
            available: "100.00",
          })

          const blocked = yield* Effect.flip(
            sales.confirmOrder({
              ...scope,
              orderId,
              commandId: uuidv7(),
              correlationId: uuidv7(),
              idempotencyKey: `confirm-${orderId}`,
            }),
          )

          assert.instanceOf(blocked, CreditLimitExceeded)
          yield* salesDocuments.setCreditLimit({
            ...scope,
            customerId: customer.id,
            creditLimit: "1000.00",
          })
          yield* sales.confirmOrder({
            ...scope,
            orderId,
            commandId: uuidv7(),
            correlationId: uuidv7(),
            idempotencyKey: `confirm-${orderId}`,
          })
          const order = yield* salesDocuments.getFulfillment({ ...scope, orderId })
          assert.strictEqual(order.currency, quotation.currency)
          assert.deepStrictEqual(order.receivableTerms, {
            termId: net30.id,
            name: net30.name,
            netDays: 30,
          })

          const replacementList = yield* salesDocuments.createPriceList({
            ...scope,
            name: "New USD prices",
            currency: "USD",
          })

          yield* salesDocuments.assignCustomerPriceList({
            ...scope,
            customerId: customer.id,
            priceListId: replacementList.id,
          })

          const immediate = yield* settlement.createPaymentTerm({
            ...scope,
            code: "due-now",
            name: "Pay immediately",
            netDays: 0,
          })

          yield* settlement.assignPartyTerm({
            reason: "Agreed with finance",
            ...scope,
            partyId: buyer.id,
            side: "receivable",
            paymentTermId: immediate.id,
          })

          const widgetLine = order.lines.find((line) => line.productId === widget.id)!
          const setupLine = order.lines.find((line) => line.productId === setup.id)!

          // Partial delivery: six widgets and the installation.
          const first = yield* orderToCash.deliverOrder({
            ...scope,
            orderId,
            warehouseId: warehouse!.id,
            deliveryDate: "2026-10-05",
            lines: [
              { orderLineId: widgetLine.orderLineId, quantity: "6" },
              { orderLineId: setupLine.orderLineId, quantity: "1" },
            ],
          })

          assert.strictEqual(first.delivery.number, "DO/2026/00001")
          // [SAL-DLV-1] The same id for another date is another delivery.
          assert.strictEqual(
            (yield* orderToCash
              .deliverOrder({
                ...scope,
                deliveryId: first.delivery.id,
                orderId,
                warehouseId: warehouse!.id,
                deliveryDate: "2026-10-06",
                lines: [{ orderLineId: widgetLine.orderLineId, quantity: "1" }],
              })
              .pipe(Effect.flip))._tag,
            "DeliveryIdInUse",
          )
          assert.deepStrictEqual(
            first.stock?.lines.map((line) => [line.quantity, line.value]),
            [["-6", "-36.00"]],
          )

          assert.instanceOf(
            yield* Effect.flip(
              billing.invoiceSalesOrder({ ...scope, orderId, invoiceDate: "2026-10-06" }),
            ),
            InvoiceIssuanceFactsMissing,
          )
          const originalAddress = yield* contacts.addAddress(issueAddress)

          const conflictedInvoiceId = uuidv7()

          yield* messaging.append({
            eventId: uuidv7(),
            tenantId,
            eventType: "billing.invoice.issued",
            eventVersion: 1,
            aggregateType: "billing.customer_invoice",
            aggregateId: conflictedInvoiceId,
            commandId: "test.conflict",
            correlationId: "test.conflict",
            causationId: null,
            idempotencyKey: conflictedInvoiceId,
            actorPrincipalId: principal.userAccountId,
            occurredAt: new Date().toISOString(),
            payload: { invoiceId: conflictedInvoiceId, legalEntityId, partyId: buyer.id },
          })

          assert.instanceOf(
            yield* Effect.flip(
              billing.invoiceSalesOrder({
                ...scope,
                orderId,
                invoiceId: conflictedInvoiceId,
                invoiceDate: "2026-10-06",
              }),
            ),
            EventIdempotencyConflict,
          )

          const [rolledBack] = yield* Effect.promise(
            () => client<{ invoices: string; journals: string }[]>`
            select
              (select count(*)::text from billing.invoices where tenant_id = ${tenantId} and id = ${conflictedInvoiceId}) as invoices,
              (select count(*)::text from accounting.journal_entries where tenant_id = ${tenantId} and source_id = ${conflictedInvoiceId}) as journals
          `,
          )

          assert.deepStrictEqual(rolledBack, { invoices: "0", journals: "0" })
          assert.isNull(
            yield* renderer.getIssuedSnapshot({ ...scope, invoiceId: conflictedInvoiceId }),
          )

          const firstInvoice = yield* Effect.scoped(
            Effect.gen(function* () {
              const smtp = yield* makeSmtpTestServer

              smtp.setMode("stall")

              const transport = yield* makeSmtpInvoiceEvaluationTransport.pipe(
                Effect.provideService(SmtpInvoiceEvaluationConfiguration, {
                  host: "127.0.0.1",
                  port: smtp.port,
                  user: "test",
                  password: Redacted.make("test-only"),
                  timeoutMs: 60_000,
                  ca: smtp.certificate,
                }),
              )

              const documentArtifactId = uuidv7()
              const communicationId = uuidv7()
              const content = new TextEncoder().encode("%PDF-test")
              let transportFinished = false

              const sending = yield* transport
                .send({
                  attemptId: uuidv7(),
                  message: {
                    artifactId: uuidv7(),
                    communicationId,
                    sender: { senderId: "billing", address: "issuer@example.test" },
                    to: [{ address: "customer@example.test" }],
                    cc: [],
                    bcc: [],
                    subject: "Invoice",
                    html: "<p>Invoice</p>",
                    text: "Invoice",
                    attachments: [
                      {
                        documentArtifactId,
                        filename: "invoice.pdf",
                        mediaType: "application/pdf",
                        disposition: "attachment",
                      },
                    ],
                    headers: [{ name: "X-Tumaata-Communication-ID", value: communicationId }],
                  },
                  attachments: [
                    { documentArtifactId, content, contentHash: yield* sha256Hex(content) },
                  ],
                })
                .pipe(
                  Effect.flip,
                  Effect.tap(() =>
                    Effect.sync(() => {
                      transportFinished = true
                    }),
                  ),
                  Effect.forkChild,
                )

              yield* smtp.waitForMessage
              assert.isFalse(transportFinished)

              const invoice = yield* billing.invoiceSalesOrder({
                ...scope,
                orderId,
                invoiceDate: "2026-10-06",
              })

              assert.isFalse(transportFinished)
              assert.strictEqual(
                (yield* billing.getDocument({ ...scope, invoiceId: invoice.id })).id,
                invoice.id,
              )

              const replay = yield* billing.invoiceSalesOrder({
                ...scope,
                orderId,
                invoiceDate: "2026-10-06",
                invoiceId: invoice.id,
              })

              assert.strictEqual(replay.id, invoice.id)
              assert.strictEqual(replay.journalEntryId, invoice.journalEntryId)
              assert.isFalse(transportFinished)

              smtp.closeConnections()
              const failure = yield* Fiber.join(sending)

              assert.instanceOf(failure, CommunicationTransportFailure)
              assert.strictEqual(failure.kind, "unknown")

              return invoice
            }),
          )

          assert.strictEqual(firstInvoice.number, "INV/2026/00001")

          const firstSnapshot = yield* renderer.getIssuedSnapshot({
            ...scope,
            invoiceId: firstInvoice.id,
          })

          assert.isNotNull(firstSnapshot)
          assert.strictEqual(firstSnapshot!.schemaVersion, 2)
          assert.strictEqual(firstSnapshot!.payload.currency, "IDR")
          assert.strictEqual(firstSnapshot!.payload.billingAddress!.id, originalAddress.id)
          assert.deepStrictEqual(firstSnapshot!.payload.originalTerms, {
            termId: net30.id,
            name: net30.name,
            netDays: 30,
            source: "order",
            dueDate: "2026-11-05",
          })

          yield* contacts.addAddress({ ...issueAddress, line1: "Jl. Invoice 2" })
          yield* billing.invoiceSalesOrder({
            ...scope,
            orderId,
            invoiceId: firstInvoice.id,
            invoiceDate: "2026-10-06",
          })
          assert.deepStrictEqual(
            yield* renderer.getIssuedSnapshot({ ...scope, invoiceId: firstInvoice.id }),
            firstSnapshot,
          )
          assert.instanceOf(
            yield* Effect.flip(
              billing.invoiceSalesOrder({
                ...scope,
                orderId,
                invoiceId: firstInvoice.id,
                invoiceDate: "2026-10-07",
              }),
            ),
            InvoiceIssuanceConflict,
          )

          const firstRenderInput = yield* buildInvoiceRenderInput(firstSnapshot!)
          assert.strictEqual(
            (yield* renderer.stage({ ...scope, input: firstRenderInput })).snapshot.checksum,
            firstSnapshot!.checksum,
          )

          const invoiceEvents = yield* Effect.promise(
            () => client<
              {
                event_type: string
                event_version: number
                aggregate_id: string
                actor_principal_id: string
                payload: { invoiceId: string; legalEntityId: string; partyId: string }
              }[]
            >`
            select event_type, event_version, aggregate_id, actor_principal_id, payload
            from messaging.event_outbox
            where tenant_id = ${tenantId} and event_type = 'billing.invoice.issued'
              and aggregate_id = ${firstInvoice.id}
          `,
          )

          assert.lengthOf(invoiceEvents, 1)
          assert.deepStrictEqual(invoiceEvents[0], {
            event_type: "billing.invoice.issued",
            event_version: 1,
            aggregate_id: firstInvoice.id,
            actor_principal_id: principal.userAccountId,
            payload: { invoiceId: firstInvoice.id, legalEntityId, partyId: buyer.id },
          })

          // What the customer owes, and the part of the order not yet invoiced, count against the limit.
          const standing = yield* salesDocuments.getCreditStanding({
            ...scope,
            customerId: customer.id,
          })

          assert.strictEqual(standing.receivableBalance, "115.44")
          assert.strictEqual(standing.confirmedNotInvoiced, "36.00")
          assert.strictEqual(standing.available, "848.56")
          assert.deepStrictEqual(
            [firstInvoice.subtotal, firstInvoice.taxTotal, firstInvoice.total],
            ["104.00", "11.44", "115.44"],
          )

          const nothing = yield* Effect.flip(
            billing.invoiceSalesOrder({ ...scope, orderId, invoiceDate: "2026-10-06" }),
          )

          assert.instanceOf(nothing, NothingToInvoice)

          yield* orderToCash.deliverOrder({
            ...scope,
            orderId,
            warehouseId: warehouse!.id,
            deliveryDate: "2026-10-20",
            lines: [{ orderLineId: widgetLine.orderLineId, quantity: "4" }],
          })

          const overDelivery = yield* Effect.flip(
            orderToCash.deliverOrder({
              ...scope,
              orderId,
              warehouseId: warehouse!.id,
              deliveryDate: "2026-10-21",
              lines: [{ orderLineId: widgetLine.orderLineId, quantity: "1" }],
            }),
          )

          assert.instanceOf(overDelivery, DeliveryExceedsOrder)

          const postSecondInvoice = billing.invoiceSalesOrder({
            ...scope,
            orderId,
            invoiceDate: "2026-10-21",
          })

          const secondInvoice = yield* billingRenderRehearsal
            ? postWhileRendering(firstRenderInput, postSecondInvoice)
            : postSecondInvoice

          assert.deepStrictEqual(
            [secondInvoice.subtotal, secondInvoice.taxTotal, secondInvoice.total],
            ["36.00", "3.96", "39.96"],
          )

          const secondSnapshot = yield* renderer.getIssuedSnapshot({
            ...scope,
            invoiceId: secondInvoice.id,
          })

          assert.isNotNull(secondSnapshot)
          assert.strictEqual(secondSnapshot!.payload.billingAddress!.line1, "Jl. Invoice 2")
          assert.strictEqual(secondSnapshot!.payload.originalTerms!.termId, net30.id)
          assert.strictEqual(secondSnapshot!.payload.originalTerms!.dueDate, "2026-11-20")

          // Collection, a credit note, and a payment left partly on account.
          const receipt = yield* settlement.receivePayment({
            ...scope,
            legalEntityId,
            partyId: buyer.id,
            paymentDate: "2026-10-25",
            amount: "100.00",
            allocations: [{ invoiceId: firstInvoice.id, amount: "100.00" }],
          })

          assert.strictEqual(receipt.number, "RCV/2026/00001")

          const register = yield* settlement.listPayments({ ...scope, legalEntityId })

          assert.deepStrictEqual(
            register.map((payment) => [payment.number, payment.allocations]),
            [["RCV/2026/00001", [{ invoiceId: firstInvoice.id, amount: "100.00" }]]],
          )

          const creditNote = yield* billing.creditInvoice({
            ...scope,
            invoiceId: secondInvoice.id,
            creditDate: "2026-10-26",
            lines: [{ invoiceLineId: secondInvoice.lines[0]!.id, quantity: "1" }],
          })

          assert.strictEqual(creditNote.total, "9.99")
          assert.strictEqual(creditNote.openAmount, "0.00")
          assert.strictEqual(
            (yield* billing.getDocument({ ...scope, invoiceId: secondInvoice.id })).openAmount,
            "29.97",
          )

          const onAccount = yield* settlement.receivePayment({
            ...scope,
            legalEntityId,
            partyId: buyer.id,
            paymentDate: "2026-10-28",
            amount: "50.00",
            allocations: [{ invoiceId: firstInvoice.id, amount: "15.44" }],
          })

          assert.strictEqual(onAccount.unallocatedAmount, "34.56")

          // The document chain reads the same story from any document in it.
          const flow = yield* documents.chain({
            ...scope,
            documentType: "billing.customer_invoice",
            documentId: firstInvoice.id,
          })

          assert.deepStrictEqual(
            flow.nodes.map((node) => [node.type, node.state]),
            [
              ["sales.quotation", "accepted"],
              ["sales.order", "confirmed"],
              ["sales.delivery", "delivered"],
              ["sales.delivery", "delivered"],
              ["billing.customer_invoice", "settled"],
              ["billing.customer_invoice", "open"],
              ["billing.customer_credit_note", "applied"],
              ["settlement.payment", "allocated"],
              ["settlement.payment", "partly allocated"],
            ],
          )
          assert.deepStrictEqual(
            flow.nodes.filter((node) => node.current).map((node) => node.id),
            [firstInvoice.id],
          )

          // The quotation and the order carry the numbers they were sent and confirmed with.
          assert.deepStrictEqual(
            documentNumberParts(flow.nodes.find((node) => node.type === "sales.quotation")?.number),
            ["QT", "00001"],
          )
          assert.deepStrictEqual(
            documentNumberParts(flow.nodes.find((node) => node.type === "sales.order")?.number),
            ["SO", "00001"],
          )

          // A name that is not that of the document finds nothing (ADR-0313).
          const misnamed = yield* documents
            .chain({ ...scope, documentType: "billing.supplier_bill", documentId: firstInvoice.id })
            .pipe(Effect.flip)

          assert.strictEqual(misnamed._tag, "DocumentNotFound")

          for (const [documentType, documentId] of [
            ["sales.quotation", quotation.id],
            ["sales.order", orderId],
            ["billing.customer_credit_note", creditNote.id],
          ] as const) {
            const same = yield* documents.chain({
              ...scope,
              documentType,
              documentId,
            })

            assert.deepStrictEqual(
              same.nodes.map((node) => node.id),
              flow.nodes.map((node) => node.id),
            )
          }

          const unknown = yield* Effect.flip(
            documents.chain({
              ...scope,
              documentType: "sales.order",
              documentId: uuidv7(),
            }),
          )

          assert.instanceOf(unknown, DocumentNotFound)

          const premature = yield* Effect.flip(
            settlement.allocatePayment({
              ...scope,
              paymentId: onAccount.id,
              allocatedOn: "2026-10-27",
              allocations: [{ invoiceId: secondInvoice.id, amount: "10.00" }],
            }),
          )

          assert.instanceOf(premature, AllocationBeforePayment)

          // Receivables aging equals the receivables control account.
          const aging = yield* settlement.aging({
            ...scope,
            legalEntityId,
            side: "receivable",
            asOf: "2026-12-31",
          })

          const receivable = yield* ledger.roleBalance({
            ...scope,
            legalEntityId,
            role: "receivable",
            asOf: "2026-12-31",
          })

          assert.strictEqual(aging.totals.total, receivable.balance)
          assert.strictEqual(receivable.balance, "-4.59")
          assert.deepStrictEqual(aging.rows, [
            {
              partyId: buyer.id,
              current: "0.00",
              days1To30: "0.00",
              days31To60: "29.97",
              days61To90: "0.00",
              over90: "0.00",
              unapplied: "-34.56",
              total: "-4.59",
            },
          ])

          // Aging as of an earlier date ignores later settlements and agrees with the ledger then.
          for (const [asOf, total] of [
            ["2026-10-24", "155.40"],
            ["2026-10-27", "45.41"],
          ] as const) {
            const past = yield* settlement.aging({
              ...scope,
              legalEntityId,
              side: "receivable",
              asOf,
            })

            const ledgerThen = yield* ledger.roleBalance({
              ...scope,
              legalEntityId,
              role: "receivable",
              asOf,
            })

            assert.strictEqual(past.totals.total, total)
            assert.strictEqual(past.totals.total, ledgerThen.balance)
          }

          const statement = yield* settlement.customerStatement({
            ...scope,
            legalEntityId,
            partyId: buyer.id,
            from: "2026-10-01",
            to: "2026-10-31",
          })

          assert.deepStrictEqual(
            statement.entries.map((entry) => [entry.kind, entry.amount, entry.balance]),
            [
              ["invoice", "115.44", "115.44"],
              ["invoice", "39.96", "155.40"],
              ["payment", "-100.00", "55.40"],
              ["credit_note", "-9.99", "45.41"],
              ["payment", "-50.00", "-4.59"],
            ],
          )

          // Stock movements equal delivered quantities, and stock value equals the inventory account.
          const valuation = yield* stock.valuation({ ...scope, legalEntityId })
          assert.deepStrictEqual(valuation.rows, [
            { itemId: widget.id, quantity: "90", value: "540.00" },
          ])

          const inventory = yield* ledger.roleBalance({
            ...scope,
            legalEntityId,
            role: "inventory",
            asOf: "2026-12-31",
          })

          assert.strictEqual(inventory.balance, valuation.totalValue)

          const trialBalance = yield* ledger.trialBalance({
            ...scope,
            legalEntityId,
            to: "2026-12-31",
          })

          assert.strictEqual(trialBalance.totalDebit, trialBalance.totalCredit)
          const balances = new Map(trialBalance.rows.map((row) => [row.code, row.balance]))
          assert.strictEqual(balances.get("4100"), "-131.00")
          assert.strictEqual(balances.get("2200"), "-14.41")
          assert.strictEqual(balances.get("5100"), "60.00")
          assert.strictEqual(balances.get("1100"), "150.00")

          const database = yield* Database

          // The customer has a credit limit, which needs the value of the order in the base currency.
          yield* Effect.promise(
            () => client`
              insert into accounting.exchange_rates
                (tenant_id, from_currency, to_currency, rate_date, rate, entered_by)
              values (${tenantId}, 'USD', 'IDR', '1970-01-01', 1, 'treasury')
            `,
          )

          const currencyProbe = yield* Effect.flip(
            database.withTransaction(
              Effect.gen(function* () {
                const foreign = yield* sales.createOrder({
                  ...scope,
                  customerId: customer.id,
                  currency: "USD",
                  lines: [{ itemId: setup.id, quantity: "1", unitPrice: "2.00" }],
                })

                const confirmed = yield* sales.confirmOrder({
                  ...scope,
                  orderId: foreign.id,
                  commandId: uuidv7(),
                  correlationId: uuidv7(),
                  idempotencyKey: `confirm-${foreign.id}`,
                })

                assert.strictEqual(confirmed.currency, "USD")
                assert.strictEqual(confirmed.status, "confirmed")

                const fulfillment = yield* salesDocuments.getFulfillment({
                  ...scope,
                  orderId: foreign.id,
                })

                yield* salesDocuments.recordDelivery({
                  ...scope,
                  orderId: foreign.id,
                  warehouseId: warehouse!.id,
                  deliveryDate: "2026-10-21",
                  lines: [{ orderLineId: fulfillment.lines[0]!.orderLineId, quantity: "1" }],
                })

                return yield* billing.invoiceSalesOrder({
                  ...scope,
                  orderId: foreign.id,
                  invoiceDate: "2026-10-21",
                })
              }),
              "test.foreign_invoice",
            ),
          )

          assert.instanceOf(currencyProbe, DocumentCurrencyMismatch)
        }).pipe(Effect.provide(erpChainLayers(client, grants)))

        const [issued] = yield* Effect.promise(
          () => client<{ quantity: string }[]>`
            select coalesce(sum(m.quantity), 0)::text as quantity
            from inventory.movements m
            where m.tenant_id = ${tenantId} and m.kind = 'issue'
          `,
        )

        const [delivered] = yield* Effect.promise(
          () => client<{ quantity: string }[]>`
            select coalesce(sum(l.quantity), 0)::text as quantity
            from sales.delivery_lines l
            join sales.order_lines o on o.tenant_id = l.tenant_id and o.id = l.order_line_id
            join product.products p on p.tenant_id = o.tenant_id and p.id = o.item_id
            where l.tenant_id = ${tenantId} and p.type = 'stockable'
          `,
        )

        assert.strictEqual(issued!.quantity, `-${delivered!.quantity}`)
      }),
    ),
  { timeout: 180_000 },
)
