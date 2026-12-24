import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import type { Sql } from "postgres"

import { runMigrations } from "../../../../framework/platform/mod.ts"
import { seedErpFixture, seedLegalEntity } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { postgresConstraint } from "../../../../tests/support/postgres-error.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { AccountingCapabilities } from "../../accounting/mod.ts"
import { PartyCapabilities, PartyService } from "../../party/mod.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import { TaxCapabilities, TaxService } from "../../tax/mod.ts"
import {
  ProcurementCapabilities,
  ProcurementService,
  PurchaseOrderDocumentSnapshot,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const buyer = { userAccountId: "snapshot-buyer", sessionId: "snapshot-buyer-session" }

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

// [PRC-PO-1] [PRC-DOC-1]
it.effect.skipIf(databaseUrl === undefined)(
  "a confirmed order keeps what it said, whatever changes afterwards",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const other = yield* Effect.promise(() => seedLegalEntity(client, tenantId, "PT Lain"))

        yield* Effect.gen(function* () {
          const party = yield* PartyService
          const products = yield* ProductService
          const tax = yield* TaxService
          const procurement = yield* ProcurementService
          const scope = { principal: buyer, tenantId }
          const run = (query: string) => Effect.promise(async () => await client.unsafe(query))

          yield* TestClock.setTime(Date.UTC(2026, 11, 24, 3))

          const vendor = yield* party.create({ ...scope, kind: "organization", name: "PT Vendor" })
          yield* party.assignRole({ ...scope, partyId: vendor.id, role: "supplier" })

          const relationship = yield* party.createRelationship({
            ...scope,
            partyId: vendor.id,
            legalEntityId,
            kind: "supplier",
          })

          yield* run(`
            insert into party.party_addresses
              (tenant_id, party_id, purpose, line1, city, country_code, is_primary)
            values
              ('${tenantId}', '${vendor.id}', 'shipping', 'Gudang 1', 'Bekasi', 'ID', true),
              ('${tenantId}', '${vendor.id}', 'billing', 'Jalan Lama 2', 'Bandung', 'ID', false),
              ('${tenantId}', '${vendor.id}', 'billing', 'Jalan Merdeka 1', 'Bandung', 'ID', true);
            insert into party.party_identifiers
              (tenant_id, party_id, provider, scheme, scope, legal_entity_id, value)
            values
              ('${tenantId}', '${vendor.id}', 'DJP', 'NPWP', 'tax', null, '0123456789012345'),
              ('${tenantId}', '${vendor.id}', 'ERP', 'VENDOR', 'own', '${legalEntityId}', 'V-1'),
              ('${tenantId}', '${vendor.id}', 'ERP', 'VENDOR', 'own', '${other.legalEntityId}',
                'V-2');
            update party.parties set document_language = 'en' where id = '${vendor.id}'`)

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

          const code = yield* tax.createTaxCode({
            ...scope,
            code: "PPN-M",
            name: "PPN Masukan",
            rate: "11",
            direction: "purchase",
          })

          yield* tax.setProductTaxDefault({
            ...scope,
            productId: flour.id,
            direction: "purchase",
            taxCodeId: code.id,
          })

          const create = procurement.createPurchaseOrder({
            ...scope,
            supplierAccountId: supplier.id,
            currency: "IDR",
            lines: [{ itemId: flour.id, quantity: "3", unitPrice: "33.35" }],
          })

          const { id: purchaseOrderId } = yield* create

          const stored = run(
            `select issued_snapshot from procurement.purchase_orders where id = '${purchaseOrderId}'`,
          ).pipe(Effect.map(([row]) => row!["issued_snapshot"]))

          assert.isNull(yield* stored)

          const confirm = procurement.confirmPurchaseOrder({
            ...scope,
            purchaseOrderId,
            idempotencyKey: "snapshot-confirm",
          })

          const confirmed = yield* confirm
          const kept = yield* stored

          const { payload, source, schemaVersion } = yield* Schema.decodeUnknownEffect(
            PurchaseOrderDocumentSnapshot,
          )(kept)

          assert.deepStrictEqual([source.id, schemaVersion], [purchaseOrderId, 2])
          assert.deepStrictEqual(
            [payload.number, payload.currency, payload.documentLanguage, payload.legalEntityId],
            [confirmed.number, "IDR", "en", legalEntityId],
          )
          // The missing address of the issuer does not stop the order.
          assert.deepStrictEqual(payload.issuer, {
            name: "Fixture Trading",
            billingAddress: null,
            identifiers: [],
          })
          assert.deepStrictEqual(
            [payload.supplier.name, payload.supplier.billingAddress?.line1],
            ["PT Vendor", "Jalan Merdeka 1"],
          )
          // Every identifier is kept with the legal entity that uses it; printing chooses.
          assert.deepStrictEqual(
            payload.supplier.identifiers.map((found) => [
              found.scheme,
              found.legalEntityId,
              found.value,
            ]),
            [
              ["NPWP", null, "0123456789012345"],
              ["VENDOR", legalEntityId, "V-1"],
              ["VENDOR", other.legalEntityId, "V-2"],
            ],
          )
          assert.deepStrictEqual(payload.lines, [
            {
              id: confirmed.lines[0]!.id,
              position: 1,
              productId: flour.id,
              productCode: "FLOUR",
              productName: "Flour",
              unitOfMeasure: "KG",
              quantity: "3",
              unitPrice: "33.35",
              taxCodeId: code.id,
              netAmount: "100.05",
              taxRate: "11.0000",
              taxAmount: "11.01",
            },
          ])
          assert.deepStrictEqual(
            [payload.total, payload.taxTotal, payload.grandTotal],
            ["100.05", "11.01", "111.06"],
          )

          yield* run(`
            update party.parties set name = 'PT Berubah', document_language = 'id'
            where id = '${vendor.id}';
            update party.party_addresses set line1 = 'Jalan Baru 9' where party_id = '${vendor.id}';
            delete from party.party_identifiers where party_id = '${vendor.id}';
            update product.products set name = 'Tepung', unit_of_measure = 'SAK'
            where id = '${flour.id}'`)
          yield* tax.addTaxCodeRate({
            ...scope,
            taxCodeId: code.id,
            effectiveFrom: "2026-12-01",
            rate: "12",
          })

          // A replay writes no second snapshot.
          assert.deepStrictEqual(yield* confirm, confirmed)
          assert.deepStrictEqual(yield* stored, kept)

          for (const change of [
            "issued_snapshot = null",
            "issued_snapshot = jsonb_set(issued_snapshot, '{payload,currency}', '\"USD\"')",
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

          yield* procurement.cancelPurchaseOrder({ ...scope, purchaseOrderId })
          assert.deepStrictEqual(yield* stored, kept)

          // PostgreSQL confirms no order without a snapshot, nor with one of another order.
          const second = yield* create

          yield* run(`
            update procurement.purchase_order_line_terms
            set net_amount = 100.05, tax_rate = 0, tax_amount = 0
            where purchase_order_id = '${second.id}'`)

          const confirmRaw = (snapshot: string) =>
            refused(
              client,
              `update procurement.purchase_orders
               set status = 'confirmed', confirmation_idempotency_key = 'raw', confirmed_at = now(),
                 tax_total = 0, grand_total = total, issued_snapshot = ${snapshot}
               where id = '${second.id}'`,
            )

          assert.strictEqual(
            yield* confirmRaw("null"),
            "purchase_order_confirmation_snapshot_check",
          )
          assert.strictEqual(
            yield* confirmRaw(
              `(select issued_snapshot from procurement.purchase_orders
                where id = '${purchaseOrderId}')`,
            ),
            "purchase_orders_issued_snapshot_check",
          )
        }).pipe(Effect.provide(erpChainLayers(client, grantsFor(tenantId))))
      }),
    ),
  { timeout: 180_000 },
)
