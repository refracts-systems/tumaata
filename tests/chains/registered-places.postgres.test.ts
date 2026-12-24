import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  PartyCapabilities,
  PartyService,
  RegisteredPlaceService,
  RegisteredPlacesLive,
} from "../../erp/modules/party/mod.ts"
import { IndonesianIdentifierSchemesLive } from "../../extensions/localization_id/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "tax-admin", sessionId: "tax-session" }

const tagOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.flip(effect), ({ _tag }) => _tag)

it.effect.skipIf(databaseUrl === undefined)(
  "keeps the tax numbers of our places and a customer's, and puts a branch at one of our own",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId } = yield* seedErpFixture(client)

        const chain = erpChainLayers(
          client,
          Object.values(PartyCapabilities).map((capability) => ({
            userAccountId: principal.userAccountId,
            tenantId,
            capability,
          })),
        )

        const layers = Layer.merge(
          chain,
          RegisteredPlacesLive.pipe(
            Layer.provide(Layer.merge(chain, IndonesianIdentifierSchemesLive)),
          ),
        )

        yield* Effect.gen(function* () {
          const party = yield* PartyService
          const places = yield* RegisteredPlaceService
          const scope = { principal, tenantId }

          const organization = (name: string, npwp: string) =>
            Effect.gen(function* () {
              const { id } = yield* party.create({ ...scope, kind: "organization", name })
              yield* party.attachIdentifier({
                ...scope,
                partyId: id,
                provider: "DJP",
                scheme: "NPWP",
                scope: "ID",
                value: npwp,
              })

              return id
            })

          const own = yield* organization("PT Kita", "012345678901000")
          const customer = yield* organization("PT Pembeli", "0098765432109000")
          const entity = yield* party.createLegalEntity({ ...scope, organizationId: own })

          const branch = yield* party.createBranch({
            ...scope,
            legalEntityId: entity.id,
            name: "Surabaya",
          })

          const place = { ...scope, scheme: "nitku", name: "Gudang", validFrom: "2026-01-01" }
          const number = "0012345678901000000001"

          assert.strictEqual(
            yield* tagOf(places.add({ ...place, partyId: customer, value: number })),
            "RegisteredPlaceInvalid",
          )

          const ours = yield* places.add({ ...place, partyId: own, value: number })

          const theirs = yield* places.add({
            ...place,
            partyId: customer,
            value: "0098765432109000000003",
          })

          assert.strictEqual(ours.scheme, "NITKU")
          assert.strictEqual(
            yield* tagOf(places.add({ ...place, partyId: own, value: number })),
            "RegisteredPlaceNumberTaken",
          )

          // A branch never works from a customer's place.
          const at = (placeId: string | null) =>
            places.setBranchPlace({ ...scope, branchId: branch.id, placeId })

          assert.strictEqual(yield* tagOf(at(theirs.id)), "RegisteredPlaceNotFound")
          assert.strictEqual(yield* tagOf(at(uuidv7())), "RegisteredPlaceNotFound")
          yield* at(ours.id)
          assert.strictEqual(
            yield* tagOf(places.setBranchPlace({ ...scope, branchId: uuidv7(), placeId: ours.id })),
            "BranchNotFound",
          )

          const [listed] = yield* places.list({ ...scope, partyId: own })
          assert.deepStrictEqual(listed, { ...ours, branchIds: [branch.id] })

          const end = (validUntil: string) => places.end({ ...scope, placeId: ours.id, validUntil })

          assert.strictEqual(yield* tagOf(end("2025-12-31")), "RegisteredPlaceInvalid")
          assert.strictEqual((yield* end("2026-06-30")).validUntil, "2026-06-30")
          assert.strictEqual((yield* end("2026-06-30")).validUntil, "2026-06-30")
          assert.strictEqual(yield* tagOf(end("2026-07-31")), "RegisteredPlaceInvalid")

          for (const query of [
            "update party.registered_places set value = '1'",
            "update party.registered_places set valid_until = null, ended_by = null, ended_at = null",
            "delete from party.registered_places",
            "truncate party.registered_places cascade",
          ])
            assert.strictEqual(
              yield* Effect.promise(() =>
                client.unsafe(query).then(() => null, postgresConstraint),
              ),
              "registered_places_immutable",
            )
        }).pipe(Effect.provide(layers))
      }),
    ),
  { timeout: 60_000 },
)
