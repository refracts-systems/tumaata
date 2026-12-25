import { createHash } from "node:crypto"
import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"

import type { FormTemplate } from "../../../../framework/foundation/document-template/mod.ts"
import { uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  DocumentTemplateImageRefused,
  DocumentTemplateInvalid,
  DocumentTemplateService,
} from "../../../../framework/modules/document-templates/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { grantsFor, seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { postgresConstraint } from "../../../../tests/support/postgres-error.ts"
import { PartyCapabilities } from "../../party/mod.ts"
import { BillingCapabilities, BillingInvoiceLayout } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const personOf = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const designer = personOf("designer")
const publisher = personOf("publisher")
const reader = personOf("reader")
const documentType = "billing.customer_invoice"

const png = (width: number, height: number) => {
  const bytes = new Uint8Array(32)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  new DataView(bytes.buffer).setUint32(16, width)
  new DataView(bytes.buffer).setUint32(20, height)

  return bytes
}

const tagOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(Effect.map((error) => error._tag))

// [BIL-FORM-1]
it.effect.skipIf(databaseUrl === undefined)(
  "keeps a draft apart from what is published, and publishes only what can print",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const other = yield* seedErpFixture(client)

        const { documentRead, documentTemplateDesign, documentTemplatePublish } =
          BillingCapabilities

        const design = [documentRead, documentTemplateDesign]

        const grants = [
          ...grantsFor(designer.userAccountId, tenantId, design),
          ...grantsFor(designer.userAccountId, other.tenantId, design),
          ...grantsFor(publisher.userAccountId, tenantId, [
            ...design,
            documentTemplatePublish,
            BillingCapabilities.printLayoutConfigure,
            ...Object.values(PartyCapabilities),
          ]),
          ...grantsFor(reader.userAccountId, tenantId, [documentRead]),
        ]

        yield* Effect.gen(function* () {
          const templates = yield* DocumentTemplateService
          const layouts = yield* BillingInvoiceLayout
          const scope = { principal: designer, tenantId, documentType }
          const { contract, starters } = yield* templates.fields(scope)
          const draft = starters[0]!.template

          const created = yield* templates.create({ ...scope, name: "Faktur", draft })
          assert.strictEqual(created.revision, 1)
          assert.isNull(created.published)
          assert.deepStrictEqual(created.draft, draft)
          assert.strictEqual(contract.type, documentType)

          // Each operation needs the capability its owner named, and another tenant sees nothing.
          const template = { ...scope, templateId: created.id }

          assert.deepStrictEqual(
            [
              yield* tagOf(templates.fields({ ...scope, principal: reader })),
              yield* tagOf(templates.get({ ...template, principal: reader })),
              yield* tagOf(templates.publish({ ...template, expectedRevision: 1 })),
              yield* tagOf(templates.get({ ...template, tenantId: other.tenantId })),
              yield* tagOf(templates.list({ ...scope, documentType: "sales.quotation" })),
              yield* tagOf(templates.create({ ...scope, name: "FAKTUR", draft })),
            ],
            [
              "AuthorizationDenied",
              "AuthorizationDenied",
              "AuthorizationDenied",
              "DocumentTemplateNotFound",
              "DocumentTemplateTypeNotReleased",
              "DocumentTemplateNameTaken",
            ],
          )

          assert.deepStrictEqual(yield* templates.documents({ principal: reader, tenantId }), [
            {
              documentType,
              label: contract.label,
              mayDesign: false,
              mayPublish: false,
            },
          ])

          // Of two saves from one revision, one is kept.
          const save = (name: string, changed: FormTemplate, expectedRevision: number) =>
            templates.saveDraft({ ...template, name, draft: changed, expectedRevision })

          const saves = yield* Effect.all(
            ["Satu", "Dua"].map((name) => Effect.result(save(name, draft, 1))),
            { concurrency: "unbounded" },
          )

          assert.strictEqual(saves.filter(Result.isSuccess).length, 1)
          assert.deepStrictEqual(
            saves.filter(Result.isFailure).map(({ failure }) => failure._tag),
            ["DocumentTemplateRevisionConflict"],
          )

          // A draft may name a field that was not released, but it cannot be published.
          const [section] = draft.sections

          const broken: FormTemplate = {
            ...draft,
            sections: [
              {
                ...section!,
                children: [
                  { id: "secret", kind: "text", runs: [{ field: "customer.bankAccount" }] },
                  {
                    id: "logo",
                    kind: "image",
                    image: `${"0".repeat(64)}.png`,
                    wide: 20,
                    high: 20,
                    fit: "contain",
                    alt: { id: "Logo" },
                  },
                ],
              },
            ],
          }

          yield* save("Faktur", broken, 2)

          const publish = (expectedRevision: number) =>
            templates.publish({ ...template, principal: publisher, expectedRevision })

          const invalid = yield* Effect.flip(publish(3))

          assert.instanceOf(invalid, DocumentTemplateInvalid)
          assert.deepStrictEqual(
            invalid.problems.map(({ kind, node }) => [kind, node]),
            [
              ["unknown_field", "secret"],
              ["unknown_image", "logo"],
            ],
          )

          yield* save("Faktur", draft, 3)
          assert.strictEqual(yield* tagOf(publish(3)), "DocumentTemplateRevisionConflict")

          const first = yield* publish(4)

          // The next draft does not touch the version that is published.
          yield* save("Faktur 2027", broken, 4)
          assert.deepStrictEqual(
            (yield* templates.version({ ...scope, principal: reader, versionId: first.id }))
              .content,
            draft,
          )
          assert.deepStrictEqual(
            (yield* templates.list({ ...scope, principal: reader })).map((listed) => [
              listed.name,
              listed.revision,
              listed.published?.version,
            ]),
            [["Faktur 2027", 5, 1]],
          )

          for (const statement of [
            "update document_templates.template_versions set content = '{}'",
            "delete from document_templates.template_versions",
          ]) {
            const refused = yield* Effect.tryPromise({
              try: async () => await client.unsafe(statement),
              catch: (cause) => cause,
            }).pipe(Effect.flip)

            assert.strictEqual(
              postgresConstraint(refused),
              "document_templates_published_immutable",
            )
          }

          // An image is known by its bytes, once for each document type.
          const logo = png(120, 40)
          const image = { ...scope, label: "Logo", content: logo }
          const added = yield* templates.addImage(image)

          assert.deepStrictEqual(added, {
            name: `${createHash("sha256").update(logo).digest("hex")}.png`,
            label: "Logo",
            width: 120,
            height: 40,
          })
          assert.deepStrictEqual(yield* templates.addImage({ ...image, label: "Lagi" }), added)
          assert.deepStrictEqual(yield* templates.listImages(scope), [added])
          assert.deepStrictEqual(
            new Uint8Array(
              yield* templates.image({ ...scope, principal: reader, name: added.name }),
            ),
            logo,
          )
          assert.strictEqual(
            yield* tagOf(templates.image({ ...scope, tenantId: other.tenantId, name: added.name })),
            "DocumentTemplateImageNotFound",
          )

          const refusedImage = (content: Uint8Array) =>
            Effect.flip(templates.addImage({ ...image, content })).pipe(
              Effect.map((error) =>
                error instanceof DocumentTemplateImageRefused ? error.reason : error._tag,
              ),
            )

          assert.deepStrictEqual(
            [
              yield* refusedImage(new TextEncoder().encode("<svg onload='alert(1)'/>")),
              yield* refusedImage(png(9000, 10)),
              yield* refusedImage(new Uint8Array(600_000)),
            ],
            ["format", "size", "size"],
          )

          // A layout names a published version of its own document type and tenant only.
          const nameForm = (formVersionId: string) =>
            layouts.saveLayout({
              principal: publisher,
              tenantId,
              legalEntityId,
              expectedVersion: 0,
              settings: {
                headerText: null,
                footerText: null,
                fields: [],
                columns: ["description"],
                paperSize: "A4",
                formVersionId,
              },
            })

          assert.strictEqual(yield* tagOf(nameForm(uuidv7())), "PrintLayoutRefused")
          assert.strictEqual((yield* nameForm(first.id)).settings.formVersionId, first.id)

          // An archived template leaves the list, and its version still prints.
          yield* templates.archive({ ...template, principal: publisher })
          assert.deepStrictEqual(yield* templates.list(scope), [])
          assert.strictEqual(yield* tagOf(publish(5)), "DocumentTemplateNotFound")
          assert.strictEqual(
            (yield* templates.version({ ...scope, versionId: first.id })).version,
            1,
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  60_000,
)
