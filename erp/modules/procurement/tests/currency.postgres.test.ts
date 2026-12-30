import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import type { Sql } from "postgres"

import {
  ApprovalCapabilities,
  ApprovalService,
} from "../../../../framework/modules/approvals/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { migrationSteps } from "../../../../tests/support/migration-steps.ts"
import { postgresConstraint } from "../../../../tests/support/postgres-error.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import {
  AccountingCapabilities,
  DocumentCurrencyMismatch,
  GeneralLedgerService,
} from "../../accounting/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../../inventory/mod.ts"
import { PartyCapabilities, PartyService } from "../../party/mod.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import { TaxCapabilities } from "../../tax/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseDocumentService,
  PurchaseOrderCurrencyRequired,
  SupplierPriceCurrencyMismatch,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const buyer = { userAccountId: "currency-buyer", sessionId: "currency-buyer-session" }

const grantsFor = (tenantId: string) =>
  [
    ...Object.values(AccountingCapabilities),
    ...Object.values(ApprovalCapabilities),
    ...Object.values(InventoryCapabilities),
    ...Object.values(PartyCapabilities),
    ...Object.values(ProcurementCapabilities),
    ...Object.values(ProductCapabilities),
    ...Object.values(TaxCapabilities),
  ].map((capability) => ({ userAccountId: buyer.userAccountId, tenantId, capability }))

const refused = (client: Sql, statement: string) =>
  Effect.tryPromise({
    try: async () => await client.unsafe(statement),
    catch: (cause) => cause,
  }).pipe(Effect.flip, Effect.map(postgresConstraint))

// [PRC-CUR-1] [PRC-PO-1]
it.effect.skipIf(databaseUrl === undefined)(
  "orders and supplier prices state the legal entity's base currency, and PostgreSQL keeps it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const [warehouse] = yield* Effect.promise(
          () => client<{ id: string }[]>`
            insert into inventory.warehouses (tenant_id, legal_entity_id, name)
            values (${tenantId}, ${legalEntityId}, 'Main') returning id
          `,
        )

        yield* Effect.gen(function* () {
          const party = yield* PartyService
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const approvals = yield* ApprovalService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const scope = { principal: buyer, tenantId }

          const ledger = yield* GeneralLedgerService

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const vendor = yield* party.create({ ...scope, kind: "organization", name: "PT Vendor" })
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

          const widget = yield* products.createProduct({
            ...scope,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...scope, productId: widget.id })

          const lines = [{ productId: widget.id, quantity: "2" }]
          const priced = [{ productId: widget.id, quantity: "2", unitPrice: "3.00" }]
          const order = { ...scope, supplierAccountId: supplier.id }

          const draft = (currency: string, orderLines: typeof priced | typeof lines = priced) =>
            purchasing.draftPurchaseOrder({ ...order, currency, lines: orderLines })

          // Neither way of creating an order takes another currency than the base currency.
          assert.instanceOf(yield* Effect.flip(draft("USD")), DocumentCurrencyMismatch)
          assert.instanceOf(
            yield* Effect.flip(
              procurement.createPurchaseOrder({
                ...order,
                currency: "USD",
                lines: [{ itemId: widget.id, quantity: "1", unitPrice: "3.00" }],
              }),
            ),
            DocumentCurrencyMismatch,
          )

          // A supplier price may be in another currency, but no line is priced from it then.
          const price = (currency: string) =>
            purchasing.setSupplierPrice({
              ...order,
              productId: widget.id,
              unitPrice: "5.00",
              currency,
            })

          yield* price("USD")
          assert.instanceOf(yield* Effect.flip(draft("IDR", lines)), SupplierPriceCurrencyMismatch)
          assert.strictEqual((yield* draft("IDR")).total, "6.00")

          // Nor from a price saved before prices stated a currency.
          yield* Effect.promise(
            () => client`
              update procurement.supplier_prices set currency = null where tenant_id = ${tenantId}
            `,
          )
          assert.instanceOf(yield* Effect.flip(draft("IDR", lines)), SupplierPriceCurrencyMismatch)
          yield* price("IDR")
          const { purchaseOrderId } = yield* draft("IDR", lines)

          // A draft without a currency records one before anything else is done with it.
          const setCurrency = (currency: string | null) =>
            Effect.promise(
              () => client`
                update procurement.purchase_orders set currency = ${currency}
                where id = ${purchaseOrderId}
              `,
            )

          yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...scope,
            subjectType: "procurement.purchase_order",
            threshold: "100000.00",
            approverCapability: ProcurementCapabilities.purchaseOrderApprove,
          })

          const askApproval = purchasing.requestPurchaseApproval({ ...scope, purchaseOrderId })

          const release = purchasing.releasePurchaseOrder({
            ...scope,
            purchaseOrderId,
            idempotencyKey: "currency-release",
          })

          const confirm = procurement.confirmPurchaseOrder({
            ...scope,
            purchaseOrderId,
            idempotencyKey: "currency-release",
          })

          const steps = [Effect.asVoid(askApproval), Effect.asVoid(release), Effect.asVoid(confirm)]

          yield* setCurrency(null)

          for (const step of steps) {
            assert.instanceOf(yield* Effect.flip(step), PurchaseOrderCurrencyRequired)
          }

          assert.strictEqual(
            yield* refused(
              client,
              `update procurement.purchase_orders
               set status = 'confirmed', confirmation_idempotency_key = 'none', confirmed_at = now()
               where id = '${purchaseOrderId}'`,
            ),
            "purchase_order_confirmation_facts_check",
          )

          // Also a currency that is not the base currency stops each step.
          yield* setCurrency("USD")

          for (const step of steps) {
            assert.instanceOf(yield* Effect.flip(step), DocumentCurrencyMismatch)
          }

          const record = (currency: string) =>
            purchasing.setPurchaseOrderCurrency({ ...scope, purchaseOrderId, currency })

          yield* setCurrency(null)
          assert.instanceOf(yield* Effect.flip(record("USD")), DocumentCurrencyMismatch)
          assert.strictEqual((yield* record("IDR")).currency, "IDR")
          assert.strictEqual((yield* release).currency, "IDR")

          // Cancelling changes none of what was recorded.
          for (const change of [
            "currency = 'USD'",
            "number = 'PO/2026/99999'",
            "legal_entity_id = null",
          ]) {
            assert.strictEqual(
              yield* refused(
                client,
                `update procurement.purchase_orders set status = 'cancelled', ${change}
                 where id = '${purchaseOrderId}'`,
              ),
              "purchase_order_confirmed_immutable",
            )
          }

          // An order confirmed before currencies were recorded is replayed and received as before.
          yield* Effect.promise(
            async () =>
              await client.unsafe(`
                alter table procurement.purchase_orders
                  disable trigger purchase_order_mutation_trigger;
                update procurement.purchase_orders set currency = null
                  where id = '${purchaseOrderId}';
                set constraints all immediate;
                alter table procurement.purchase_orders
                  enable trigger purchase_order_mutation_trigger`),
          )

          const replayed = yield* release
          assert.deepStrictEqual([replayed.status, replayed.currency], ["confirmed", null])

          const received = yield* purchasing.receiveValued({
            ...scope,
            purchaseOrderId,
            warehouseId: warehouse!.id,
            receiptDate: "2026-10-03",
            lines: [{ purchaseOrderLineId: replayed.lines[0]!.purchaseOrderLineId, quantity: "1" }],
          })

          assert.strictEqual(received.stock!.lines[0]!.value, "5.00")
        }).pipe(Effect.provide(erpChainLayers(client, grantsFor(tenantId))))
      }),
    ),
  { timeout: 180_000 },
)

const id = (suffix: number) => `018f4000-0000-7000-8000-${String(suffix).padStart(12, "0")}`

// [PRC-CUR-1]
it.effect.skipIf(databaseUrl === undefined)(
  "gives drafts their legal entity and purchasing roles their reads, and guesses no currency",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { run, before, fromHere } = migrationSteps(client, "purchase_order_currency")
        yield* before
        yield* run(`
          insert into auth.tenants (id, slug) values ('${id(1)}', 'mata-uang');
          insert into identity.user_accounts (id, email) values ('${id(2)}', 'po@access.test');
          insert into "authorization".tenant_memberships (user_account_id, tenant_id)
          values ('${id(2)}', '${id(1)}');
          insert into "authorization".memberships (user_account_id, tenant_id, capability)
          values ('${id(2)}', '${id(1)}', 'procurement.purchase_order.create');
          insert into "authorization".roles (id, tenant_id, name, description, created_by)
          values ('${id(3)}', '${id(1)}', 'approver', '', 'admin'),
            ('${id(4)}', '${id(1)}', 'reader', '', 'admin');
          insert into "authorization".role_capabilities (tenant_id, role_id, capability, added_by)
          values ('${id(1)}', '${id(3)}', 'procurement.purchase_order.confirm', 'admin'),
            ('${id(1)}', '${id(4)}', 'procurement.purchase_order.read', 'admin');
          insert into party.parties (id, tenant_id, kind, name)
          values ('${id(5)}', '${id(1)}', 'organization', 'Buyer'),
            ('${id(6)}', '${id(1)}', 'organization', 'Vendor');
          insert into party.legal_entities (id, tenant_id, organization_party_id)
          values ('${id(7)}', '${id(1)}', '${id(5)}');
          insert into party.party_roles (tenant_id, party_id, role)
          values ('${id(1)}', '${id(6)}', 'supplier');
          insert into party.party_relationships (id, tenant_id, party_id, legal_entity_id, kind)
          values ('${id(8)}', '${id(1)}', '${id(6)}', '${id(7)}', 'supplier');
          insert into procurement.supplier_accounts (id, tenant_id, supplier_relationship_id)
          values ('${id(9)}', '${id(1)}', '${id(8)}');
          insert into procurement.purchase_orders (id, tenant_id, supplier_account_id, total)
          values ('${id(10)}', '${id(1)}', '${id(9)}', 5.00),
            ('${id(11)}', '${id(1)}', '${id(9)}', 5.00);
          insert into procurement.purchase_order_lines
            (tenant_id, purchase_order_id, item_id, quantity, unit_price)
          values ('${id(1)}', '${id(10)}', '${id(12)}', 1, 5.00),
            ('${id(1)}', '${id(11)}', '${id(12)}', 1, 5.00);
          update procurement.purchase_orders
          set status = 'confirmed', confirmation_idempotency_key = 'old', confirmed_at = now()
          where id = '${id(11)}'`)
        yield* fromHere

        const read = (query: string) =>
          Effect.promise(async () => (await client.unsafe(query)).map((row) => Object.values(row)))

        assert.deepStrictEqual(
          yield* read(`
            select status::text, legal_entity_id, currency
            from procurement.purchase_orders order by id`),
          [
            ["draft", id(7), null],
            ["confirmed", null, null],
          ],
        )

        assert.deepStrictEqual(
          yield* read(`
            select 'member' as holder, capability from "authorization".memberships
            union all
            select role.name, held.capability from "authorization".role_capabilities held
            join "authorization".roles role on role.id = held.role_id
            order by holder, capability`),
          [
            ["approver", "accounting.legal_entity.read"],
            ["approver", "party.party_relationship.read"],
            ["approver", "party.read"],
            ["approver", "procurement.purchase_order.confirm"],
            // Later migrations of ADR-0188 add party.read and the two below.
            ["approver", "product.product.read"],
            ["approver", "tax.tax_code.read"],
            ["member", "accounting.legal_entity.read"],
            ["member", "party.party_relationship.read"],
            ["member", "procurement.purchase_order.create"],
            ["member", "product.product.read"],
            ["member", "tax.tax_code.read"],
            ["reader", "procurement.purchase_order.read"],
          ],
        )

        // The old confirmed order can still be cancelled.
        yield* run(`
          update procurement.purchase_orders set status = 'cancelled' where id = '${id(11)}'`)
      }),
    ),
  { timeout: 180_000 },
)
