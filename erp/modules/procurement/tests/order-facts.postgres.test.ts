import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"
import type { Sql } from "postgres"

import { uuidv7 } from "../../../../framework/foundation/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { migrationSteps } from "../../../../tests/support/migration-steps.ts"
import { partial } from "../../../../tests/support/partial.ts"
import { postgresConstraint } from "../../../../tests/support/postgres-error.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { AccountingCapabilities } from "../../accounting/mod.ts"
import { PartyCapabilities, PartyService } from "../../party/mod.ts"
import { ProductCapabilities, ProductNotFound, ProductService } from "../../product/mod.ts"
import { TaxCapabilities, TaxCodeNotFound, TaxService } from "../../tax/mod.ts"
import { ProcurementCapabilities, ProcurementService, PurchaseDocumentService } from "../mod.ts"
import { estimateOrderTax } from "../src/order-facts.ts"

const databaseUrl = process.env["DATABASE_URL"]
const buyer = { userAccountId: "facts-buyer", sessionId: "facts-buyer-session" }

const grantsFor = (tenantId: string) =>
  [
    AccountingCapabilities.legalEntityRead,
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

// [PRC-PO-5]
it.effect.skipIf(databaseUrl === undefined)(
  "an order records the position, unit, and tax of its lines, and PostgreSQL keeps them",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        yield* Effect.gen(function* () {
          const party = yield* PartyService
          const products = yield* ProductService
          const tax = yield* TaxService
          const procurement = yield* ProcurementService
          const purchasing = yield* PurchaseDocumentService
          const scope = { principal: buyer, tenantId }

          yield* TestClock.setTime(Date.UTC(2026, 11, 24, 3))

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

          const flour = yield* products.createProduct({
            ...scope,
            code: "FLOUR",
            name: "Flour",
            type: "stockable",
            unitOfMeasure: "KG",
          })

          const box = yield* products.createProduct({
            ...scope,
            code: "BOX",
            name: "Box",
            type: "stockable",
            unitOfMeasure: "PCS",
          })

          const taxCode = (code: string, direction: "purchase" | "sales") =>
            tax.createTaxCode({ ...scope, code, name: code, rate: "11", direction })

          const input = yield* taxCode("PPN-M", "purchase")
          const output = yield* taxCode("PPN-K", "sales")

          yield* tax.setProductTaxDefault({
            ...scope,
            productId: flour.id,
            direction: "purchase",
            taxCodeId: input.id,
          })
          yield* tax.addTaxCodeRate({
            ...scope,
            taxCodeId: input.id,
            effectiveFrom: "2027-01-01",
            rate: "12",
          })

          const order = { ...scope, supplierAccountId: supplier.id, currency: "IDR" }

          const create = (itemIds: ReadonlyArray<string>) =>
            procurement.createPurchaseOrder({
              ...order,
              lines: itemIds.map((itemId) => ({ itemId, quantity: "3", unitPrice: "33.35" })),
            })

          assert.instanceOf(yield* Effect.flip(create([uuidv7()])), ProductNotFound)

          // Drafting shows the tax at today's rate and records none.
          const drafted = yield* purchasing.draftPurchaseOrder({
            ...order,
            lines: [
              { productId: flour.id, quantity: "3", unitPrice: "33.35" },
              { productId: box.id, quantity: "3", unitPrice: "33.35" },
            ],
          })

          assert.deepStrictEqual(
            [drafted.total, drafted.taxTotal, drafted.grandTotal],
            ["200.10", "11.01", "211.11"],
          )

          // A tax code that purchases cannot use stops the draft.
          assert.instanceOf(
            yield* Effect.flip(
              purchasing.draftPurchaseOrder({
                ...order,
                lines: [
                  {
                    productId: flour.id,
                    quantity: "1",
                    unitPrice: "1.00",
                    taxCodeId: output.id,
                  },
                ],
              }),
            ),
            TaxCodeNotFound,
          )

          const read = (purchaseOrderId: string) =>
            procurement.getPurchaseOrder({ ...scope, purchaseOrderId })

          const facts = (found: Effect.Success<ReturnType<typeof read>>) => [
            [found.taxTotal, found.grandTotal],
            ...found.lines.map((line) => [
              line.position,
              line.itemId,
              line.unitOfMeasure,
              line.taxCodeId,
              line.netAmount,
              line.taxRate,
              line.taxAmount,
            ]),
          ]

          const created = yield* create([flour.id, box.id])

          const asDraft = [
            [null, null],
            [1, flour.id, "KG", input.id, null, null, null],
            [2, box.id, "PCS", null, null, null, null],
          ]

          assert.deepStrictEqual(facts(created), asDraft)
          assert.deepStrictEqual(facts(yield* read(drafted.purchaseOrderId)), asDraft)

          const statement = (query: string) =>
            Effect.promise(async () => await client.unsafe(query))

          // The rate of the confirmation date counts, not the one the draft was shown with.
          yield* TestClock.setTime(Date.UTC(2027, 0, 2, 3))

          const confirm = (purchaseOrderId: string) =>
            procurement.confirmPurchaseOrder({
              ...scope,
              purchaseOrderId,
              idempotencyKey: `confirm-${purchaseOrderId}`,
            })

          const asConfirmed = [
            ["12.01", "212.11"],
            [1, flour.id, "KG", input.id, "100.05", "12.0000", "12.01"],
            [2, box.id, "PCS", null, "100.05", "0.0000", "0.00"],
          ]

          assert.deepStrictEqual(facts(yield* confirm(created.id)), asConfirmed)
          assert.deepStrictEqual(facts(yield* confirm(created.id)), asConfirmed)
          assert.deepStrictEqual(facts(yield* read(created.id)), asConfirmed)
          assert.deepStrictEqual(
            facts((yield* procurement.listPurchaseOrders({ ...scope, status: "confirmed" }))[0]!),
            asConfirmed,
          )

          // PostgreSQL confirms no order that lacks them.
          const bare = yield* create([box.id])
          assert.strictEqual(
            yield* refused(
              client,
              `update procurement.purchase_orders
               set status = 'confirmed', confirmation_idempotency_key = 'raw', confirmed_at = now(),
                 tax_total = 0, grand_total = total
               where id = '${bare.id}'`,
            ),
            "purchase_order_confirmation_lines_check",
          )

          // A draft whose lines lack them, as one from a server before they existed, is completed.
          yield* statement(`
            delete from procurement.purchase_order_line_terms where purchase_order_id = '${bare.id}';
            update procurement.purchase_order_lines set position = null, unit_of_measure = null
            where purchase_order_id = '${bare.id}'`)
          assert.deepStrictEqual(facts(yield* confirm(bare.id)), [
            ["0.00", "100.05"],
            [1, box.id, "PCS", null, "100.05", "0.0000", "0.00"],
          ])

          // Nothing recorded changes afterwards, also not while cancelling.
          const change = (table: string, set: string) =>
            refused(
              client,
              `update procurement.${table} set ${set}
               where ${table === "purchase_orders" ? "id" : "purchase_order_id"} = '${created.id}'`,
            )

          for (const set of [
            "tax_total = 0, grand_total = total",
            "tax_total = null, grand_total = null",
            "status = 'cancelled', tax_total = 0, grand_total = total",
          ]) {
            assert.strictEqual(
              yield* change("purchase_orders", set),
              "purchase_order_confirmed_immutable",
            )
          }

          const lineChanges = [
            ["purchase_order_lines", "position = position + 5"],
            ["purchase_order_lines", "unit_of_measure = 'TON'"],
            ["purchase_order_line_terms", "tax_code_id = null"],
            ["purchase_order_line_terms", "net_amount = 1"],
            ["purchase_order_line_terms", "tax_rate = 1"],
            ["purchase_order_line_terms", "tax_amount = 1"],
          ] as const

          const linesAreKept = Effect.forEach(lineChanges, ([table, set]) =>
            Effect.gen(function* () {
              assert.strictEqual(
                yield* change(table, set),
                "purchase_order_confirmed_lines_immutable",
              )
            }),
          )

          yield* linesAreKept
          assert.strictEqual(
            yield* refused(
              client,
              `delete from procurement.purchase_order_line_terms
               where purchase_order_id = '${created.id}'`,
            ),
            "purchase_order_confirmed_lines_immutable",
          )

          yield* procurement.cancelPurchaseOrder({ ...scope, purchaseOrderId: created.id })
          yield* linesAreKept
          assert.deepStrictEqual(facts(yield* read(created.id)), asConfirmed)
        }).pipe(Effect.provide(erpChainLayers(client, grantsFor(tenantId))))
      }),
    ),
  { timeout: 180_000 },
)

// [PRC-PO-5]
it.effect("estimates the tax of an order with more lines than Tax takes at a time", () =>
  Effect.gen(function* () {
    const parts: number[] = []

    const tax = partial<TaxService>()({
      computeTax: (input: Parameters<TaxService["computeTax"]>[0]) => {
        parts.push(input.lines.length)

        return Effect.succeed({
          lines: input.lines.map((line) => ({ ...line, rate: "10.0000", tax: "0.10" })),
          summary: [],
          totalTax: "0.00",
        })
      },
    })

    const estimate = yield* estimateOrderTax(
      tax,
      { principal: buyer, tenantId: uuidv7() },
      "2026-12-24",
      Array.from({ length: 1_001 }, (_, index) => ({
        id: `line-${index}`,
        quantity: "1",
        unitPrice: "1.00",
        taxCodeId: null,
      })),
    )

    assert.deepStrictEqual(parts, [500, 500, 1])
    assert.strictEqual(estimate.byLine.size, 1_001)
    assert.deepStrictEqual([estimate.taxTotal, estimate.grandTotal], ["100.10", "1101.10"])
  }),
)

const id = (suffix: number) => `018f5000-0000-7000-8000-${String(suffix).padStart(12, "0")}`

// [PRC-PO-5]
it.effect.skipIf(databaseUrl === undefined)(
  "gives drafts their positions and units, and leaves confirmed orders and limited roles alone",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { run, before, fromHere } = migrationSteps(client, "purchase_order_line_facts")
        yield* before
        yield* run(`
          insert into auth.tenants (id, slug) values ('${id(1)}', 'fakta-pesanan');
          insert into identity.user_accounts (id, email) values ('${id(2)}', 'facts@access.test');
          insert into "authorization".tenant_memberships (user_account_id, tenant_id)
          values ('${id(2)}', '${id(1)}');
          insert into party.parties (id, tenant_id, kind, name)
          values ('${id(5)}', '${id(1)}', 'organization', 'Buyer'),
            ('${id(6)}', '${id(1)}', 'organization', 'Vendor');
          insert into party.legal_entities (id, tenant_id, organization_party_id)
          values ('${id(7)}', '${id(1)}', '${id(5)}');
          insert into "authorization".roles (id, tenant_id, name, description, created_by)
          values ('${id(3)}', '${id(1)}', 'everywhere', '', 'admin'),
            ('${id(4)}', '${id(1)}', 'limited', '', 'admin');
          insert into "authorization".role_capabilities (tenant_id, role_id, capability, added_by)
          values ('${id(1)}', '${id(3)}', 'procurement.purchase_order.confirm', 'admin'),
            ('${id(1)}', '${id(4)}', 'procurement.purchase_order.confirm', 'admin');
          insert into "authorization".role_grants
            (tenant_id, role_id, user_account_id, legal_entity_id, reason, granted_by)
          values ('${id(1)}', '${id(4)}', '${id(2)}', '${id(7)}', 'Jabatan', 'admin');
          insert into party.party_roles (tenant_id, party_id, role)
          values ('${id(1)}', '${id(6)}', 'supplier');
          insert into party.party_relationships (id, tenant_id, party_id, legal_entity_id, kind)
          values ('${id(8)}', '${id(1)}', '${id(6)}', '${id(7)}', 'supplier');
          insert into procurement.supplier_accounts (id, tenant_id, supplier_relationship_id)
          values ('${id(9)}', '${id(1)}', '${id(8)}');
          insert into product.products (id, tenant_id, code, name, type, unit_of_measure)
          values ('${id(12)}', '${id(1)}', 'FLOUR', 'Flour', 'stockable', 'KG');
          insert into procurement.purchase_orders
            (id, tenant_id, supplier_account_id, legal_entity_id, currency, total)
          values ('${id(10)}', '${id(1)}', '${id(9)}', '${id(7)}', 'IDR', 10.00),
            ('${id(11)}', '${id(1)}', '${id(9)}', '${id(7)}', 'IDR', 5.00);
          insert into procurement.purchase_order_lines
            (id, tenant_id, purchase_order_id, item_id, quantity, unit_price)
          values ('${id(22)}', '${id(1)}', '${id(10)}', '${id(13)}', 1, 5.00),
            ('${id(21)}', '${id(1)}', '${id(10)}', '${id(12)}', 1, 5.00),
            ('${id(23)}', '${id(1)}', '${id(11)}', '${id(12)}', 1, 5.00);
          update procurement.purchase_orders
          set status = 'confirmed', confirmation_idempotency_key = 'old', confirmed_at = now()
          where id = '${id(11)}'`)
        yield* fromHere

        const read = (query: string) =>
          Effect.promise(async () => (await client.unsafe(query)).map((row) => Object.values(row)))

        // An item that is not a product has no unit to take.
        assert.deepStrictEqual(
          yield* read(`
            select id, position, unit_of_measure from procurement.purchase_order_lines order by id`),
          [
            [id(21), 1, "KG"],
            [id(22), 2, null],
            [id(23), null, null],
          ],
        )

        assert.deepStrictEqual(
          yield* read(`
            select role.name, held.capability from "authorization".role_capabilities held
            join "authorization".roles role on role.id = held.role_id
            order by role.name, held.capability`),
          [
            ["everywhere", "party.read"],
            ["everywhere", "procurement.purchase_order.confirm"],
            ["everywhere", "product.product.read"],
            ["everywhere", "tax.tax_code.read"],
            ["limited", "procurement.purchase_order.confirm"],
          ],
        )

        // The order confirmed before can still be cancelled.
        yield* run(`
          update procurement.purchase_orders set status = 'cancelled' where id = '${id(11)}'`)
      }),
    ),
  { timeout: 180_000 },
)
