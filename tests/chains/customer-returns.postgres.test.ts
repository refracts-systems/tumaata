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
import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { TaxCapabilities, TaxService } from "../../erp/modules/tax/mod.ts"
import { omitUndefined, uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities, ApprovalService } from "../../framework/modules/approvals/mod.ts"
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

// [SAL-OBL-1] [SAL-POD-1] [SAL-RET-1] [SAL-RET-2] [SAL-RET-3] [BIL-RETURN-1] [INV-RET-1] ADR-0200
it.effect.skipIf(databaseUrl === undefined)(
  "proves a delivery, decides what was missing, and takes goods back to stock and off the invoice",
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
            SituationsCapabilities,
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
          const approvals = yield* ApprovalService
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const contacts = yield* PartyContactService
          const tax = yield* TaxService
          const situations = yield* SituationsService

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

          const item = Effect.fnUntraced(function* (code: string, serials?: ReadonlyArray<string>) {
            const { id: productId } = yield* products.createProduct({
              ...scope,
              code,
              name: code,
              type: "stockable",
            })

            yield* stock.registerProductItem({
              ...scope,
              productId,
              tracking: serials === undefined ? "none" : "serial",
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
                  quantity: String(serials?.length ?? 100),
                  unitCost: "6.00",
                  ...omitUndefined({ identity: serials && { serials } }),
                },
              ],
            })

            return productId
          })

          const widget = yield* item("WIDGET")
          const laptop = yield* item("LAPTOP", ["S1", "S2", "S3"])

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

          const deliver = (
            { orderId, orderLineId }: Order,
            quantity: string,
            serials?: ReadonlyArray<string>,
          ) =>
            process
              .deliverOrder({
                ...scope,
                orderId,
                warehouseId: main.id,
                deliveryDate: day,
                lines: [
                  {
                    orderLineId,
                    quantity,
                    ...omitUndefined({ identity: serials && { serials } }),
                  },
                ],
              })
              .pipe(Effect.map(({ delivery }) => delivery.id))

          const ask = (
            { orderLineId }: Order,
            deliveryId: string,
            origin: "customer" | "difference",
            quantity: string,
            resolution: "credit" | "replace" | "none",
            goodsBack: boolean,
          ) =>
            documents.requestReturn({
              ...scope,
              deliveryId,
              origin,
              requestedOn: later,
              reason: "Tidak sesuai",
              lines: [{ orderLineId, quantity, goodsBack, resolution }],
            })

          const receive = (
            { orderLineId }: Order,
            returnId: string,
            quantity: string,
            serials?: ReadonlyArray<string>,
          ) =>
            process.receiveReturn({
              ...scope,
              returnId,
              receiptId: uuidv7(),
              warehouseId: main.id,
              receivedOn: later,
              lines: [
                { orderLineId, quantity, ...omitUndefined({ identity: serials && { serials } }) },
              ],
            })

          const credit = (returnId: string) =>
            billing.creditReturn({ ...scope, returnId, creditDate: later })

          const invoice = ({ orderId }: Order) =>
            billing.invoiceSalesOrder({ ...scope, orderId, invoiceDate: later })

          const line = ({ orderId }: Order) =>
            documents
              .getFulfillment({ ...scope, orderId })
              .pipe(
                Effect.map(({ lines: [only] }) => [
                  only!.delivered,
                  only!.reopened,
                  only!.chargeable,
                ]),
              )

          // ---- Invoiced on delivery: ten delivered, ten invoiced, eight received.
          const first = yield* order(widget, "10")
          const delivery = yield* deliver(first, "10")
          assert.strictEqual((yield* invoice(first)).total, "111.00")

          assert.strictEqual(
            yield* refusal(ask(first, delivery, "difference", "1", "credit", false)),
            "DeliveryNotProven",
          )

          const proof = {
            ...scope,
            deliveryId: delivery,
            receivedOn: day,
            receivedBy: "Ibu Sari",
            evidence: "Surat jalan bertanda tangan",
            differences: [
              { orderLineId: first.orderLineId, received: "8", reason: "Dua dus tidak ada" },
            ],
          }

          assert.deepStrictEqual(
            [
              yield* refusal(documents.recordDeliveryProof({ ...proof, receivedOn: "2026-12-19" })),
              yield* refusal(
                documents.recordDeliveryProof({
                  ...proof,
                  differences: [{ ...proof.differences[0]!, received: "10" }],
                }),
              ),
            ],
            ["DeliveryProofInvalid", "DeliveryProofInvalid"],
          )

          const proven = yield* documents.recordDeliveryProof(proof)
          assert.deepStrictEqual(yield* documents.recordDeliveryProof(proof), proven)
          assert.strictEqual(
            yield* refusal(documents.recordDeliveryProof({ ...proof, differences: [] })),
            "DeliveryProofConflict",
          )
          assert.isTrue(
            yield* Effect.promise(() =>
              client`update sales.delivery_proof_lines set received = 9, reason = 'x'`.then(
                () => false,
                (error: { readonly constraint_name?: string }) =>
                  error.constraint_name === "delivery_outcome_immutable",
              ),
            ),
          )

          const work = documents.listOpenReturnWork({ ...scope, legalEntityId })
          assert.deepStrictEqual(
            (yield* work).differences.map(({ deliveryId, unresolved }) => [deliveryId, unresolved]),
            [[delivery, "2"]],
          )

          // ---- Situations asks for somebody, by how long the work waits (ADR-0211).
          /** The open situations of Sales after a detection at a day, by what they are about. */
          const waitingOn = Effect.fnUntraced(function* (date: string) {
            const at = `${date}T10:00:00.000Z`
            const ran = yield* situations.detect({ ...scope, legalEntityId, at })
            assert.isEmpty(
              ran.outcomes.filter(
                ({ type, status }) => type === "return_waiting" && status === "denied",
              ),
            )
            const open = yield* situations.list({ ...scope, status: "open" })

            return open.flatMap(({ type, subjectId, severity }) =>
              type === "delivery_difference" || type === "return_waiting"
                ? [[type, subjectId, severity]]
                : [],
            )
          })

          assert.deepStrictEqual(yield* waitingOn("2026-12-26"), [
            ["delivery_difference", delivery, "medium"],
          ])
          assert.deepStrictEqual(yield* waitingOn("2026-12-27"), [
            ["delivery_difference", delivery, "high"],
          ])
          assert.include(
            (yield* situations.listInbox(scope)).map(({ situationType }) => situationType),
            "delivery_difference",
          )

          // The delivery and its invoice stand as they were.
          assert.deepStrictEqual(yield* line(first), ["10", "0", "10"])

          // ---- One missing unit is delivered again and not invoiced again.
          assert.strictEqual(
            (yield* ask(first, delivery, "difference", "1", "replace", false)).status,
            "accepted",
          )
          assert.strictEqual(yield* refusal(deliver(first, "2")), "DeliveryExceedsOrder")
          assert.strictEqual(
            (yield* documents.getUndeliveredOrders({ ...scope, legalEntityId, asOf: later })).value,
            "10.00",
          )
          yield* deliver(first, "1")
          assert.deepStrictEqual(yield* line(first), ["11", "1", "10"])
          assert.strictEqual(yield* refusal(invoice(first)), "NothingToInvoice")

          // ---- The other never left: it goes back on the shelf before its credit.
          assert.strictEqual(
            yield* refusal(ask(first, delivery, "difference", "2", "credit", true)),
            "ReturnExceedsDelivery",
          )
          const stayed = yield* ask(first, delivery, "difference", "1", "credit", true)
          assert.deepStrictEqual(
            (yield* work).returns.map(({ returnId, waitsFor }) => [returnId, waitsFor]),
            [[stayed.id, "goods"]],
          )
          // The decision ends one situation, and the goods have two weeks before the next.
          assert.deepStrictEqual(yield* waitingOn("2027-01-04"), [])
          assert.deepStrictEqual(yield* waitingOn("2027-01-05"), [
            ["return_waiting", stayed.id, "medium"],
          ])
          assert.strictEqual(yield* refusal(credit(stayed.id)), "NothingToCredit")
          const back = yield* receive(first, stayed.id, "1")
          assert.strictEqual(back.stock!.lines[0]!.value, "6.00")
          assert.deepStrictEqual(yield* waitingOn("2027-01-06"), [])
          assert.strictEqual(
            yield* refusal(receive(first, stayed.id, "1")),
            "ReturnExceedsDelivery",
          )

          const balances = inventory.listStockBalances({ ...scope, warehouseId: main.id })

          const held = balances.pipe(
            Effect.map((rows) => {
              const found = rows.find((row) => row.itemId === widget)!

              return [found.onHand, found.inspection].map(Number)
            }),
          )

          assert.deepStrictEqual(yield* held, [90, 1])

          const notes = yield* credit(stayed.id)
          assert.deepStrictEqual(
            notes.map(({ total, sourceType, sourceId }) => [total, sourceType, sourceId]),
            [["11.10", "sales.customer_return", stayed.id]],
          )
          assert.deepStrictEqual(yield* credit(stayed.id), notes)
          assert.deepStrictEqual(yield* work, { differences: [], returns: [] })
          assert.strictEqual(yield* refusal(invoice(first)), "NothingToInvoice")

          // ---- A credit above the policy waits for the second function, for exactly that credit.
          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...scope,
            subjectType: "sales.customer_return",
            steps: [{ above: "20.00", approverCapability: SalesCapabilities.creditLimitConfigure }],
          })

          const large = yield* ask(first, delivery, "customer", "3", "credit", true)
          assert.deepStrictEqual([large.status, large.creditAmount], ["requested", "30.00"])
          assert.deepStrictEqual(yield* waitingOn("2027-01-07"), [
            ["return_waiting", large.id, "high"],
          ])
          const accept = documents.acceptReturn({ ...scope, today: later, returnId: large.id })
          assert.deepStrictEqual(
            [yield* refusal(accept), yield* refusal(receive(first, large.id, "1"))],
            ["ReturnApprovalRequired", "ReturnInvalidState"],
          )

          const pending = yield* approvals.getForSubject({
            ...scope,
            subjectType: "sales.customer_return",
            subjectId: large.id,
          })

          const reviewed = { principal: director, tenantId, requestId: pending!.id }
          yield* approvals.decide({ ...reviewed, decision: "approve" })
          yield* approvals.takeBackDecision(reviewed)
          assert.strictEqual(yield* refusal(accept), "ReturnApprovalRequired")
          yield* approvals.decide({ ...reviewed, decision: "approve" })
          assert.strictEqual((yield* accept).status, "accepted")
          assert.strictEqual(
            yield* refusal(approvals.takeBackDecision(reviewed)),
            "ApprovalDecisionUsed",
          )
          // Units on the way back cannot be asked for twice.
          assert.strictEqual(
            yield* refusal(ask(first, delivery, "customer", "6", "none", false)),
            "ReturnExceedsDelivery",
          )

          yield* receive(first, large.id, "2")
          assert.deepStrictEqual(
            (yield* credit(large.id)).map(({ total }) => total),
            ["22.20"],
          )
          yield* documents.closeReturn({ ...scope, returnId: large.id })
          assert.strictEqual(yield* refusal(receive(first, large.id, "1")), "ReturnInvalidState")

          const obligations = yield* documents.getObligations({ ...scope, orderId: first.orderId })
          assert.deepStrictEqual(
            obligations.lines
              .filter(({ deliveryId }) => deliveryId === delivery)
              .map(({ received, unresolved, returnable }) => [received, unresolved, returnable]),
            [["8", "0", "6"]],
          )
          assert.deepStrictEqual(yield* line(first), ["11", "1", "7"])

          const standing = documents.getCreditStanding({ ...scope, customerId: customer.id })
          assert.deepStrictEqual(
            yield* standing.pipe(
              Effect.map(({ receivableBalance, confirmedNotInvoiced }) => [
                receivableBalance,
                confirmedNotInvoiced,
              ]),
            ),
            ["77.70", "0.00"],
          )

          // ---- Seven units sold at 10.00; eight at a cost of 6.00, since one was lost on the way.
          const balanceOf = (role: "revenue" | "cost_of_goods_sold") =>
            ledger
              .roleBalance({ ...scope, legalEntityId, role, asOf: later })
              .pipe(Effect.map(({ balance }) => balance.replace("-", "")))

          const value = (yield* stock.valuation({ ...scope, legalEntityId })).rows.find(
            ({ itemId }) => itemId === widget,
          )

          assert.deepStrictEqual([value?.quantity, value?.value], ["92", "552.00"])
          assert.deepStrictEqual(
            [yield* balanceOf("revenue"), yield* balanceOf("cost_of_goods_sold")],
            ["70.00", "48.00"],
          )

          // ---- Invoiced on proof: what is not proven waits, and what is found later is invoiced.
          yield* documents.setInvoicingTerms({
            ...scope,
            customerId: customer.id,
            basis: "proof",
            cadence: "order",
          })
          const second = yield* order(widget, "5")
          yield* documents.setInvoicingTerms({
            ...scope,
            customerId: customer.id,
            basis: "delivery",
            cadence: "order",
          })
          const proving = yield* deliver(second, "5")
          assert.strictEqual(yield* refusal(invoice(second)), "NothingToInvoice")
          assert.strictEqual(
            yield* refusal(ask(second, proving, "customer", "1", "credit", true)),
            "DeliveryNotProven",
          )
          yield* documents.recordDeliveryProof({
            ...proof,
            deliveryId: proving,
            differences: [{ orderLineId: second.orderLineId, received: "4", reason: "Kurang" }],
          })
          assert.strictEqual((yield* invoice(second)).total, "44.40")
          yield* ask(second, proving, "difference", "1", "none", false)
          assert.strictEqual((yield* invoice(second)).total, "11.10")

          // Two invoices, one return: the newest is credited first, each by its own note.
          const both = yield* ask(second, proving, "customer", "2", "credit", false)
          assert.deepStrictEqual(
            (yield* credit(both.id)).map(({ total }) => total),
            ["11.10", "11.10"],
          )

          // ---- Only the serials that left come back, once.
          const third = yield* order(laptop, "2")
          // What was returned and credited does not hide the value of an order that is still open.
          assert.strictEqual((yield* standing).confirmedNotInvoiced, "20.00")
          const shipped = yield* deliver(third, "2", ["S1", "S2"])
          const swap = yield* ask(third, shipped, "customer", "1", "replace", true)
          assert.deepStrictEqual(
            [
              yield* refusal(receive(third, swap.id, "1", ["S3"])),
              yield* refusal(receive(third, swap.id, "1")),
            ],
            ["ReturnedStockNotIssued", "TrackedIdentityRequired"],
          )
          yield* receive(third, swap.id, "1", ["S2"])
          yield* deliver(third, "1", ["S3"])
          assert.deepStrictEqual(yield* line(third), ["3", "1", "2"])

          // ---- A refused request and a withdrawn one leave everything as it was.
          yield* ask(third, shipped, "customer", "1", "none", false)
          const asked = yield* ask(first, delivery, "customer", "3", "credit", false)
          yield* documents.cancelReturn({ ...scope, returnId: asked.id })
          assert.deepStrictEqual(yield* line(first), ["11", "1", "7"])
          assert.strictEqual(
            yield* refusal(documents.closeReturn({ ...scope, returnId: asked.id })),
            "ReturnInvalidState",
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  180_000,
)
