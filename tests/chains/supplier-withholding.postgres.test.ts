import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import { BillingCapabilities, BillingService } from "../../erp/modules/billing/mod.ts"
import { InventoryCapabilities, InventoryService } from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { SettlementCapabilities, SettlementService } from "../../erp/modules/settlement/mod.ts"
import { TaxCapabilities, TaxService } from "../../erp/modules/tax/mod.ts"
import { runAllMigrations } from "../../erp/runtime/migrator/extensions.ts"
import {
  LocalizationIdCapabilities,
  LocalizationIdService,
  WithholdingService,
  WithholdingsLive,
} from "../../extensions/localization_id/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities } from "../../framework/modules/approvals/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const clerk = person("payables-clerk")
const reader = person("payables-reader")
const day = "2026-12-20"
const later = "2026-12-22"
const period = { from: "2026-12-01", to: "2026-12-31" }

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, {
    onSuccess: () => null,
    onFailure: (error) => ("reason" in error ? error.reason : error._tag),
  })

// [LID-WHT-1] [LID-WHT-2] [LID-WHT-3] [LID-WHT-4] [BIL-SET-1] ADR-0208
it.effect.skipIf(databaseUrl === undefined)(
  "withholds income tax from a bill for services, and gives it back when it was wrong",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runAllMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const all = [
          AccountingCapabilities,
          ApprovalCapabilities,
          BillingCapabilities,
          InventoryCapabilities,
          LocalizationIdCapabilities,
          PartyCapabilities,
          ProcurementCapabilities,
          ProductCapabilities,
          SettlementCapabilities,
          TaxCapabilities,
        ].flatMap((owner) => Object.values(owner))

        const chain = erpChainLayers(
          client,
          all.flatMap((capability) => [
            { ...clerk, tenantId, capability },
            ...(capability === LocalizationIdCapabilities.withholdingRecord ||
            capability === LocalizationIdCapabilities.setupApply
              ? []
              : [{ ...reader, tenantId, capability }]),
          ]),
        )

        const layers = Layer.merge(chain, WithholdingsLive.pipe(Layer.provide(chain)))

        yield* Effect.gen(function* () {
          const scope = { principal: clerk, tenantId }
          const ledger = yield* GeneralLedgerService
          const billing = yield* BillingService
          const settlement = yield* SettlementService
          const party = yield* PartyService
          const products = yield* ProductService
          const inventory = yield* InventoryService
          const tax = yield* TaxService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const localization = yield* LocalizationIdService
          const withholdings = yield* WithholdingService

          yield* localization.setup({ ...scope, legalEntityId })
          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Utama" })

          const input = (yield* tax.listTaxCodes(scope)).find(
            ({ direction }) => direction === "purchase",
          )!

          const liability = (yield* ledger.listChart(scope)).find(({ code }) => code === "2-1500")!

          const product = (code: string, type: "service" | "consumable") =>
            products.createProduct({ ...scope, code, name: code, type })

          const advice = yield* product("KONSULTASI", "service")
          const paper = yield* product("KERTAS", "consumable")
          const vendor = yield* party.create({ ...scope, kind: "organization", name: "PT Jasa" })
          yield* party.assignRole({ ...scope, partyId: vendor.id, role: "supplier" })

          const relationship = yield* party.createRelationship({
            ...scope,
            partyId: vendor.id,
            legalEntityId,
            kind: "supplier",
          })

          const supplier = yield* procurement.createSupplierAccount({
            ...scope,
            supplierRelationshipId: relationship.id,
          })

          /** A bill for advice of 1,000,000.50 and paper of 50,000.00, with VAT. */
          const billed = Effect.fnUntraced(function* (supplierReference: string) {
            const { purchaseOrderId } = yield* purchasing.draftPurchaseOrder({
              ...scope,
              supplierAccountId: supplier.id,
              currency: "IDR",
              lines: [
                {
                  productId: advice.id,
                  quantity: "1",
                  unitPrice: "1000000.50",
                  taxCodeId: input.id,
                },
                { productId: paper.id, quantity: "5", unitPrice: "10000.00", taxCodeId: input.id },
              ],
            })

            const { lines } = yield* purchasing.releasePurchaseOrder({
              ...scope,
              purchaseOrderId,
              idempotencyKey: supplierReference,
            })

            const received = lines.map((line) => ({
              purchaseOrderLineId: line.purchaseOrderLineId,
              quantity: line.ordered,
            }))

            yield* purchasing.receiveValued({
              ...scope,
              purchaseOrderId,
              warehouseId: main.id,
              receiptDate: day,
              lines: received,
            })

            const bill = yield* billing.billPurchaseOrder({
              ...scope,
              purchaseOrderId,
              billDate: day,
              supplierReference,
              lines: lines.map((line, index) => ({
                ...received[index]!,
                unitPrice: line.unitPrice,
              })),
            })

            return {
              bill,
              adviceLine: bill.lines.find(({ productId }) => productId === advice.id)!,
              paperLine: bill.lines.find(({ productId }) => productId === paper.id)!,
            }
          })

          const { bill, adviceLine, paperLine } = yield* billed("J-1")
          assert.strictEqual(bill.total, "1165500.56")

          const base = {
            ...scope,
            billId: bill.id,
            lineIds: [adviceLine.id],
            objectCode: "24-104-24",
            withheldOn: day,
          }

          const withhold = (
            over: Partial<Parameters<typeof withholdings.withhold>[0]> = {},
            withholdingId: string = uuidv7(),
          ) => withholdings.withhold({ ...base, withholdingId, ...over })

          // ---- The company sets the rate; a later one counts from its day.
          assert.strictEqual(yield* refusal(withhold()), "WithholdingObjectUnknown")

          const object = {
            ...scope,
            code: "24-104-24",
            name: "Jasa konsultan",
            rate: "2",
            effectiveFrom: "2026-01-01",
            doubledWithoutNumber: true,
            accountId: liability.id,
          }

          yield* withholdings.setObject(object)
          yield* withholdings.setObject({ ...object, rate: "3", effectiveFrom: "2027-01-01" })
          assert.deepStrictEqual(
            (yield* withholdings.listObjects(scope)).map(({ rate }) => rate),
            ["2.0000", "3.0000"],
          )

          // ---- Only the service line waits for a judgement.
          const waiting = (principal = clerk) =>
            withholdings
              .listUnwithheld({ principal, tenantId, legalEntityId, ...period })
              .pipe(Effect.map(({ lines }) => lines.map(({ lineId }) => lineId)))

          assert.deepStrictEqual(yield* waiting(reader), [adviceLine.id])

          assert.deepStrictEqual(
            [
              yield* refusal(withhold({ principal: reader })),
              yield* refusal(withhold({ withheldOn: "2026-12-19" })),
              yield* refusal(withhold({ lineIds: [uuidv7()] })),
              yield* refusal(withhold({ base: "1000000.51" })),
              yield* refusal(withhold({ base: "10.00" })),
              yield* refusal(withhold({ billId: uuidv7() })),
            ],
            [
              "AuthorizationDenied",
              "before_the_bill",
              "line_unknown",
              "base_above_lines",
              "nothing_to_withhold",
              "BillingDocumentNotFound",
            ],
          )

          /** What is owed to the supplier, by the bill, by aging, and by the books, and to the state. */
          const owed = (asOf = later) =>
            Effect.gen(function* () {
              const document = yield* billing.getDocument({ ...scope, invoiceId: bill.id })

              const aging = yield* settlement.aging({
                ...scope,
                legalEntityId,
                side: "payable",
                asOf,
              })

              const payable = yield* ledger.roleBalance({
                ...scope,
                legalEntityId,
                role: "payable",
                asOf,
              })

              const { rows } = yield* ledger.trialBalance({ ...scope, legalEntityId, to: asOf })
              const state = rows.find(({ accountId }) => accountId === liability.id)

              return [document.openAmount, aging.totals.total, payable.balance, state?.balance]
            })

          // ---- Twice the same request at once withholds once, doubled without an NPWP.
          const firstId = uuidv7()

          const [first, again] = yield* Effect.all([withhold({}, firstId), withhold({}, firstId)], {
            concurrency: 2,
          })

          assert.deepStrictEqual(again, first)
          assert.deepStrictEqual(
            [first.number, first.base, first.rate, first.amount],
            ["PPH/2026/00001", "1000000.50", "4.0000", "40000.00"],
          )
          assert.deepStrictEqual(yield* owed(), [
            "1125500.56",
            "1125500.56",
            "-1125500.56",
            "-40000.00",
          ])
          assert.strictEqual(
            yield* refusal(withhold({ lineIds: [paperLine.id] }, firstId)),
            "WithholdingIdInUse",
          )
          assert.strictEqual(yield* refusal(withhold()), "LineAlreadyWithheld")
          assert.deepStrictEqual(yield* waiting(), [])

          // ---- The supplier has an NPWP after all: cancel, and withhold at the normal rate.
          yield* party.attachIdentifier({
            ...scope,
            partyId: vendor.id,
            provider: "DJP",
            scheme: "NPWP",
            scope: "ID",
            value: "0098765432109000",
          })

          const cancel = (withholdingId: string, cancelledOn = later, reason = "Ada NPWP") =>
            withholdings.cancel({ ...scope, withholdingId, cancelledOn, reason })

          assert.strictEqual(yield* refusal(cancel(first.id, "2026-12-19")), "WithholdingConflict")
          const cancelled = yield* cancel(first.id)
          assert.deepStrictEqual(yield* cancel(first.id), cancelled)
          assert.strictEqual(yield* refusal(cancel(first.id, later, "Lain")), "WithholdingConflict")
          assert.deepStrictEqual(yield* owed(), ["1165500.56", "1165500.56", "-1165500.56", "0.00"])
          // The day it was withheld still says so.
          assert.strictEqual((yield* owed(day))[1], "1125500.56")
          assert.deepStrictEqual(yield* waiting(), [adviceLine.id])

          const second = yield* withhold({ withheldOn: later, base: "900000.00" })
          assert.deepStrictEqual([second.rate, second.amount], ["2.0000", "18000.00"])

          // ---- The certificate gets its number once.
          const certify = (withholdingId: string, certificateNumber: string) =>
            withholdings.recordCertificate({ ...scope, withholdingId, certificateNumber })

          assert.strictEqual(yield* refusal(certify(first.id, "2600000AA")), "WithholdingConflict")
          yield* certify(second.id, "2600000AA")
          assert.strictEqual(
            (yield* certify(second.id, "2600000AA")).certificateNumber,
            "2600000AA",
          )
          assert.strictEqual(yield* refusal(certify(second.id, "2600000AB")), "WithholdingConflict")

          // ---- The rest is what we pay.
          yield* settlement.makePayment({
            ...scope,
            legalEntityId,
            partyId: vendor.id,
            paymentDate: later,
            amount: "1147500.56",
            allocations: [{ invoiceId: bill.id, amount: "1147500.56" }],
          })
          assert.deepStrictEqual(yield* owed(), ["0.00", "0.00", "0.00", "-18000.00"])

          // ---- Nothing is left to withhold from a bill that is paid.
          assert.strictEqual(
            yield* refusal(withhold({ lineIds: [paperLine.id], withheldOn: later })),
            "SettlementExceedsOpenAmount",
          )

          // ---- After a credit note, a person says what the base is.
          const other = yield* billed("J-202")

          yield* billing.creditInvoice({
            ...scope,
            invoiceId: other.bill.id,
            creditDate: later,
            lines: [{ invoiceLineId: other.paperLine.id, quantity: "1" }],
          })

          const credited = {
            billId: other.bill.id,
            lineIds: [other.adviceLine.id],
            withheldOn: later,
          }

          assert.strictEqual(yield* refusal(withhold(credited)), "base_needed")
          const third = yield* withhold({ ...credited, base: "1000000.50" })

          assert.deepStrictEqual(
            (yield* withholdings.list({
              principal: reader,
              tenantId,
              legalEntityId,
              ...period,
            })).map(({ id }) => id),
            [first.id, second.id, third.id],
          )

          for (const statement of [
            `update localization_id.withholdings set amount = 1`,
            `update localization_id.withholdings set cancelled_on = null, cancel_reason = null, cancel_journal_entry_id = null where cancelled_on is not null`,
            `delete from localization_id.withholdings`,
            `update localization_id.withholding_lines set live = true where not live`,
          ])
            assert.strictEqual(
              yield* Effect.promise(() =>
                client.unsafe(statement).then(() => null, postgresConstraint),
              ),
              "withholding_immutable",
              statement,
            )
        }).pipe(Effect.provide(layers))
      }),
    ),
  { timeout: 120_000 },
)
