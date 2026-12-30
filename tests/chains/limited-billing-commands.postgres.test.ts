import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import {
  BillingCapabilities,
  BillingOpeningService,
  BillingService,
  InvoiceRenderEvaluationLive,
  InvoiceRenderEvaluationService,
} from "../../erp/modules/billing/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../../erp/modules/inventory/mod.ts"
import {
  PartyCapabilities,
  PartyContactService,
  PartyService,
} from "../../erp/modules/party/mod.ts"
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
import { SettlementCapabilities, SettlementService } from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import {
  AuthorizationCapabilities,
  tenantOnlyCapabilities,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { buildInvoiceRenderInput } from "../support/invoice-render-input.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const day = "2026-03-10"
const amount = "10.00"

const statement = (...rows: ReadonlyArray<string>) =>
  ["date,description,reference,amount", ...rows].join("\n")

type Command = Effect.Effect<unknown, { readonly _tag: string }>

/** The tag each command is refused with, or null for one that is done. */
const refusals = (commands: ReadonlyArray<Command>) =>
  Effect.forEach(commands, (command) =>
    Effect.match(command, { onSuccess: () => null, onFailure: ({ _tag }) => _tag }),
  )

// ADR-0187. [BIL-ENT-1] [SET-ENT-1]
it.effect.skipIf(databaseUrl === undefined)(
  "bills, pays, and reconciles for one legal entity as a person limited to it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "clerk",
          "stranger",
        ])

        const everything = [
          ...Object.values(AccountingCapabilities),
          ...Object.values(BillingCapabilities),
          ...Object.values(ProcurementCapabilities),
          ...Object.values(SalesCapabilities),
          ...Object.values(SettlementCapabilities),
        ]

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          ...everything,
          ...Object.values(InventoryCapabilities),
          ...Object.values(PartyCapabilities),
          ...Object.values(ProductCapabilities),
          ...Object.values(TaxCapabilities),
        ])

        // Shared records need a tenant-wide grant of their own.
        const shared = [
          PartyCapabilities.partyRead,
          PartyCapabilities.partyRelationshipRead,
          ProductCapabilities.productRead,
          TaxCapabilities.taxCodeRead,
        ]

        yield* allow(people.clerk, shared)
        yield* allow(people.stranger, shared)

        const admin = as(people.admin)
        const clerk = as(people.clerk)

        yield* Effect.gen(function* () {
          const billing = yield* BillingService
          const contacts = yield* PartyContactService
          const documents = yield* SalesDocumentService
          const ledger = yield* GeneralLedgerService
          const opening = yield* BillingOpeningService
          const party = yield* PartyService
          const procurement = yield* ProcurementService
          const products = yield* ProductService
          const purchasing = yield* PurchaseDocumentService
          const renders = yield* InvoiceRenderEvaluationService
          const sales = yield* SalesService
          const settlement = yield* SettlementService
          const stock = yield* StockKeepingService

          const widget = yield* products.createProduct({
            ...admin,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...admin, productId: widget.id })

          const bank = yield* ledger.createAccount({
            ...admin,
            code: "BANK-MAIN",
            name: "Bank",
            type: "asset",
          })

          const term = yield* settlement.createPaymentTerm({
            ...admin,
            code: "NET30",
            name: "30 hari",
            netDays: 30,
          })

          /** An entity with work for each command, all made by the admin. */
          const booksOf = Effect.fnUntraced(function* (name: string) {
            const { legalEntityId } = yield* Effect.promise(() =>
              seedLegalEntity(client, tenantId, name),
            )

            const legal = { ...admin, legalEntityId }
            yield* ledger.applyChartTemplate({ ...legal, template: "neutral_trading" })

            const [warehouse] = yield* Effect.promise(async () => {
              await client`
                insert into accounting.accounting_periods
                  (tenant_id, legal_entity_id, starts_on, ends_on)
                values (${tenantId}, ${legalEntityId}, '2026-01-01', '2026-12-31')`

              return await client<{ id: string }[]>`
                insert into inventory.warehouses (tenant_id, legal_entity_id, name)
                values (${tenantId}, ${legalEntityId}, ${name}) returning id`
            })

            const warehouseId = warehouse!.id

            const partnerAs = Effect.fnUntraced(function* (kind: "customer" | "supplier") {
              const { id: partyId } = yield* party.create({
                ...admin,
                kind: "organization",
                name: `${name} ${kind}`,
              })

              yield* party.assignRole({ ...admin, partyId, role: kind })

              const relationship = yield* party.createRelationship({ ...legal, partyId, kind })

              return { partyId, relationshipId: relationship.id }
            })

            const seller = yield* partnerAs("supplier")

            const supplier = yield* procurement.createSupplierAccount({
              ...admin,
              supplierRelationshipId: seller.relationshipId,
            })

            yield* purchasing.setSupplierPrice({
              ...admin,
              supplierAccountId: supplier.id,
              productId: widget.id,
              currency: "IDR",
              unitPrice: "6.00",
            })

            const { purchaseOrderId } = yield* purchasing.draftPurchaseOrder({
              ...admin,
              supplierAccountId: supplier.id,
              currency: "IDR",
              lines: [{ productId: widget.id, quantity: "20" }],
            })

            const released = yield* purchasing.releasePurchaseOrder({
              ...admin,
              purchaseOrderId,
              idempotencyKey: purchaseOrderId,
            })

            const { purchaseOrderLineId } = released.lines[0]!

            yield* purchasing.receiveValued({
              ...admin,
              purchaseOrderId,
              warehouseId,
              receiptDate: day,
              lines: [{ purchaseOrderLineId, quantity: "20" }],
            })

            const buyer = yield* partnerAs("customer")
            const { partyId } = buyer

            yield* settlement.assignPartyTerm({
              reason: "Agreed with finance",
              ...admin,
              partyId,
              side: "receivable",
              paymentTermId: term.id,
            })
            yield* contacts.addAddress({
              ...admin,
              partyId,
              purpose: "billing",
              primary: true,
              line1: "Jl. Contoh 1",
              city: "Jakarta",
              countryCode: "ID",
            })

            const customer = yield* documents.createPartyCustomer({
              ...admin,
              partyRelationshipId: buyer.relationshipId,
              email: `${legalEntityId}@buyer.test`,
            })

            /** A confirmed order with two units delivered. */
            const delivered = Effect.gen(function* () {
              const { id: orderId } = yield* sales.createOrder({
                ...admin,
                customerId: customer.id,
                currency: "IDR",
                lines: [{ itemId: widget.id, quantity: "2", unitPrice: "10.00" }],
              })

              yield* sales.confirmOrder({
                ...admin,
                orderId,
                commandId: uuidv7(),
                correlationId: uuidv7(),
                idempotencyKey: orderId,
              })

              const { lines } = yield* documents.getFulfillment({ ...admin, orderId })

              yield* documents.recordDelivery({
                ...admin,
                orderId,
                warehouseId,
                deliveryDate: day,
                lines: [{ orderLineId: lines[0]!.orderLineId, quantity: "2" }],
              })

              return orderId
            })

            const orderId = yield* delivered

            const invoice = yield* billing.invoiceSalesOrder({
              ...admin,
              orderId: yield* delivered,
              invoiceDate: day,
            })

            const snapshot = yield* renders.getIssuedSnapshot({ ...admin, invoiceId: invoice.id })
            const invoiceLineId = invoice.lines[0]!.id

            const creditNote = yield* billing.creditInvoice({
              ...admin,
              invoiceId: invoice.id,
              creditDate: day,
              lines: [{ invoiceLineId, quantity: "1" }],
            })

            const openInvoice = yield* opening.loadItem({
              ...legal,
              invoiceId: uuidv7(),
              kind: "customer_invoice",
              partyId,
              number: "INV-LAMA-1",
              invoiceDate: day,
              dueDate: day,
              currency: "IDR",
              openAmount: "300",
              openedOn: day,
            })

            const payment = yield* settlement.receivePayment({
              ...legal,
              partyId,
              paymentDate: day,
              amount: "100.00",
              cashAccountId: bank.id,
              allocations: [],
            })

            const importFile = (sourceName: string, content: string) =>
              settlement.importBankStatement({
                ...legal,
                bankAccountId: bank.id,
                sourceName,
                content,
              })

            yield* importFile("a.csv", statement(`${day},Setoran,A,100.00`, `${day},Biaya,B,-6.50`))
            const repeated = yield* importFile("b.csv", statement(`${day},Biaya bank,,-6.50`))

            const { lines } = yield* settlement.bankReconciliation({
              ...legal,
              bankAccountId: bank.id,
            })

            const lineId = lines.find((line) => line.reference === "A")!.id

            const match = yield* settlement.matchBankLine({
              ...admin,
              lineId,
              paymentId: payment.id,
              amount: "40.00",
            })

            return {
              legalEntityId,
              partyId,
              supplierPartyId: seller.partyId,
              purchaseOrderId,
              purchaseOrderLineId,
              orderId,
              invoiceId: invoice.id,
              invoiceLineId,
              renderInput: yield* buildInvoiceRenderInput(snapshot!),
              creditNoteId: creditNote.id,
              openInvoiceId: openInvoice.id,
              paymentId: payment.id,
              lineId,
              matchId: match.id,
              repeatedStatementId: repeated.id,
            }
          })

          const here = yield* booksOf("PT Sini")
          const elsewhere = yield* booksOf("PT Sana")

          const role = yield* roles.create({
            ...admin,
            name: "Penagihan dan kas",
            capabilities: everything.filter(
              (capability) => tenantOnlyCapabilities([capability]).length === 0,
            ),
          })

          yield* roles.grant({
            ...admin,
            roleId: role.id,
            userAccountId: people.clerk,
            legalEntityId: here.legalEntityId,
            reason: "Jabatan",
          })

          const billOf = (scope: typeof admin, books: typeof here) => ({
            ...scope,
            purchaseOrderId: books.purchaseOrderId,
            billDate: day,
            supplierReference: uuidv7(),
            lines: [
              { purchaseOrderLineId: books.purchaseOrderLineId, quantity: "1", unitPrice: "6.00" },
            ],
          })

          const creditOf = (scope: typeof admin, books: typeof here) => ({
            ...scope,
            invoiceId: books.invoiceId,
            creditDate: day,
            lines: [{ invoiceLineId: books.invoiceLineId, quantity: "1" }],
          })

          const paymentOf = (scope: typeof admin, books: typeof here) => ({
            ...scope,
            legalEntityId: books.legalEntityId,
            partyId: books.partyId,
            paymentDate: day,
            amount,
            allocations: [{ invoiceId: books.openInvoiceId, amount }],
          })

          /** Every command about one entity. Each works once, so a refusal must not act. */
          const commandsOf = (
            scope: typeof admin,
            books: typeof here,
            run: string,
          ): ReadonlyArray<Command> => {
            const legal = { ...scope, legalEntityId: books.legalEntityId }

            const item = {
              legalEntityId: books.legalEntityId,
              kind: "customer_invoice" as const,
              partyId: books.partyId,
              number: `INV-LAMA-${run}`,
              currency: "IDR",
              invoiceDate: day,
              dueDate: day,
              openAmount: "50",
              openedOn: day,
            }

            return [
              billing.invoiceSalesOrder({ ...scope, orderId: books.orderId, invoiceDate: day }),
              billing.requestBillVariance({
                ...scope,
                billId: books.invoiceId,
                reason: "Selisih",
              }),
              billing.configureBillTolerance({
                reason: "Agreed with finance",
                ...legal,
                percent: "2",
                amount: "500000",
              }),
              billing.configureBillLookalikeRules({
                reason: "Agreed with finance",
                ...legal,
                sameNumber: "refuse",
                otherWriting: "hold",
                oneCharacter: "hold",
                sameDayTotal: "warn",
              }),
              billing.setBillException({
                ...legal,
                partyId: books.partyId,
                validTo: "1970-06-30",
                reason: "Nomor berurutan",
                lookalikes: { oneCharacter: "warn" },
              }),
              billing.endBillException({ ...legal, partyId: books.partyId, reason: "Selesai" }),
              billing.checkSupplierInvoice({
                ...legal,
                partyId: books.partyId,
                supplierReference: "INV-LAMA",
                billDate: day,
                total: "50",
              }),
              billing.billPurchaseOrder(billOf(scope, books)),
              billing.creditInvoice(creditOf(scope, books)),
              billing.applySettlement({
                ...scope,
                invoiceId: books.openInvoiceId,
                amount,
                source: { type: "test.source", id: uuidv7() },
                settledOn: day,
              }),
              billing.importArtifact({
                ...scope,
                invoiceId: books.invoiceId,
                sourceSystem: "old",
                sourceReference: run,
                filename: "invoice.pdf",
                mediaType: "application/pdf",
                content: "AQID",
              }),
              renders.stage({ ...scope, input: books.renderInput }),
              opening.checkItems({ ...scope, items: [item] }),
              opening.loadItem({
                ...scope,
                ...item,
                invoiceId: uuidv7(),
              }),
              settlement.receivePayment(paymentOf(scope, books)),
              settlement.makePayment({
                ...paymentOf(scope, books),
                partyId: books.supplierPartyId,
                allocations: [],
              }),
              settlement.listPayeeAccounts({ ...legal, partyId: books.supplierPartyId }),
              settlement.allocatePayment({
                ...scope,
                paymentId: books.paymentId,
                allocatedOn: day,
                allocations: [{ invoiceId: books.openInvoiceId, amount }],
              }),
              settlement.importBankStatement({
                ...legal,
                bankAccountId: bank.id,
                sourceName: `${run}.csv`,
                content: statement(`2026-03-11,${run},,7.00`),
              }),
              settlement.matchBankLine({
                ...scope,
                lineId: books.lineId,
                paymentId: books.paymentId,
                amount,
              }),
              settlement.reverseBankMatch({ ...scope, matchId: books.matchId }),
              settlement.decideBankRepeats({
                ...scope,
                statementId: books.repeatedStatementId,
                decision: "repeated",
              }),
            ]
          }

          const done = commandsOf(admin, here, "").map(() => null)
          const denied = done.map(() => "AuthorizationDenied")

          assert.deepStrictEqual(yield* refusals(commandsOf(clerk, elsewhere, "clerk")), denied)
          // [BIL-MISSING-1] Nor whether goods of another entity are missing.
          assert.deepStrictEqual(
            yield* refusals([
              billing.requestMissingGoods({
                ...clerk,
                clearingId: uuidv7(),
                purchaseOrderId: elsewhere.purchaseOrderId,
                outcome: "loss",
                reason: "Hilang",
                lines: [{ purchaseOrderLineId: elsewhere.purchaseOrderLineId, quantity: "1" }],
              }),
            ]),
            ["AuthorizationDenied"],
          )
          assert.deepStrictEqual(
            yield* refusals(commandsOf(as(people.stranger), here, "stranger")),
            denied,
          )

          // ---- A client-chosen id used in another entity gives nothing of what it recorded there.
          const repeated = (scope: typeof admin): ReadonlyArray<Command> => [
            billing.invoiceSalesOrder({
              ...scope,
              orderId: here.orderId,
              invoiceDate: day,
              invoiceId: elsewhere.invoiceId,
            }),
            billing.billPurchaseOrder({ ...billOf(scope, here), billId: elsewhere.invoiceId }),
            billing.creditInvoice({
              ...creditOf(scope, here),
              creditNoteId: elsewhere.creditNoteId,
            }),
            opening.loadItem({
              ...scope,
              legalEntityId: here.legalEntityId,
              invoiceId: elsewhere.openInvoiceId,
              kind: "customer_invoice",
              partyId: here.partyId,
              number: "INV-LAMA-2",
              currency: "IDR",
              invoiceDate: day,
              dueDate: day,
              openAmount: "50",
              openedOn: day,
            }),
            settlement.receivePayment({
              ...paymentOf(scope, here),
              paymentId: elsewhere.paymentId,
            }),
            settlement.matchBankLine({
              ...scope,
              matchId: elsewhere.matchId,
              lineId: here.lineId,
              paymentId: here.paymentId,
              amount,
            }),
          ]

          assert.deepStrictEqual(
            yield* refusals(repeated(clerk)),
            repeated(clerk).map(() => "AuthorizationDenied"),
          )
          // [BIL-DOC-1] [SET-BANK-3] [SET-PAY-1] Nor does it answer with another document to whoever
          // may read both.
          assert.deepStrictEqual(yield* refusals(repeated(admin)), [
            "InvoiceIssuanceConflict",
            "BillingDocumentIdInUse",
            "BillingDocumentIdInUse",
            "OpeningItemConflict",
            "SettlementIdInUse",
            "SettlementIdInUse",
          ])

          assert.deepStrictEqual(yield* refusals(commandsOf(clerk, here, "clerk")), done)
          // The refused commands changed nothing: each still works there for the admin.
          assert.deepStrictEqual(yield* refusals(commandsOf(admin, elsewhere, "admin")), done)

          // ---- What names two entities needs both, and a file without an invoice has none.
          const looseFile = (scope: typeof admin) =>
            billing.importArtifact({
              ...scope,
              sourceSystem: "old",
              sourceReference: "loose",
              filename: "note.pdf",
              mediaType: "application/pdf",
              content: "BA==",
            })

          const itemIn = (books: typeof here) => ({
            legalEntityId: books.legalEntityId,
            kind: "customer_invoice" as const,
            partyId: books.partyId,
            number: "INV-LAMA-9",
            currency: "IDR",
            invoiceDate: day,
            dueDate: day,
            openAmount: "50",
            openedOn: day,
          })

          assert.deepStrictEqual(
            yield* refusals([
              looseFile(clerk),
              looseFile(admin),
              opening.checkItems({ ...clerk, items: [itemIn(here), itemIn(elsewhere)] }),
              settlement.matchBankLine({
                ...clerk,
                lineId: here.lineId,
                paymentId: elsewhere.paymentId,
                amount,
              }),
            ]),
            ["AuthorizationDenied", null, "AuthorizationDenied", "AuthorizationDenied"],
          )
        }).pipe(
          Effect.provide(
            InvoiceRenderEvaluationLive.pipe(
              Layer.provideMerge(erpChainLayers(client, [], authorization)),
            ),
          ),
        )
      }),
    ),
  { timeout: 120_000 },
)
