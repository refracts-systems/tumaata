import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AccountingCapabilities, GeneralLedgerService } from "../../erp/modules/accounting/mod.ts"
import { BillingCapabilities, BillingService } from "../../erp/modules/billing/mod.ts"
import {
  InventoryCapabilities,
  InventoryService,
  StockKeepingService,
} from "../../erp/modules/inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
} from "../../erp/modules/procurement/mod.ts"
import { ProductCapabilities, ProductService } from "../../erp/modules/product/mod.ts"
import { TaxCapabilities, TaxService } from "../../erp/modules/tax/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { ApprovalCapabilities } from "../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const buyer = { userAccountId: "service-buyer", sessionId: "service-buyer-session" }
const day = "2026-12-20"

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [PRC-COST-1] [ACC-RULE-1] ADR-0207
it.effect.skipIf(databaseUrl === undefined)(
  "buys services and supplies as a cost, next to goods on one order",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          AccountingCapabilities,
          ApprovalCapabilities,
          BillingCapabilities,
          InventoryCapabilities,
          PartyCapabilities,
          ProcurementCapabilities,
          ProductCapabilities,
          TaxCapabilities,
        ].flatMap((owner) =>
          Object.values(owner).map((capability) => ({ ...buyer, tenantId, capability })),
        )

        yield* Effect.gen(function* () {
          const scope = { principal: buyer, tenantId }
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const products = yield* ProductService
          const inventory = yield* InventoryService
          const stock = yield* StockKeepingService
          const tax = yield* TaxService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const billing = yield* BillingService

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const main = yield* inventory.createWarehouse({ ...scope, legalEntityId, name: "Main" })
          const vendor = yield* party.create({ ...scope, kind: "organization", name: "Vendor" })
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

          const product = (code: string, type: "stockable" | "consumable" | "service") =>
            products.createProduct({ ...scope, code, name: code, type })

          const widget = yield* product("WIDGET", "stockable")
          const paper = yield* product("PAPER", "consumable")
          const advice = yield* product("ADVICE", "service")
          yield* stock.registerProductItem({ ...scope, productId: widget.id })

          const vat = yield* tax.createTaxCode({
            ...scope,
            code: "IN11",
            name: "Input VAT",
            rate: "11",
            direction: "purchase",
          })

          // ---- Advice has an account of its own.
          const consulting = yield* ledger.createAccount({
            ...scope,
            code: "5600",
            name: "Consulting",
            type: "expense",
          })

          const rule = {
            ...scope,
            legalEntityId,
            role: "operating_expense",
            accountId: consulting.id,
          } as const

          assert.strictEqual(
            yield* refusal(ledger.configurePostingRule({ ...rule, productId: uuidv7() })),
            "PostingRuleProductNotFound",
          )
          assert.strictEqual(
            yield* refusal(
              ledger.configurePostingRule({ ...rule, role: "revenue", productId: advice.id }),
            ),
            "SchemaError",
          )
          yield* ledger.configurePostingRule({ ...rule, productId: advice.id })

          assert.deepStrictEqual(
            (yield* ledger.listPostingRules({ ...scope, legalEntityId }))
              .filter(({ role }) => role === "operating_expense")
              .map(({ productId }) => productId),
            [undefined, advice.id],
          )

          const { purchaseOrderId } = yield* purchasing.draftPurchaseOrder({
            ...scope,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [
              { productId: widget.id, quantity: "10", unitPrice: "6.00", taxCodeId: vat.id },
              { productId: paper.id, quantity: "5", unitPrice: "4.00", taxCodeId: vat.id },
              { productId: advice.id, quantity: "8", unitPrice: "100.00", taxCodeId: vat.id },
            ],
          })

          const { lines } = yield* purchasing.releasePurchaseOrder({
            ...scope,
            purchaseOrderId,
            idempotencyKey: "release",
          })

          const lineOf = (productId: string, quantity: string) => ({
            purchaseOrderLineId: lines.find((line) => line.productId === productId)!
              .purchaseOrderLineId,
            quantity,
          })

          const receive = (
            requested: ReadonlyArray<ReturnType<typeof lineOf>>,
            receiptId: string = uuidv7(),
          ) =>
            purchasing.receiveValued({
              ...scope,
              receiptId,
              purchaseOrderId,
              warehouseId: main.id,
              receiptDate: day,
              lines: requested,
            })

          /** Stock, supplies, consulting, received and not invoiced, and price variance. */
          const balances = Effect.gen(function* () {
            const roles = yield* Effect.forEach(
              [
                "inventory",
                "operating_expense",
                "goods_received_not_invoiced",
                "purchase_price_variance",
              ] as const,
              (role) => ledger.roleBalance({ ...scope, legalEntityId, role, asOf: day }),
            )

            const { rows } = yield* ledger.trialBalance({ ...scope, legalEntityId, to: day })
            const own = rows.find(({ accountId }) => accountId === consulting.id)

            return [...roles.map(({ balance }) => balance), own?.balance ?? "0.00"]
          })

          // ---- Goods and supplies together: only the goods move stock.
          const receiptId = uuidv7()
          const mixed = [lineOf(widget.id, "10"), lineOf(paper.id, "5")]
          const received = yield* receive(mixed, receiptId)
          assert.deepStrictEqual(
            received.stock?.lines.map(({ itemId }) => itemId),
            [widget.id],
          )
          assert.deepStrictEqual(yield* balances, ["60.00", "20.00", "-80.00", "0.00", "0.00"])

          // ---- Advice alone moves nothing. More than ordered is refused as for goods.
          const adviceId = uuidv7()
          const hours = yield* receive([lineOf(advice.id, "6")], adviceId)
          assert.isNull(hours.stock)
          assert.strictEqual(
            yield* refusal(receive([lineOf(advice.id, "3")])),
            "PurchaseReceiptQuantityExceeded",
          )
          assert.deepStrictEqual(yield* balances, ["60.00", "20.00", "-680.00", "0.00", "600.00"])

          // ---- Asking again posts nothing, also when the account of the product changed since.
          const general = (yield* ledger.listPostingRules({ ...scope, legalEntityId })).find(
            ({ role, productId }) => role === "operating_expense" && productId === undefined,
          )!

          yield* ledger.configurePostingRule({
            ...rule,
            accountId: general.accountId,
            productId: advice.id,
          })
          assert.deepStrictEqual(yield* receive([lineOf(advice.id, "6")], adviceId), hours)
          assert.deepStrictEqual(yield* receive(mixed, receiptId), received)
          yield* ledger.configurePostingRule({ ...rule, productId: advice.id })

          // ---- What was not good comes off the cost.
          const back = {
            ...scope,
            returnId: uuidv7(),
            purchaseOrderId,
            warehouseId: main.id,
            returnDate: day,
            lines: [lineOf(advice.id, "1")],
          }

          const returned = yield* purchasing.returnToSupplier(back)
          assert.isNull(returned.stock)
          assert.deepStrictEqual(yield* purchasing.returnToSupplier(back), returned)

          // ---- The bill clears what was received, whatever it was.
          const bill = yield* billing.billPurchaseOrder({
            ...scope,
            purchaseOrderId,
            billDate: day,
            supplierReference: "V-1",
            lines: [
              { ...lineOf(widget.id, "10"), unitPrice: "6.00" },
              { ...lineOf(paper.id, "5"), unitPrice: "4.00" },
              { ...lineOf(advice.id, "5"), unitPrice: "100.00" },
            ],
          })

          assert.strictEqual(bill.total, "643.80")
          assert.deepStrictEqual(yield* balances, ["60.00", "20.00", "0.00", "0.00", "500.00"])
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 120_000 },
)
