import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { uuidv7 } from "../../../../framework/foundation/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { grantsFor, seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { postgresConstraint } from "../../../../tests/support/postgres-error.ts"
import { DocumentColorService, PartyCapabilities } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const personOf = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const keeper = personOf("keeper")
const reader = personOf("reader")

const tagOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(Effect.map((error) => error._tag))

// ADR-0271
it.effect.skipIf(databaseUrl === undefined)(
  "keeps one readable color per legal entity, and what it was when a document was issued",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)
        const other = yield* seedErpFixture(client)
        const { partyRead, legalEntityConfigure } = PartyCapabilities

        const grants = [
          ...grantsFor(keeper.userAccountId, tenantId, [partyRead, legalEntityConfigure]),
          ...grantsFor(reader.userAccountId, tenantId, [partyRead]),
        ]

        yield* Effect.gen(function* () {
          const colors = yield* DocumentColorService
          const entity = { tenantId, legalEntityId }
          const scope = { ...entity, principal: keeper }

          assert.deepStrictEqual(yield* colors.get({ ...entity, principal: reader }), {
            legalEntityId,
            color: null,
            changes: [],
          })
          assert.isUndefined(yield* colors.printedWith(entity))

          const first = yield* colors.set({ ...scope, color: "#1f5a4b" })
          assert.strictEqual(first.color, "#1f5a4b")
          assert.strictEqual(first.changes[0]?.setBy, keeper.userAccountId)

          // White words on yellow, and yellow words on paper, cannot be read.
          assert.strictEqual(
            yield* tagOf(colors.set({ ...scope, color: "#ffd400" })),
            "DocumentColorTooPale",
          )
          assert.strictEqual(
            yield* tagOf(colors.set({ ...scope, color: "#1d1d1b", principal: reader })),
            "AuthorizationDenied",
          )
          assert.strictEqual(
            yield* tagOf(colors.set({ ...scope, color: "#1d1d1b", tenantId: other.tenantId })),
            "AuthorizationDenied",
          )
          assert.strictEqual(
            yield* tagOf(colors.set({ ...scope, color: "#1d1d1b", legalEntityId: uuidv7() })),
            "LegalEntityNotFound",
          )

          const second = yield* colors.set({ ...scope, color: "#7a2e3d" })
          const issuedAt = new Date(Date.parse(first.changes[0]!.setAt) + 1).toISOString()

          assert.deepStrictEqual(
            second.changes.map(({ color }) => color),
            ["#7a2e3d", "#1f5a4b"],
          )
          assert.strictEqual(yield* colors.printedWith(entity), "#7a2e3d")
          assert.strictEqual(yield* colors.printedWith({ ...entity, issuedAt }), "#1f5a4b")
          assert.isUndefined(
            yield* colors.printedWith({ ...entity, issuedAt: "2020-01-01T00:00:00.000Z" }),
          )

          assert.isNull((yield* colors.set({ ...scope, color: null })).color)
          assert.isUndefined(yield* colors.printedWith(entity))

          for (const change of [
            "update party.legal_entity_document_colors set color = '#000000'",
            "delete from party.legal_entity_document_colors",
            "truncate party.legal_entity_document_colors",
          ]) {
            const error = yield* Effect.tryPromise({
              try: () => client.unsafe(change),
              catch: (failure) => failure,
            }).pipe(Effect.flip)

            assert.strictEqual(
              postgresConstraint(error),
              "legal_entity_document_colors_immutable",
              change,
            )
          }
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 180_000 },
)
