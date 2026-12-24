import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import {
  ProductCapabilities,
  ProductFields,
  ProductService,
} from "../../erp/modules/product/mod.ts"
import {
  SalesCapabilities,
  SalesCustomerFields,
  SalesDocumentService,
} from "../../erp/modules/sales/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { AuthorizationDenied } from "../../framework/modules/authorization/mod.ts"
import {
  CustomFieldNotDefined,
  CustomFieldReferenceNotReleased,
  type CustomFieldValuesType,
  CustomFieldFilterTooBroad,
  CustomFieldValueInvalid,
} from "../../framework/modules/custom-fields/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { migrationSteps } from "../support/migration-steps.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const admin = { userAccountId: "reference-admin", sessionId: "reference-admin-session" }
const clerk = { userAccountId: "reference-clerk", sessionId: "reference-clerk-session" }

// ADR-0176: a field names documents of another module, and a choice keeps its codes.
it.effect.skipIf(databaseUrl === undefined)(
  "checks references in the document's scope, shows labels to those who may see them, and retires options",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...[PartyCapabilities, ProductCapabilities, SalesCapabilities]
            .flatMap((capabilities) => Object.values(capabilities))
            .map((capability) => ({ userAccountId: admin.userAccountId, tenantId, capability })),
          // The clerk works with customers but may not look at parties.
          ...[SalesCapabilities.customerRead, ProductCapabilities.productRead].map(
            (capability) => ({ userAccountId: clerk.userAccountId, tenantId, capability }),
          ),
        ]

        yield* Effect.gen(function* () {
          const parties = yield* PartyService
          const products = yield* ProductService
          const fields = yield* SalesCustomerFields
          const productFields = yield* ProductFields
          const documents = yield* SalesDocumentService
          const scope = { principal: admin, tenantId }

          const organization = (name: string) =>
            parties.create({ ...scope, kind: "organization", name })

          const relate = (partyId: string) =>
            parties.assignRole({ ...scope, partyId, role: "customer" }).pipe(
              Effect.andThen(
                parties.createRelationship({
                  ...scope,
                  partyId,
                  legalEntityId,
                  kind: "customer",
                }),
              ),
            )

          const buyer = yield* organization("PT Pembeli")
          const parent = yield* organization("PT Induk 100%")
          const stranger = yield* organization("PT Induk Asing")
          const relationship = yield* relate(buyer.id)
          yield* relate(parent.id)

          const customer = yield* documents.createPartyCustomer({
            ...scope,
            partyRelationshipId: relationship.id,
            email: "finance@pembeli.test",
          })

          const product = (code: string) =>
            products.createProduct({ ...scope, code, name: `Produk ${code}`, type: "stockable" })

          const first = yield* product("P-1")
          const second = yield* product("P-2")
          const onCustomer = { ...scope, documentId: customer.id }

          // ---- Definitions: a target has to be released, and only a reference holds several.
          const parentField = { ...scope, key: "parent", label: "Perusahaan induk" }

          assert.instanceOf(
            yield* Effect.flip(
              fields.defineField({
                ...parentField,
                kind: "reference",
                referenceTarget: "sales.customer",
              }),
            ),
            CustomFieldReferenceNotReleased,
          )
          assert.instanceOf(
            yield* Effect.flip(fields.defineField({ ...parentField, kind: "text", many: true })),
            CustomFieldValueInvalid,
          )

          yield* fields.defineField({
            ...parentField,
            kind: "reference",
            referenceTarget: "party.party",
          })

          const usual = yield* fields.defineField({
            ...scope,
            key: "usual_products",
            label: "Produk langganan",
            kind: "reference",
            referenceTarget: "product.product",
            many: true,
          })

          assert.deepStrictEqual(
            [usual.referenceTarget, usual.many, usual.choices, usual.options],
            ["product.product", true, null, null],
          )

          // ---- Writes: an active document in the customer's legal entity.
          const values = { parent: parent.id, usual_products: [second.id, first.id] }

          assert.deepStrictEqual(yield* fields.setValues({ ...onCustomer, values }), values)

          const refused: ReadonlyArray<CustomFieldValuesType> = [
            { parent: stranger.id },
            { parent: uuidv7() },
            { parent: first.id },
            { parent: "PT Induk" },
            { parent: [parent.id] },
            { usual_products: first.id },
            { usual_products: [first.id, first.id] },
            { usual_products: [first.id, parent.id] },
            { usual_products: [] },
            { usual_products: Array.from({ length: 21 }, () => uuidv7()) },
          ]

          for (const unfit of refused) {
            assert.instanceOf(
              yield* Effect.flip(fields.setValues({ ...onCustomer, values: unfit })),
              CustomFieldValueInvalid,
            )
          }

          // ---- Lists filter by exact values, all at once, and only by the three kinds.
          const matching = (filters: Readonly<Record<string, string | boolean>>) =>
            fields.filterDocuments({ ...scope, filters })

          assert.deepStrictEqual(yield* matching({ parent: parent.id, usual_products: first.id }), [
            customer.id,
          ])
          assert.deepStrictEqual(yield* matching({ usual_products: parent.id }), [])
          assert.deepStrictEqual(
            yield* matching({ parent: buyer.id, usual_products: first.id }),
            [],
          )

          yield* fields.defineField({ ...scope, key: "note", label: "Catatan", kind: "text" })
          assert.instanceOf(yield* Effect.flip(matching({ note: "x" })), CustomFieldValueInvalid)
          assert.instanceOf(yield* Effect.flip(matching({ nothing: "x" })), CustomFieldNotDefined)

          yield* Effect.promise(
            async () =>
              await client`
              insert into custom_fields.custom_field_values
                (tenant_id, document_type, document_id, key, value, filterable)
              select ${tenantId}, 'sales.customer', uuidv7(), 'parent',
                to_jsonb(${buyer.id}::text), true
              from generate_series(1, 1001)`,
          )
          assert.instanceOf(
            yield* Effect.flip(matching({ parent: buyer.id })),
            CustomFieldFilterTooBroad,
          )

          // ---- Labels in the stored order; without the right, only that a value is set.
          assert.deepStrictEqual(yield* fields.getReferences(onCustomer), {
            parent: [{ id: parent.id, label: "PT Induk 100%", active: true }],
            usual_products: [
              { id: second.id, label: "P-2 Produk P-2", active: true },
              { id: first.id, label: "P-1 Produk P-1", active: true },
            ],
          })

          const seenByClerk = yield* fields.getReferences({ ...onCustomer, principal: clerk })

          assert.deepStrictEqual(seenByClerk["parent"], [
            { id: parent.id, label: null, active: null },
          ])
          assert.strictEqual(seenByClerk["usual_products"]?.[0]?.label, "P-2 Produk P-2")

          // ---- Candidates: active, in scope, and the text is not a pattern.
          const candidates = (key: string, search: string) =>
            fields
              .searchCandidates({ ...onCustomer, key, search })
              .pipe(Effect.map((found) => found.map(({ label }) => label)))

          assert.deepStrictEqual(yield* candidates("parent", "induk"), ["PT Induk 100%"])
          assert.deepStrictEqual(yield* candidates("parent", "100"), ["PT Induk 100%"])
          assert.deepStrictEqual(yield* candidates("usual_products", "p-1"), ["P-1 Produk P-1"])
          assert.instanceOf(yield* Effect.flip(candidates("nothing", "")), CustomFieldNotDefined)
          assert.instanceOf(
            yield* Effect.flip(
              fields.searchCandidates({
                ...onCustomer,
                principal: clerk,
                key: "parent",
                search: "",
              }),
            ),
            AuthorizationDenied,
          )

          // ---- A deactivated product stays where it is, with its label, but is not chosen again.
          yield* products.changeProduct({
            ...scope,
            productId: first.id,
            active: false,
            reason: "Tidak dijual lagi",
          })

          assert.deepStrictEqual(
            (yield* fields.setValues({ ...onCustomer, values: { usual_products: [first.id] } }))[
              "usual_products"
            ],
            [first.id],
          )
          assert.deepStrictEqual((yield* fields.getReferences(onCustomer))["usual_products"], [
            { id: first.id, label: "P-1 Produk P-1", active: false },
          ])
          yield* fields.setValues({ ...onCustomer, values: { usual_products: [second.id] } })
          assert.instanceOf(
            yield* Effect.flip(
              fields.setValues({ ...onCustomer, values: { usual_products: [first.id] } }),
            ),
            CustomFieldValueInvalid,
          )

          // ---- A product has no legal entity: any active relationship makes a party active.
          yield* productFields.defineField({
            ...scope,
            key: "maker",
            label: "Pembuat",
            kind: "reference",
            referenceTarget: "party.party",
          })
          yield* productFields.setValues({
            ...scope,
            documentId: second.id,
            values: { maker: parent.id },
          })

          // ---- Options: the code is stored, the label can change, and a retired one is kept.
          yield* fields.defineField({
            ...scope,
            key: "segment",
            label: "Segmen",
            kind: "choice",
            options: [
              { code: "retail", label: "Ritel" },
              { code: "project", label: "Proyek" },
            ],
          })
          yield* fields.setValues({ ...onCustomer, values: { segment: "retail" } })

          const usage = yield* fields.countUsage(scope)
          assert.deepStrictEqual(usage.find((field) => field.key === "segment")?.options, [
            { code: "retail", documents: 1 },
            { code: "project", documents: 0 },
          ])

          const changed = yield* fields.changeOptions({
            ...scope,
            key: "segment",
            options: [
              { code: "retail", label: "Toko", retired: true },
              { code: "online", label: "Daring" },
            ],
          })

          assert.deepStrictEqual(changed.choices, ["project", "online"])
          assert.deepStrictEqual(changed.options, [
            { code: "retail", label: "Toko", retired: true },
            { code: "project", label: "Proyek", retired: false },
            { code: "online", label: "Daring", retired: false },
          ])

          assert.strictEqual(
            (yield* fields.setValues({ ...onCustomer, values: { segment: "retail" } }))["segment"],
            "retail",
          )
          yield* fields.setValues({ ...onCustomer, values: { segment: "online" } })
          assert.instanceOf(
            yield* Effect.flip(fields.setValues({ ...onCustomer, values: { segment: "retail" } })),
            CustomFieldValueInvalid,
          )
          assert.instanceOf(
            yield* Effect.flip(
              fields.changeOptions({
                ...scope,
                key: "parent",
                options: [{ code: "x", label: "X" }],
              }),
            ),
            CustomFieldValueInvalid,
          )
          assert.instanceOf(
            yield* Effect.flip(
              fields.changeOptions({
                principal: clerk,
                tenantId,
                key: "segment",
                options: [{ code: "x", label: "X" }],
              }),
            ),
            AuthorizationDenied,
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 120_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "gives the options defined before codes their text as code and label, in order",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { run, before, fromHere } = migrationSteps(client, "custom_field_references")
        yield* before
        yield* run(`
          insert into auth.tenants (id, slug)
          values ('018f3000-0000-7000-8000-000000000001', 'bidang');
          insert into custom_fields.custom_field_definitions
            (tenant_id, document_type, key, label, kind, choices)
          values
            ('018f3000-0000-7000-8000-000000000001', 'sales.customer', 'tier', 'Tier', 'choice',
              '["Gold", "Silver"]'),
            ('018f3000-0000-7000-8000-000000000001', 'sales.customer', 'note', 'Note', 'text', null);
          insert into custom_fields.custom_field_values
            (tenant_id, document_type, document_id, key, value)
          select '018f3000-0000-7000-8000-000000000001', 'sales.customer',
            '018f3000-0000-7000-8000-000000000002', key, '"Gold"'
          from custom_fields.custom_field_definitions`)
        yield* fromHere

        const rows = yield* Effect.promise(
          async () =>
            await client`select key, choices from custom_fields.custom_field_definitions order by key`,
        )

        assert.deepStrictEqual(
          rows.map((row) => [row["key"], row["choices"]]),
          [
            ["note", null],
            [
              "tier",
              [
                { code: "Gold", label: "Gold", retired: false },
                { code: "Silver", label: "Silver", retired: false },
              ],
            ],
          ],
        )

        const values = yield* Effect.promise(
          async () =>
            await client`select key, filterable from custom_fields.custom_field_values order by key`,
        )

        assert.deepStrictEqual(
          values.map((row) => [row["key"], row["filterable"]]),
          [
            ["note", false],
            ["tier", true],
          ],
        )
      }),
    ),
  { timeout: 120_000 },
)
