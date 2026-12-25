import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { AccountingCapabilities } from "../../erp/modules/accounting/mod.ts"
import { BillingCapabilities, BillingService } from "../../erp/modules/billing/mod.ts"
import { InventoryCapabilities, InventoryService } from "../../erp/modules/inventory/mod.ts"
import {
  PartyCapabilities,
  PartyContactService,
  PartyService,
  RegisteredPlaceService,
  RegisteredPlacesLive,
} from "../../erp/modules/party/mod.ts"
import { OrderToCashService } from "../../erp/modules/process/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../erp/modules/sales/mod.ts"
import { OrderAdvancesService, SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities, TaxService } from "../../erp/modules/tax/mod.ts"
import { runAllMigrations } from "../../erp/runtime/migrator/extensions.ts"
import {
  IndonesianIdentifierSchemesLive,
  LocalizationIdCapabilities,
  LocalizationIdService,
  TaxInvoiceService,
  TaxInvoicesNotReady,
  TaxInvoicesLive,
  UnitCodesLive,
  UnitCodeService,
} from "../../extensions/localization_id/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const clerk = person("tax-clerk")
const reader = person("tax-reader")
const day = "2026-12-20"
const period = { from: "2026-12-01", to: "2026-12-31" }

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [LID-FILE-1] [LID-FILE-2] [LID-TAX-1] [LID-UNIT-1] [LID-AUTH-1] ADR-0206
it.effect.skipIf(databaseUrl === undefined)(
  "puts complete invoices in a file for Coretax once, and records what Coretax answered",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runAllMigrations(client)
        const { tenantId, legalEntityId, organizationId } = yield* seedErpFixture(client)

        const all = [
          AccountingCapabilities,
          BillingCapabilities,
          InventoryCapabilities,
          LocalizationIdCapabilities,
          PartyCapabilities,
          ProductCapabilities,
          SalesCapabilities,
          SettlementCapabilities,
          TaxCapabilities,
        ].flatMap((owner) => Object.values(owner))

        const chain = erpChainLayers(
          client,
          all.flatMap((capability) => [
            { ...clerk, tenantId, capability },
            ...(capability === LocalizationIdCapabilities.taxInvoiceExport ||
            capability === LocalizationIdCapabilities.setupApply
              ? []
              : [{ ...reader, tenantId, capability }]),
          ]),
        )

        const base = Layer.merge(
          chain,
          RegisteredPlacesLive.pipe(
            Layer.provide(Layer.merge(chain, IndonesianIdentifierSchemesLive)),
          ),
        )

        const layers = Layer.merge(
          base,
          Layer.merge(TaxInvoicesLive, UnitCodesLive).pipe(Layer.provide(base)),
        )

        yield* Effect.gen(function* () {
          const scope = { principal: clerk, tenantId }
          const sales = yield* SalesService
          const orders = yield* SalesDocumentService
          const process = yield* OrderToCashService
          const advances = yield* OrderAdvancesService
          const billing = yield* BillingService
          const products = yield* ProductService
          const inventory = yield* InventoryService
          const party = yield* PartyService
          const contacts = yield* PartyContactService
          const places = yield* RegisteredPlaceService
          const tax = yield* TaxService
          const localization = yield* LocalizationIdService
          const taxInvoices = yield* TaxInvoiceService
          const units = yield* UnitCodeService

          yield* localization.setup({ ...scope, legalEntityId })

          const output = (yield* tax.listTaxCodes(scope)).find(
            ({ direction }) => direction === "sales",
          )!

          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })

          const identify = (partyId: string, scheme: string, value: string) =>
            party.attachIdentifier({
              ...scope,
              partyId,
              provider: "DJP",
              scheme,
              scope: "ID",
              value,
            })

          const placeOf = (partyId: string, value: string) =>
            places.add({
              ...scope,
              partyId,
              scheme: "NITKU",
              value,
              name: value.slice(-3),
              validFrom: "2026-01-01",
            })

          yield* identify(organizationId, "NPWP", "012345678901000")
          const ours = yield* placeOf(organizationId, "0012345678901000000000")

          const { id: buyerId } = yield* party.create({
            ...scope,
            kind: "organization",
            name: "PT Pembeli",
          })

          yield* party.assignRole({ ...scope, partyId: buyerId, role: "customer" })
          yield* contacts.addAddress({
            ...scope,
            partyId: buyerId,
            purpose: "billing",
            primary: true,
            line1: "Jl. Muka 1",
            city: "Jakarta",
            countryCode: "ID",
          })

          const relationship = yield* party.createRelationship({
            ...scope,
            partyId: buyerId,
            legalEntityId,
            kind: "customer",
          })

          const customer = yield* orders.createPartyCustomer({
            ...scope,
            partyRelationshipId: relationship.id,
            email: "finance@pembeli.test",
          })

          const service = yield* products.createProduct({
            ...scope,
            code: "PASANG",
            name: "Pemasangan",
            type: "service",
            unitOfMeasure: "SESI",
          })

          /** An order of ten sessions at 1,000.00 that was delivered on a day. */
          const delivered = Effect.fnUntraced(function* (deliveryDate: string, advance?: string) {
            const { id: quotationId } = yield* orders.draftQuotation({
              ...scope,
              today: day,
              customerId: customer.id,
              validUntil: day,
              currency: "IDR",
              lines: [
                {
                  productId: service.id,
                  quantity: "10",
                  listPrice: "1000.00",
                  taxCodeId: output.id,
                },
              ],
            })

            yield* orders.sendQuotation({ ...scope, quotationId })
            yield* orders.acceptQuotation({ ...scope, today: day, quotationId })
            const { orderId } = yield* orders.convertQuotation({ ...scope, quotationId })
            yield* sales.confirmOrder({
              ...scope,
              orderId,
              commandId: uuidv7(),
              correlationId: uuidv7(),
              idempotencyKey: `confirm-${orderId}`,
            })

            if (advance !== undefined)
              yield* advances.receiveForSalesOrder({
                ...scope,
                orderId,
                paymentId: uuidv7(),
                paymentDate: day,
                amount: advance,
              })

            const { lines } = yield* orders.getFulfillment({ ...scope, orderId })
            yield* process.deliverOrder({
              ...scope,
              orderId,
              warehouseId: main.id,
              deliveryDate,
              lines: [{ orderLineId: lines[0]!.orderLineId, quantity: "10" }],
            })

            return orderId
          })

          /** An invoice of such an order, with money received before it when asked. */
          const invoice = Effect.fnUntraced(function* (advance?: string) {
            const orderId = yield* delivered(day, advance)

            return yield* billing.invoiceSalesOrder({ ...scope, orderId, invoiceDate: day })
          })

          const first = yield* invoice()
          const second = yield* invoice()
          const prepaid = yield* invoice("100.00")

          const propose = (principal = clerk) =>
            taxInvoices.propose({
              principal,
              tenantId,
              legalEntityId,
              ...period,
              sellerPlaceId: ours.id,
            })

          const problems = propose().pipe(
            Effect.map(
              ({ candidates }) =>
                new Map(candidates.map((candidate) => [candidate.invoiceId, candidate.problems])),
            ),
          )

          const exporting = (
            invoices: Parameters<typeof taxInvoices.export>[0]["invoices"],
            batchId: string = uuidv7(),
            principal = clerk,
          ) =>
            taxInvoices.export({
              principal,
              tenantId,
              legalEntityId,
              batchId,
              sellerPlaceId: ours.id,
              invoices,
            })

          // ---- Everything that is missing is said at once.
          assert.deepStrictEqual((yield* problems).get(first.id), [
            "unit-without-code",
            "buyer-without-tax-number",
          ])
          assert.strictEqual((yield* problems).get(prepaid.id)?.includes("advance-received"), true)

          yield* units.set({ ...scope, unit: "SESI", code: "UM.0030" })
          assert.deepInclude(yield* units.list(scope), {
            unit: "SESI",
            code: "UM.0030",
            name: "Kegiatan",
            own: true,
          })
          assert.strictEqual(
            yield* refusal(units.set({ ...scope, unit: "SESI", code: "UM.9999" })),
            "SchemaError",
          )

          yield* identify(buyerId, "NPWP", "0098765432109000")
          assert.deepStrictEqual((yield* problems).get(first.id), ["buyer-place-missing"])
          yield* placeOf(buyerId, "0098765432109000000000")
          const branch = yield* placeOf(buyerId, "0098765432109000000001")
          assert.deepStrictEqual((yield* problems).get(first.id), ["buyer-place-unclear"])

          // ---- One incomplete invoice refuses the file.
          const chosen = { invoiceId: first.id, buyerPlaceId: branch.id }
          const refused = yield* Effect.flip(exporting([chosen, { invoiceId: second.id }]))
          assert.instanceOf(refused, TaxInvoicesNotReady)
          assert.deepStrictEqual(refused.invoices, [
            { invoiceId: second.id, problems: ["buyer-place-unclear"] },
          ])
          assert.strictEqual(
            yield* refusal(exporting([chosen], uuidv7(), reader)),
            "AuthorizationDenied",
          )

          // ---- Twice the same request at once makes one file.
          const batchId = uuidv7()

          const [file, again] = yield* Effect.all(
            [exporting([chosen], batchId), exporting([chosen], batchId)],
            { concurrency: 2 },
          )

          assert.deepStrictEqual(again, file)
          assert.deepStrictEqual(yield* taxInvoices.getBatch({ ...scope, batchId }), file)
          assert.include(file.xml, "<BuyerIDTKU>0098765432109000000001</BuyerIDTKU>")
          assert.include(file.xml, "<OtherTaxBase>9166.67</OtherTaxBase>")
          assert.include(file.xml, "<VAT>1100</VAT>")
          assert.strictEqual(
            yield* refusal(exporting([{ invoiceId: first.id }], batchId)),
            "TaxInvoiceBatchIdInUse",
          )
          assert.strictEqual(yield* refusal(exporting([chosen])), "TaxInvoiceAlreadyExported")
          assert.isFalse((yield* problems).has(first.id))

          // ---- What Coretax answered.
          const [exported] = file.taxInvoices
          const number = "04002600000000001"

          const record = (...outcomes: Parameters<typeof taxInvoices.record>[0]["outcomes"]) =>
            taxInvoices.record({ ...scope, legalEntityId, outcomes })

          const rejection = {
            taxInvoiceId: exported!.id,
            outcome: "rejected",
            reason: "NPWP pembeli tidak aktif",
          } as const

          // The second of these is unknown, so the first is not recorded either.
          assert.strictEqual(
            yield* refusal(record(rejection, { ...rejection, taxInvoiceId: uuidv7() })),
            "TaxInvoiceNotFound",
          )
          yield* record(rejection)
          assert.strictEqual((yield* record(rejection))[0]?.status, "rejected")

          const [retried] = (yield* exporting([chosen])).taxInvoices
          const numbered = { taxInvoiceId: retried!.id, outcome: "numbered" } as const

          assert.strictEqual(
            yield* refusal(record({ ...numbered, authorityNumber: "01002600000000001" })),
            "TaxInvoiceOutcomeRefused",
          )
          yield* record({ ...numbered, authorityNumber: number })
          assert.strictEqual(
            yield* refusal(record({ ...rejection, taxInvoiceId: retried!.id })),
            "TaxInvoiceOutcomeRefused",
          )

          // A number belongs to one tax invoice.
          const [other] = (yield* exporting([{ ...chosen, invoiceId: second.id }])).taxInvoices
          assert.strictEqual(
            yield* refusal(
              record({ taxInvoiceId: other!.id, outcome: "numbered", authorityNumber: number }),
            ),
            "TaxInvoiceOutcomeRefused",
          )

          yield* record({ taxInvoiceId: retried!.id, outcome: "cancelled", reason: "Batal jual" })
          assert.deepStrictEqual(
            (yield* taxInvoices.list({
              principal: reader,
              tenantId,
              legalEntityId,
              ...period,
            })).map(({ status, authorityNumber }) => [status, authorityNumber]),
            [
              ["rejected", null],
              ["cancelled", number],
              ["exported", null],
            ],
          )
          assert.isTrue((yield* problems).has(first.id))

          // ---- One tax invoice joins the deliveries of one calendar month.
          const joined = Effect.fnUntraced(function* (...days: ReadonlyArray<string>) {
            yield* Effect.forEach(days, (deliveryDate) => delivered(deliveryDate))
            const due = { ...scope, legalEntityId, customerId: customer.id, through: day }
            const { proposals } = yield* billing.proposeCombinedInvoices(due)

            const { id } = yield* billing.postCombinedInvoice({
              ...due,
              fingerprint: proposals[0]!.fingerprint,
              invoiceDate: day,
            })

            return (yield* problems).get(id)
          })

          assert.deepStrictEqual(yield* joined("2026-12-01", day), ["buyer-place-unclear"])
          assert.deepStrictEqual(yield* joined("2026-11-30", day), [
            "delivered-in-another-month",
            "buyer-place-unclear",
          ])

          for (const statement of [
            `update localization_id.tax_invoice_batches set content = ''`,
            `delete from localization_id.tax_invoice_batches`,
            `update localization_id.tax_invoices set tax_amount = 1`,
            `update localization_id.tax_invoices set status = 'numbered', authority_number = '04002600000000009', reason = null where status = 'cancelled'`,
            `delete from localization_id.tax_invoices`,
          ])
            assert.strictEqual(
              yield* Effect.promise(() =>
                client.unsafe(statement).then(() => null, postgresConstraint),
              ),
              "tax_invoice_immutable",
              statement,
            )
        }).pipe(Effect.provide(layers))
      }),
    ),
  { timeout: 120_000 },
)
