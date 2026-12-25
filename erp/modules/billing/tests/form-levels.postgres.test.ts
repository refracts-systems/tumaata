import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import {
  levelOf,
  type SimpleForm,
  startingForm,
  templateOfSimple,
} from "../../../../framework/foundation/document-template/mod.ts"
import {
  DocumentTemplateEditRefused,
  DocumentTemplateInvalid,
  DocumentTemplateService,
} from "../../../../framework/modules/document-templates/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { grantsFor, seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { postgresConstraint } from "../../../../tests/support/postgres-error.ts"
import { BillingCapabilities } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const designer = { userAccountId: "designer", sessionId: "designer-session" }
const documentType = "billing.customer_invoice"

const tagOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(Effect.map((error) => error._tag))

// [BIL-FORM-2]
it.effect.skipIf(databaseUrl === undefined)(
  "makes an advanced form from a simple one, and never the other way or in place",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId } = yield* seedErpFixture(client)

        const grants = grantsFor(designer.userAccountId, tenantId, [
          BillingCapabilities.documentRead,
          BillingCapabilities.documentTemplateDesign,
          BillingCapabilities.documentTemplatePublish,
        ])

        yield* Effect.gen(function* () {
          const templates = yield* DocumentTemplateService
          const scope = { principal: designer, tenantId, documentType }
          const { contract, frame } = yield* templates.fields(scope)

          const start = startingForm(contract, frame)
          const form: SimpleForm = { ...start, title: { id: "TAGIHAN" } }
          const built = templateOfSimple({ contract, frame, form })

          const simple = yield* templates.create({ ...scope, name: "Sederhana", draft: start })
          assert.deepStrictEqual([simple.level, simple.origin], ["simple", null])
          const template = { ...scope, templateId: simple.id }

          const save = (draft: typeof simple.draft, expectedRevision: number) =>
            templates.saveDraft({ ...template, name: "Sederhana", draft, expectedRevision })

          assert.deepStrictEqual((yield* save(form, 1)).draft, form)

          // What prints is the page the settings build.
          const published = yield* templates.publish({ ...template, expectedRevision: 2 })
          assert.deepStrictEqual(published.content, built)

          const develop = (expectedRevision: number) =>
            templates.develop({ ...template, name: "Lengkap", expectedRevision })

          assert.strictEqual(yield* tagOf(develop(1)), "DocumentTemplateRevisionConflict")
          const advanced = yield* develop(2)

          assert.deepStrictEqual(
            [advanced.level, advanced.origin, advanced.published, advanced.draft],
            ["advanced", { id: simple.id, name: "Sederhana", revision: 2 }, null, built],
          )

          // Neither level takes the draft of the other, and an advanced form has no way back.
          const other = { ...scope, templateId: advanced.id }

          assert.deepStrictEqual(
            [
              yield* tagOf(save(built, 2)),
              yield* tagOf(
                templates.saveDraft({
                  ...other,
                  name: "Lengkap",
                  draft: form,
                  expectedRevision: 1,
                }),
              ),
              yield* tagOf(templates.develop({ ...other, name: "Lagi", expectedRevision: 1 })),
            ],
            [
              "DocumentTemplateLevelFixed",
              "DocumentTemplateLevelFixed",
              "DocumentTemplateLevelFixed",
            ],
          )

          for (const statement of [
            "update document_templates.templates set draft = '{}' where level = 'simple'",
            "update document_templates.templates set origin_id = null, origin_revision = null",
          ]) {
            const refused = yield* Effect.tryPromise({
              try: async () => await client.unsafe(statement),
              catch: (cause) => cause,
            }).pipe(Effect.flip)

            assert.strictEqual(postgresConstraint(refused), "document_templates_level_fixed")
          }

          // The two stand apart: a change of the simple form does not reach the advanced one.
          yield* save({ ...form, paper: { ...form.paper, size: "A5" } }, 2)
          assert.deepStrictEqual((yield* templates.get(other)).draft, built)

          // Columns that do not fit the paper are refused before anything prints with them.
          const narrow = yield* Effect.flip(templates.publish({ ...template, expectedRevision: 3 }))
          assert.instanceOf(narrow, DocumentTemplateInvalid)
          assert.deepStrictEqual(
            narrow.problems.map(({ kind, node }) => [kind, node]),
            [["too_narrow", "lines"]],
          )

          // The advanced form still names its origin after that one left the list.
          yield* templates.archive(template)
          assert.deepStrictEqual(
            (yield* templates.list(scope)).map(({ name, level, origin }) => [
              name,
              level,
              origin?.name,
            ]),
            [["Lengkap", "advanced", "Sederhana"]],
          )
          assert.strictEqual(levelOf(built), "advanced")
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  60_000,
)

// [BIL-FORM-3]
it.effect.skipIf(databaseUrl === undefined)(
  "lets a program write a form by its parts, and leaves publishing to whoever may publish",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId } = yield* seedErpFixture(client)

        const grants = grantsFor(designer.userAccountId, tenantId, [
          BillingCapabilities.documentRead,
          BillingCapabilities.documentTemplateDesign,
        ])

        yield* Effect.gen(function* () {
          const templates = yield* DocumentTemplateService
          const scope = { principal: designer, tenantId, documentType }
          const { contract, frame } = yield* templates.fields(scope)
          const { simple: described } = yield* templates.schemas(scope)
          assert.include(JSON.stringify(described), `"${frame.facts[0]!.field}"`)

          // A check says what is wrong with any text, and keeps nothing.
          const start = startingForm(contract, frame)
          assert.deepStrictEqual(yield* templates.check({ ...scope, draft: { ...start } }), [])

          assert.deepStrictEqual(
            (yield* templates.check({ ...scope, draft: { ...start, paper: "A4" } })).map(
              ({ kind, node }) => [kind, node],
            ),
            [["malformed", "form"]],
          )
          assert.deepStrictEqual(yield* templates.list(scope), [])

          const made = yield* templates.create({ ...scope, name: "Dari program", draft: start })
          const template = { ...scope, templateId: made.id }

          const { template: edited, problems } = yield* templates.editDraft({
            ...template,
            expectedRevision: 1,
            edits: [
              { edit: "change", id: "title", values: { id: "TAGIHAN" } },
              { edit: "change", id: "logo", values: { image: `${"0".repeat(64)}.png` } },
            ],
          })

          assert.deepStrictEqual(
            [edited.revision, edited.name, edited.updatedBy],
            [2, "Dari program", designer.userAccountId],
          )
          assert.deepStrictEqual(
            problems.map(({ kind, node }) => [kind, node]),
            [["unknown_image", "logo"]],
          )

          // One edit that cannot be applied leaves the form as it was.
          const refused = yield* Effect.flip(
            templates.editDraft({
              ...template,
              expectedRevision: 2,
              edits: [
                { edit: "change", id: "title", values: { id: "HILANG" } },
                { edit: "remove", id: "closing.9" },
              ],
            }),
          )

          assert.instanceOf(refused, DocumentTemplateEditRefused)
          assert.deepStrictEqual([refused.kind, refused.node], ["unknown_part", "closing.9"])
          assert.strictEqual((yield* templates.get(template)).revision, 2)

          assert.deepStrictEqual(
            [
              yield* tagOf(
                templates.editDraft({
                  ...template,
                  expectedRevision: 1,
                  edits: [{ edit: "remove", id: "closing.1" }],
                }),
              ),
              yield* tagOf(templates.publish({ ...template, expectedRevision: 2 })),
            ],
            ["DocumentTemplateRevisionConflict", "AuthorizationDenied"],
          )
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  60_000,
)
