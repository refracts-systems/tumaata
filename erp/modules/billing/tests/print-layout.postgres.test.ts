import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Result from "effect/Result"

import { startingForm } from "../../../../framework/foundation/document-template/mod.ts"
import { documentContextFromSnapshot, uuidv7 } from "../../../../framework/foundation/mod.ts"
import { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { DocumentTemplateService } from "../../../../framework/modules/document-templates/mod.ts"
import {
  PrintLayoutOptionNotReleased,
  PrintLayoutRefused,
  PrintLayoutVersionConflict,
} from "../../../../framework/modules/print-layouts/mod.ts"
import {
  makeTypstDocumentRenderer,
  runMigrations,
  typstRendererVersion,
} from "../../../../framework/platform/mod.ts"
import { AccountingCapabilities, GeneralLedgerService } from "../../accounting/mod.ts"
import { InventoryCapabilities, StockKeepingService } from "../../inventory/mod.ts"
import {
  DocumentColorService,
  PartyCapabilities,
  PartyContactService,
  PartyService,
} from "../../party/mod.ts"
import { OrderToCashService } from "../../process/mod.ts"
import { ProductCapabilities, ProductService } from "../../product/mod.ts"
import {
  CustomerGroupService,
  SalesCapabilities,
  SalesDocumentService,
  SalesService,
} from "../../sales/mod.ts"
import { TaxCapabilities } from "../../tax/mod.ts"
import {
  BillingCapabilities,
  BillingInvoiceLayout,
  BillingService,
  InvoiceRenderEvaluationLive,
  InvoiceRenderEvaluationService,
  InvoiceRenderInputInvalid,
  PrintedDocument,
} from "../mod.ts"
import { addFixtureBillingAddress, seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { buildInvoiceRenderInput } from "../../../../tests/support/invoice-render-input.ts"
import { pdfPages } from "../../../../tests/support/pdf-text.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { postgresCode, postgresConstraint } from "../../../../tests/support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const admin = { userAccountId: "layout-admin", sessionId: "layout-admin-session" }
const clerk = { userAccountId: "layout-clerk", sessionId: "layout-clerk-session" }

const pixel = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64",
  ),
)

type Form = (typeof PrintedDocument.Type)["form"]

const formFacts = (form: Form) => [form?.versionId, form?.identity, form?.fonts, form?.images]

const printedWords = (form: Form) => JSON.stringify(form?.document)

const settings = {
  headerText: "Thank you for your business",
  footerText: "Bank transfer to BCA 123",
  fields: ["due_date", "payment_terms"],
  columns: ["description", "quantity", "net_amount"],
  paperSize: "A4" as const,
}

// [BIL-PRINT-1] [BIL-RENDER-2]
it.effect.skipIf(databaseUrl === undefined)(
  "keeps the layout an invoice was issued with and refuses unreleased, stale, or unauthorized layouts",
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

        const grants = [
          ...[
            ...Object.values(AccountingCapabilities),
            ...Object.values(BillingCapabilities),
            ...Object.values(InventoryCapabilities),
            ...Object.values(PartyCapabilities),
            ...Object.values(ProductCapabilities),
            ...Object.values(SalesCapabilities),
            ...Object.values(TaxCapabilities),
          ].map((capability) => ({ userAccountId: admin.userAccountId, tenantId, capability })),
          // The clerk reads invoices but may not configure their layout.
          {
            userAccountId: clerk.userAccountId,
            tenantId,
            capability: BillingCapabilities.documentRead,
          },
        ]

        yield* Effect.gen(function* () {
          const ledger = yield* GeneralLedgerService
          const party = yield* PartyService
          const products = yield* ProductService
          const stock = yield* StockKeepingService
          const salesDocuments = yield* SalesDocumentService
          const sales = yield* SalesService
          const orderToCash = yield* OrderToCashService
          const billing = yield* BillingService
          const layouts = yield* BillingInvoiceLayout
          const scope = { principal: admin, tenantId }

          yield* ledger.applyChartTemplate({ ...scope, legalEntityId, template: "neutral_trading" })
          const buyer = yield* party.create({ ...scope, kind: "organization", name: "PT Pembeli" })
          yield* addFixtureBillingAddress(scope, buyer.id)
          yield* party.assignRole({ ...scope, partyId: buyer.id, role: "customer" })

          const relationship = yield* party.createRelationship({
            ...scope,
            partyId: buyer.id,
            legalEntityId,
            kind: "customer",
          })

          const customer = yield* salesDocuments.createPartyCustomer({
            ...scope,
            partyRelationshipId: relationship.id,
            email: "finance@pembeli.test",
          })

          const widget = yield* products.createProduct({
            ...scope,
            code: "WIDGET",
            name: "Widget",
            type: "stockable",
          })

          yield* stock.registerProductItem({ ...scope, productId: widget.id })
          yield* stock.receiveValued({
            ...scope,
            warehouseId: warehouse!.id,
            postingDate: "2026-10-01",
            source: { type: "inventory.opening_stock", id: uuidv7() },
            counterRole: "inventory_adjustment",
            lines: [{ itemId: widget.id, quantity: "100", unitCost: "6.00" }],
          })

          const priceList = yield* salesDocuments.createPriceList({
            ...scope,
            name: "Retail IDR",
            currency: "IDR",
          })

          yield* salesDocuments.setPrice({
            today: "2026-10-01",
            ...scope,
            priceListId: priceList.id,
            productId: widget.id,
            unitPrice: "10.00",
          })
          yield* salesDocuments.assignCustomerPriceList({
            ...scope,
            customerId: customer.id,
            priceListId: priceList.id,
          })

          /** Quotes, confirms, delivers, and invoices one widget order. */
          const invoiceAnOrder = (invoiceDate: string) =>
            Effect.gen(function* () {
              const quotation = yield* salesDocuments.draftQuotation({
                today: "2026-10-01",
                ...scope,
                customerId: customer.id,
                validUntil: "2026-10-31",
                lines: [{ productId: widget.id, quantity: "2" }],
              })

              yield* salesDocuments.sendQuotation({ ...scope, quotationId: quotation.id })
              yield* salesDocuments.acceptQuotation({
                today: "2026-10-01",
                ...scope,
                quotationId: quotation.id,
              })

              const { orderId } = yield* salesDocuments.convertQuotation({
                ...scope,
                quotationId: quotation.id,
              })

              yield* sales.confirmOrder({
                ...scope,
                orderId,
                commandId: uuidv7(),
                correlationId: uuidv7(),
                idempotencyKey: `confirm-${orderId}`,
              })

              const order = yield* salesDocuments.getFulfillment({ ...scope, orderId })

              yield* orderToCash.deliverOrder({
                ...scope,
                orderId,
                warehouseId: warehouse!.id,
                deliveryDate: invoiceDate,
                lines: [{ orderLineId: order.lines[0]!.orderLineId, quantity: "2" }],
              })

              return yield* billing.invoiceSalesOrder({ ...scope, orderId, invoiceDate })
            })

          // An invoice issued before any layout prints with the built-in sheet.
          const legacy = yield* invoiceAnOrder("2026-10-05")

          assert.isNull(
            (yield* billing.getPrintedDocument({ ...scope, invoiceId: legacy.id })).layout,
          )

          const first = yield* layouts.saveLayout({
            ...scope,
            legalEntityId,
            expectedVersion: 0,
            settings,
          })

          assert.strictEqual(first.version, 1)
          assert.strictEqual(first.createdBy, admin.userAccountId)

          const issued = yield* invoiceAnOrder("2026-10-06")

          const printedBefore = yield* billing.getPrintedDocument({
            ...scope,
            invoiceId: issued.id,
          })

          assert.strictEqual(printedBefore.layout?.id, first.id)
          assert.isNotNull(printedBefore.issuance)

          // A new layout is the active one, but the issued invoice reprints with its own.
          const second = yield* layouts.saveLayout({
            ...scope,
            legalEntityId,
            expectedVersion: 1,
            settings: { ...settings, headerText: "New letterhead", paperSize: "Letter" },
          })

          assert.strictEqual(second.version, 2)
          assert.deepStrictEqual(
            yield* billing.getPrintedDocument({ ...scope, invoiceId: issued.id }),
            printedBefore,
          )
          assert.strictEqual(
            (yield* layouts.getLayout({ ...scope, legalEntityId })).active?.id,
            second.id,
          )

          const next = yield* invoiceAnOrder("2026-10-07")

          assert.strictEqual(
            (yield* billing.getPrintedDocument({ ...scope, invoiceId: next.id })).layout?.id,
            second.id,
          )

          // An invoice whose layout names a form carries its issued facts in that form (ADR-0235).
          assert.isNull(printedBefore.form)
          const templates = yield* DocumentTemplateService
          const document = { ...scope, documentType: "billing.customer_invoice" }
          const { contract, frame } = yield* templates.fields(document)

          const logo = yield* templates.addImage({ ...document, label: "Logo", content: pixel })
          const plain = startingForm(contract, frame)

          const template = yield* templates.create({
            ...document,
            name: "Faktur",
            draft: { ...plain, logo: { ...plain.logo, image: logo.name } },
          })

          const published = yield* templates.publish({
            ...document,
            templateId: template.id,
            expectedRevision: 1,
          })

          const withForm = yield* layouts.createLayout({
            ...scope,
            legalEntityId,
            name: "Formulir",
            rule: { kind: "customer", partyId: buyer.id },
            settings: { ...settings, formVersionId: published.id },
          })

          const colors = yield* DocumentColorService
          yield* colors.set({ ...scope, legalEntityId, color: "#1f5a4b" })
          const designed = yield* invoiceAnOrder("2026-10-07")
          const { form } = yield* billing.getPrintedDocument({ ...scope, invoiceId: designed.id })

          assert.deepStrictEqual(formFacts(form), [
            published.id,
            designed.id,
            ["sans"],
            [logo.name],
          ])
          assert.include(printedWords(form), designed.number)
          assert.include(printedWords(form), "Dua puluh rupiah")
          assert.include(printedWords(form), "#1f5a4b")

          // The issued invoice reprints in the color of its day (ADR-0271).
          yield* colors.set({ ...scope, legalEntityId, color: "#7a2e3d" })
          assert.deepStrictEqual(
            (yield* billing.getPrintedDocument({ ...scope, invoiceId: designed.id })).form,
            form,
          )

          // A stored PDF is drawn from that same form, and from no other (ADR-0287).
          const rendering = yield* InvoiceRenderEvaluationService
          const stored = { ...scope, invoiceId: designed.id }

          const asked = {
            ...stored,
            rendererVersion: typstRendererVersion,
            correlationId: "company-form",
          }

          const input = (yield* rendering.prepare(asked))!
          assert.deepStrictEqual(input.ast.layout.document, form!.document)
          assert.strictEqual(input.request.templateId, `form-${published.id}`)
          const unformed = yield* buildInvoiceRenderInput(input.snapshot)

          const refused = yield* Effect.flip(rendering.stage({ ...scope, input: unformed }))
          assert.instanceOf(refused, InvoiceRenderInputInvalid)
          assert.strictEqual(refused.reason, "ast")

          yield* rendering.stage({ ...scope, input })
          const assets = yield* rendering.getImages(stored)
          assert.deepStrictEqual(
            assets.map(({ assetId }) => assetId),
            [logo.name],
          )

          const { bytes } = yield* makeTypstDocumentRenderer().render({
            context: documentContextFromSnapshot(input.snapshot),
            ast: input.ast,
            request: input.request,
            assets,
          })

          const [printed] = yield* Effect.promise(() => pdfPages(bytes))
          assert.include(printed, designed.number)
          assert.include(printed, "Dua puluh rupiah")

          // Without a form of the company, the standard one, in the color of the company.
          const ownStandard = yield* rendering.prepare({ ...asked, invoiceId: next.id })
          assert.strictEqual(ownStandard?.request.templateId, "invoice-default")
          assert.notInclude(JSON.stringify(ownStandard?.ast.layout), "#7a2e3d")
          yield* layouts.removeLayout({ ...scope, legalEntityId, layoutId: withForm.id })

          // A layout may name only what Billing released.
          const unreleased = yield* Effect.flip(
            layouts.saveLayout({
              ...scope,
              legalEntityId,
              expectedVersion: 2,
              settings: { ...settings, columns: ["description", "discount"] },
            }),
          )

          assert.instanceOf(unreleased, PrintLayoutOptionNotReleased)
          assert.strictEqual(unreleased.name, "discount")

          const unreleasedField = yield* Effect.flip(
            layouts.saveLayout({
              ...scope,
              legalEntityId,
              expectedVersion: 2,
              settings: { ...settings, fields: ["discount_code"] },
            }),
          )

          assert.instanceOf(unreleasedField, PrintLayoutOptionNotReleased)
          assert.strictEqual(unreleasedField.option, "field")

          assert.instanceOf(
            yield* Effect.flip(
              layouts.saveLayout({
                ...scope,
                legalEntityId,
                expectedVersion: 2,
                settings: { ...settings, columns: ["description", "description"] },
              }),
            ),
            PrintLayoutOptionNotReleased,
          )

          // A change made from an older version is refused, and of two saves from the same
          // version only one is kept.
          assert.instanceOf(
            yield* Effect.flip(
              layouts.saveLayout({ ...scope, legalEntityId, expectedVersion: 1, settings }),
            ),
            PrintLayoutVersionConflict,
          )

          const racing = yield* Effect.all(
            [1, 2].map(() =>
              Effect.result(
                layouts.saveLayout({ ...scope, legalEntityId, expectedVersion: 2, settings }),
              ),
            ),
            { concurrency: "unbounded" },
          )

          assert.strictEqual(racing.filter(Result.isSuccess).length, 1)

          for (const lost of racing.filter(Result.isFailure)) {
            assert.instanceOf(lost.failure, PrintLayoutVersionConflict)
          }

          assert.strictEqual(
            (yield* layouts.getLayout({ ...scope, legalEntityId })).active?.version,
            3,
          )

          // ---- Named layouts (ADR-0175): one for this customer, one chosen when printing.
          const named = { ...scope, legalEntityId }

          const refusal = (effect: ReturnType<typeof layouts.createLayout>) =>
            effect.pipe(
              Effect.flip,
              Effect.map((error) =>
                error instanceof PrintLayoutRefused ? error.reason : error._tag,
              ),
            )

          const forBuyer = yield* layouts.createLayout({
            ...named,
            name: "Pemerintah",
            rule: { kind: "customer", partyId: buyer.id },
            settings: { ...settings, headerText: "For the treasurer" },
          })

          const proforma = yield* layouts.createLayout({
            ...named,
            name: "Proforma",
            rule: { kind: "when_printing" },
            settings: { ...settings, headerText: "Proforma" },
          })

          assert.deepStrictEqual(
            (yield* layouts.getLayout(named)).layouts.map((layout) => [
              layout.name,
              layout.rule.kind,
              layout.active.version,
            ]),
            [
              ["Standard", "default", 3],
              ["Pemerintah", "customer", 1],
              ["Proforma", "when_printing", 1],
            ],
          )

          const governed = yield* invoiceAnOrder("2026-10-08")

          const headerOf = (invoiceId: string, layoutId?: string) =>
            billing
              .getPrintedDocument({
                ...scope,
                invoiceId,
                ...(layoutId === undefined ? undefined : { layoutId }),
              })
              .pipe(Effect.map(({ layout }) => layout?.settings.headerText))

          assert.strictEqual(yield* headerOf(governed.id), "For the treasurer")

          // By hand, for this print only, in the version that was active at issue.
          assert.strictEqual(yield* headerOf(governed.id, proforma.id), "Proforma")
          yield* layouts.saveLayout({
            ...named,
            layoutId: proforma.id,
            expectedVersion: 1,
            settings: { ...settings, headerText: "Proforma, new" },
          })
          assert.strictEqual(yield* headerOf(governed.id, proforma.id), "Proforma")
          assert.strictEqual(yield* headerOf(governed.id), "For the treasurer")

          const printRefusal = (invoiceId: string, layoutId: string) =>
            Effect.flip(headerOf(invoiceId, layoutId)).pipe(
              Effect.map((error) =>
                error instanceof PrintLayoutRefused ? error.reason : error._tag,
              ),
            )

          assert.strictEqual(yield* printRefusal(issued.id, proforma.id), "not_active_at_issue")
          assert.strictEqual(
            yield* printRefusal(governed.id, forBuyer.id),
            "not_chosen_when_printing",
          )
          assert.strictEqual(yield* printRefusal(governed.id, uuidv7()), "PrintLayoutNotFound")

          // One rule and one name belong to one layout; several may be chosen by hand.
          const another = { ...named, settings }
          assert.strictEqual(
            yield* refusal(
              layouts.createLayout({
                ...another,
                name: "Copy",
                rule: { kind: "customer", partyId: buyer.id },
              }),
            ),
            "rule_taken",
          )
          assert.strictEqual(
            yield* refusal(
              layouts.createLayout({
                ...another,
                name: "PROFORMA",
                rule: { kind: "when_printing" },
              }),
            ),
            "name_taken",
          )
          assert.strictEqual(
            yield* refusal(
              layouts.createLayout({
                ...another,
                name: "Nobody",
                rule: { kind: "customer", partyId: uuidv7() },
              }),
            ),
            "PartyNotFound",
          )

          // Eight at most, also when two are added at the same moment.
          for (const name of ["A", "B", "C", "D"]) {
            yield* layouts.createLayout({ ...another, name, rule: { kind: "when_printing" } })
          }

          const lastPlace = yield* Effect.all(
            ["E", "F"].map((name) =>
              Effect.result(
                layouts.createLayout({ ...another, name, rule: { kind: "when_printing" } }),
              ),
            ),
            { concurrency: "unbounded" },
          )

          assert.strictEqual(lastPlace.filter(Result.isSuccess).length, 1)
          assert.lengthOf((yield* layouts.getLayout(named)).layouts, 8)

          // The default keeps its place; a removed layout selects nothing, but what it printed stays.
          const standard = (yield* layouts.getLayout(named)).layouts[0]!

          assert.strictEqual(
            (yield* Effect.flip(layouts.removeLayout({ ...named, layoutId: standard.id })))._tag,
            "PrintLayoutRefused",
          )
          assert.strictEqual(
            (yield* layouts.updateLayout({ ...named, layoutId: standard.id, name: "Standar" })).rule
              .kind,
            "default",
          )

          yield* layouts.updateLayout({
            ...named,
            layoutId: proforma.id,
            name: "Proforma",
            rule: { kind: "when_printing" },
          })
          yield* layouts.removeLayout({ ...named, layoutId: forBuyer.id })
          assert.strictEqual(yield* headerOf(governed.id), "For the treasurer")

          const afterwards = yield* invoiceAnOrder("2026-10-09")

          assert.strictEqual(yield* headerOf(afterwards.id), settings.headerText)

          // ---- The customer's language and group (ADR-0186): the more specific rule wins.
          const spare = (yield* layouts.getLayout(named)).layouts.filter(({ name }) =>
            ["A", "B", "C"].includes(name),
          )

          for (const { id } of spare) yield* layouts.removeLayout({ ...named, layoutId: id })

          const contacts = yield* PartyContactService
          const groups = yield* CustomerGroupService
          const retail = yield* groups.createGroup({ ...scope, name: "Ritel" })
          const byLanguage = { kind: "party_language", language: "en" } as const
          const byGroup = { kind: "customer_group", customerGroupId: retail.id } as const

          for (const [name, rule] of [
            ["English", byLanguage],
            ["Retail", byGroup],
          ] as const) {
            yield* layouts.createLayout({
              ...named,
              name,
              rule,
              settings: { ...settings, headerText: name },
            })
            assert.strictEqual(
              yield* refusal(layouts.createLayout({ ...another, name: `${name} 2`, rule })),
              "rule_taken",
            )
          }

          assert.strictEqual(
            yield* refusal(
              layouts.createLayout({
                ...another,
                name: "Nobody",
                rule: { kind: "customer_group", customerGroupId: uuidv7() },
              }),
            ),
            "CustomerGroupNotFound",
          )

          const headerOn = (invoiceDate: string) =>
            Effect.flatMap(invoiceAnOrder(invoiceDate), (invoice) => headerOf(invoice.id))

          yield* contacts.setDocumentPreferences({
            ...scope,
            partyId: buyer.id,
            documentLanguage: "id",
            sendChannel: null,
          })
          assert.strictEqual(yield* headerOn("2026-10-10"), settings.headerText)

          yield* contacts.setDocumentPreferences({
            ...scope,
            partyId: buyer.id,
            documentLanguage: "en",
            sendChannel: null,
          })
          assert.strictEqual(yield* headerOn("2026-10-11"), "English")

          yield* groups.assignGroup({
            ...scope,
            customerId: customer.id,
            customerGroupId: retail.id,
          })
          assert.strictEqual(yield* headerOn("2026-10-12"), "Retail")

          yield* layouts.createLayout({
            ...named,
            name: "Buyer again",
            rule: { kind: "customer", partyId: buyer.id },
            settings: { ...settings, headerText: "Buyer again" },
          })
          assert.strictEqual(yield* headerOn("2026-10-13"), "Buyer again")

          assert.instanceOf(
            yield* Effect.flip(
              layouts.createLayout({
                principal: clerk,
                tenantId,
                legalEntityId,
                name: "Clerk",
                rule: { kind: "when_printing" },
                settings,
              }),
            ),
            AuthorizationDenied,
          )

          // The clerk reads invoices but may not change their layout.
          assert.instanceOf(
            yield* Effect.flip(
              layouts.saveLayout({
                principal: clerk,
                tenantId,
                legalEntityId,
                expectedVersion: 3,
                settings,
              }),
            ),
            AuthorizationDenied,
          )
        }).pipe(
          Effect.provide(
            InvoiceRenderEvaluationLive.pipe(Layer.provideMerge(erpChainLayers(client, grants))),
          ),
        )

        // A saved version never changes; a change is a new version.
        const failure = yield* Effect.tryPromise({
          try: () => client`update print_layouts.print_layout_versions set version = version + 10`,
          catch: (cause) => cause,
        }).pipe(Effect.flip)

        assert.strictEqual(postgresCode(failure), "55000")
        assert.strictEqual(postgresConstraint(failure), "print_layout_versions_immutable")
      }),
    ),
)
