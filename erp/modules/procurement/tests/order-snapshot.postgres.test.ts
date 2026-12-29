import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import type { Sql } from "postgres"

import { startingForm } from "../../../../framework/foundation/document-template/mod.ts"
import { DocumentTemplateService } from "../../../../framework/modules/document-templates/mod.ts"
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
  PurchaseDocumentService,
  PurchaseOrderLayout,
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

/** A supplier with addresses and identifiers, a taxed product, and the command to order it. */
const orderFixture = Effect.fnUntraced(function* (
  client: Sql,
  entity: {
    readonly tenantId: string
    readonly legalEntityId: string
    readonly otherEntityId: string
  },
) {
  const { tenantId, legalEntityId, otherEntityId } = entity
  const party = yield* PartyService
  const products = yield* ProductService
  const tax = yield* TaxService
  const procurement = yield* ProcurementService
  const scope = { principal: buyer, tenantId }
  const run = (query: string) => Effect.promise(async () => await client.unsafe(query))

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
      ('${tenantId}', '${vendor.id}', 'ERP', 'VENDOR', 'own', '${otherEntityId}',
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

  return { vendor, flour, code, create }
})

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
          const tax = yield* TaxService
          const procurement = yield* ProcurementService
          const scope = { principal: buyer, tenantId }
          const run = (query: string) => Effect.promise(async () => await client.unsafe(query))

          yield* TestClock.setTime(Date.UTC(2026, 11, 24, 3))

          const { vendor, flour, code, create } = yield* orderFixture(client, {
            tenantId,
            legalEntityId,
            otherEntityId: other.legalEntityId,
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
              description: null,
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
            insert into product.product_changes (tenant_id, product_id, name_before, active_before, reason, changed_by)
            select tenant_id, id, name, active, 'Ganti nama', 'test' from product.products where id = '${flour.id}';
            update product.products set name = 'Tepung' where id = '${flour.id}'`)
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

// [PRC-DOC-2]
it.effect.skipIf(databaseUrl === undefined)(
  "an order prints as what it is: draft, official, cancelled, or an unofficial copy",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const other = yield* Effect.promise(() => seedLegalEntity(client, tenantId, "PT Lain"))

        yield* Effect.gen(function* () {
          const procurement = yield* ProcurementService
          const documents = yield* PurchaseDocumentService
          const scope = { principal: buyer, tenantId }
          const run = (query: string) => Effect.promise(async () => await client.unsafe(query))

          yield* TestClock.setTime(Date.UTC(2026, 11, 24, 3))

          const { vendor, create } = yield* orderFixture(client, {
            tenantId,
            legalEntityId,
            otherEntityId: other.legalEntityId,
          })

          const { id: purchaseOrderId } = yield* create
          const print = documents.printPurchaseOrder({ ...scope, purchaseOrderId })

          const rename = (name: string) =>
            run(`update party.parties set name = '${name}' where id = '${vendor.id}'`)

          // A draft follows the current data, and its tax is an estimate at the rate of today.
          assert.strictEqual((yield* print).supplier.name, "PT Vendor")
          yield* rename("PT Draf")

          const draft = yield* print

          assert.deepStrictEqual(
            [draft.source, draft.status, draft.number, draft.supplier.name, draft.notRecorded],
            ["draft", "draft", null, "PT Draf", []],
          )
          assert.deepStrictEqual(
            [draft.total, draft.taxTotal, draft.grandTotal, draft.lines[0]?.productCode],
            ["100.05", "11.01", "111.06", "FLOUR"],
          )

          const confirmed = yield* procurement.confirmPurchaseOrder({
            ...scope,
            purchaseOrderId,
            idempotencyKey: "print-confirm",
          })

          yield* rename("PT Berubah")

          const official = yield* print

          assert.deepStrictEqual(
            [official.source, official.status, official.number, official.supplier.name],
            ["snapshot", "confirmed", confirmed.number, "PT Draf"],
          )
          // The number another legal entity uses for this supplier is not printed.
          assert.deepStrictEqual(
            official.supplier.identifiers.map(({ value }) => value),
            ["0123456789012345", "V-1"],
          )

          yield* procurement.cancelPurchaseOrder({ ...scope, purchaseOrderId })
          assert.deepStrictEqual(yield* print, { ...official, status: "cancelled" })

          // The snapshot is enough for a reader of orders; a draft also reads parties and products.
          const reader = { userAccountId: "order-reader", sessionId: "order-reader" }
          const { id: draftId } = yield* create

          assert.deepStrictEqual(
            yield* documents.printPurchaseOrder({ principal: reader, tenantId, purchaseOrderId }),
            yield* print,
          )
          assert.strictEqual(
            (yield* documents
              .printPurchaseOrder({ principal: reader, tenantId, purchaseOrderId: draftId })
              .pipe(Effect.flip))._tag,
            "AuthorizationDenied",
          )

          const copies = run(`
            select printed_by, not_recorded from procurement.purchase_order_unofficial_prints
            where purchase_order_id = '${purchaseOrderId}' order by id`)

          assert.lengthOf(yield* copies, 0)

          // An order that recorded its tax but kept no snapshot still states that tax.
          yield* run(`
            alter table procurement.purchase_orders disable trigger user;
            update procurement.purchase_orders set issued_snapshot = null
            where id = '${purchaseOrderId}';
            alter table procurement.purchase_orders enable trigger user`)

          const taxed = yield* print

          assert.deepStrictEqual(
            [taxed.source, taxed.taxTotal, taxed.grandTotal, taxed.lines[0]?.taxAmount],
            ["unofficial", "11.01", "111.06", "11.01"],
          )
          assert.deepStrictEqual(taxed.notRecorded, [])

          // The order as an older one was: confirmed before any of this was recorded.
          yield* run(`
            alter table procurement.purchase_orders disable trigger user;
            alter table procurement.purchase_order_lines disable trigger user;
            alter table procurement.purchase_order_line_terms disable trigger user;
            update procurement.purchase_orders
            set issued_snapshot = null, currency = null, legal_entity_id = null, number = null,
              tax_total = null, grand_total = null
            where id = '${purchaseOrderId}';
            update procurement.purchase_order_lines set position = null, unit_of_measure = null
            where purchase_order_id = '${purchaseOrderId}';
            delete from procurement.purchase_order_line_terms
            where purchase_order_id = '${purchaseOrderId}';
            alter table procurement.purchase_orders enable trigger user;
            alter table procurement.purchase_order_lines enable trigger user;
            alter table procurement.purchase_order_line_terms enable trigger user`)

          const unofficial = yield* print

          assert.deepStrictEqual(
            [unofficial.source, unofficial.issuer, unofficial.supplier.name, unofficial.taxTotal],
            ["unofficial", null, "PT Berubah", null],
          )
          // Identifiers of one legal entity are left out when the order names none.
          assert.deepStrictEqual(
            unofficial.supplier.identifiers.map(({ value }) => value),
            ["0123456789012345"],
          )
          assert.deepStrictEqual(unofficial.notRecorded, [
            "number",
            "currency",
            "issuer",
            "position",
            "unit",
            "tax",
          ])
          assert.deepStrictEqual(
            (yield* copies).map((row) => [row["printed_by"], row["not_recorded"]]),
            [
              [buyer.userAccountId, []],
              [buyer.userAccountId, unofficial.notRecorded],
            ],
          )

          for (const change of ["update", "delete"]) {
            assert.strictEqual(
              yield* refused(
                client,
                change === "update"
                  ? "update procurement.purchase_order_unofficial_prints set printed_by = 'x'"
                  : "delete from procurement.purchase_order_unofficial_prints",
              ),
              "purchase_order_unofficial_prints_append_only",
            )
          }

          const stranger = { userAccountId: "stranger", sessionId: "stranger" }

          assert.strictEqual(
            (yield* documents
              .printPurchaseOrder({ principal: stranger, tenantId, purchaseOrderId })
              .pipe(Effect.flip))._tag,
            "AuthorizationDenied",
          )
          assert.lengthOf(yield* copies, 2)
        }).pipe(
          Effect.provide(
            erpChainLayers(client, [
              ...grantsFor(tenantId),
              {
                userAccountId: "order-reader",
                tenantId,
                capability: ProcurementCapabilities.purchaseOrderRead,
              },
            ]),
          ),
        )
      }),
    ),
  { timeout: 180_000 },
)

// [PRC-FORM-1]
it.effect.skipIf(databaseUrl === undefined)(
  "an order prints in the form of the layout it was confirmed with, marked when it is not official",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const other = yield* Effect.promise(() => seedLegalEntity(client, tenantId, "PT Lain"))

        yield* Effect.gen(function* () {
          const procurement = yield* ProcurementService
          const documents = yield* PurchaseDocumentService
          const templates = yield* DocumentTemplateService
          const layouts = yield* PurchaseOrderLayout
          const scope = { principal: buyer, tenantId }
          const document = { ...scope, documentType: "procurement.purchase_order" }

          yield* TestClock.setTime(Date.UTC(2026, 11, 24, 3))

          const { create } = yield* orderFixture(client, {
            tenantId,
            legalEntityId,
            otherEntityId: other.legalEntityId,
          })

          const { id: purchaseOrderId } = yield* create

          const print = documents
            .printPurchaseOrder({ ...scope, purchaseOrderId })
            .pipe(Effect.map(({ form }) => form))

          assert.isNull(yield* print)
          const { contract, frame } = yield* templates.fields(document)

          const template = yield* templates.create({
            ...document,
            name: "Pesanan",
            draft: startingForm(contract, frame),
          })

          const publish = templates.publish({
            ...document,
            templateId: template.id,
            expectedRevision: 1,
          })

          const layoutWith = (formVersionId: string, expectedVersion: number) =>
            layouts.saveLayout({
              ...scope,
              legalEntityId,
              expectedVersion,
              settings: {
                headerText: null,
                footerText: null,
                fields: [],
                columns: ["product_name"],
                paperSize: "A4",
                formVersionId,
              },
            })

          const first = yield* publish
          yield* layoutWith(first.id, 0)

          const Marked = Schema.Struct({ mark: Schema.NullOr(Schema.String) })

          const printed = Effect.fnUntraced(function* () {
            const form = yield* print
            const { mark } = yield* Schema.decodeUnknownEffect(Marked)(form?.document)

            return [form?.versionId, mark]
          })

          // The supplier reads English, and so does the mark.
          assert.deepStrictEqual(yield* printed(), [first.id, "DRAFT"])

          yield* procurement.confirmPurchaseOrder({
            ...scope,
            purchaseOrderId,
            idempotencyKey: "form-confirm",
          })

          // A newer layout is for the next order; this one keeps the version it was confirmed with.
          const second = yield* publish
          yield* layoutWith(second.id, 1)
          assert.deepStrictEqual(yield* printed(), [first.id, null])

          // The color of the company at the confirmation, not the one it chose since (ADR-0271).
          assert.notInclude(JSON.stringify(yield* print), "#1f5a4b")
          yield* Effect.promise(
            () => client`
              insert into party.legal_entity_document_colors
                (tenant_id, legal_entity_id, color, set_by, set_at)
              values
                (${tenantId}, ${legalEntityId}, '#1f5a4b', 'x', '2026-12-01'),
                (${tenantId}, ${legalEntityId}, '#7a2e3d', 'x', '2026-12-25')
            `,
          )
          const colored = JSON.stringify(yield* print)
          assert.include(colored, "#1f5a4b")
          assert.notInclude(colored, "#7a2e3d")
          assert.strictEqual(
            yield* refused(
              client,
              `update procurement.purchase_orders set print_layout_version_id = null
               where id = '${purchaseOrderId}'`,
            ),
            "purchase_order_confirmed_immutable",
          )

          yield* procurement.cancelPurchaseOrder({ ...scope, purchaseOrderId })
          assert.deepStrictEqual(yield* printed(), [first.id, "CANCELLED"])
        }).pipe(Effect.provide(erpChainLayers(client, grantsFor(tenantId))))
      }),
    ),
  { timeout: 180_000 },
)
