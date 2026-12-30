import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { runMigrations } from "../../../../framework/platform/mod.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { XlsxReaderLive } from "../../../runtime/spreadsheet/xlsx-reader.ts"
import {
  PartyCapabilities,
  PartyContactService,
  PartyPrimaryAddressExists,
  PartyService,
} from "../../party/mod.ts"
import {
  PartyTermAlreadyAssigned,
  SettlementCapabilities,
  SettlementService,
} from "../../settlement/mod.ts"
import {
  AddressMappingRevision,
  ImportBatchHasBlockingErrors,
  makeOnboardingService,
  OnboardingCapabilities,
  OnboardingLive,
  OnboardingService,
  PartyMappingRevision,
  PartyTermMappingRevision,
  PaymentTermMappingRevision,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const principal = { userAccountId: "data-importer", sessionId: "data-importer-session" }
const clerk = { userAccountId: "data-clerk", sessionId: "data-clerk-session" }

const layouts = {
  party: [PartyMappingRevision, "source_id,kind,name,role"],
  payment_term: [PaymentTermMappingRevision, "source_id,code,name,net_days"],
  party_term: [PartyTermMappingRevision, "source_id,party_source_id,side,payment_term"],
  address: [
    AddressMappingRevision,
    "source_id,party_source_id,purpose,line1,city,country_code,primary",
  ],
} as const

// [SET-TERM-2]
it.effect.skipIf(databaseUrl === undefined)(
  "imports addresses and payment terms of imported parties, and never replaces one",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const { tenantId } = yield* seedErpFixture(client)

        const grant = (userAccountId: string, capabilities: ReadonlyArray<string>) =>
          capabilities.map((capability) => ({ userAccountId, tenantId, capability }))

        const chain = erpChainLayers(client, [
          ...grant(principal.userAccountId, [
            ...Object.values(OnboardingCapabilities),
            ...Object.values(PartyCapabilities),
            ...Object.values(SettlementCapabilities),
          ]),
          ...grant(clerk.userAccountId, [
            ...Object.values(OnboardingCapabilities),
            PartyCapabilities.partyRead,
          ]),
        ])

        yield* Effect.gen(function* () {
          const party = yield* PartyService
          const contacts = yield* PartyContactService
          const settlement = yield* SettlementService
          const onboarding = yield* OnboardingService
          const scope = { principal, tenantId, today: "2026-12-23" }

          const prepare = (
            objectKind: keyof typeof layouts,
            lines: ReadonlyArray<string>,
            sourceInstance = "accurate-prod",
          ) =>
            Effect.gen(function* () {
              const [mappingRevision, header] = layouts[objectKind]

              const staged = yield* onboarding.stage({
                ...scope,
                sourceInstance,
                objectKind,
                mappingRevision,
                csv: [header, ...lines].join("\n"),
              })

              const { batch } = yield* onboarding.rehearse({
                ...scope,
                batchId: staged.summary.batch.id,
              })

              return { batchId: batch.id, errors: batch.rehearsal!.errors }
            })

          const apply = (batchId: string) => onboarding.apply({ ...scope, batchId })

          const load = (objectKind: keyof typeof layouts, ...lines: ReadonlyArray<string>) =>
            Effect.gen(function* () {
              const { created, linked } = yield* apply((yield* prepare(objectKind, lines)).batchId)

              return [created, linked]
            })

          const blocked = <Code extends string>(code: Code) => [{ code, count: 1 }]

          const partyId = (name: string) =>
            Effect.map(
              party.list({ principal, tenantId }),
              (parties) => parties.find((entry) => entry.party.name === name)!.party.id,
            )

          const addresses = (id: string) =>
            Effect.map(contacts.getContactBook({ principal, tenantId, partyId: id }), (book) =>
              book.addresses.map((address) => [address.line1, address.primary]),
            )

          const terms = (id: string) =>
            Effect.map(settlement.listPartyTerms({ principal, tenantId, partyIds: [id] }), (held) =>
              held.map((term) => [term.side, term.paymentTermId]),
            )

          yield* load("party", "C-1,organization,PT Satu,customer", "C-2,organization,PT Dua,")
          const one = yield* partyId("PT Satu")
          const two = yield* partyId("PT Dua")

          // Terms, then who is on them.
          assert.deepStrictEqual(
            yield* load("payment_term", "T-1,net30,30 hari,030", "T-2,COD,Tunai,0"),
            [2, 0],
          )

          const listed = yield* settlement.listPaymentTerms({ principal, tenantId })

          assert.deepStrictEqual(
            listed.map((term) => [term.code, term.netDays]),
            [
              ["COD", 0],
              ["NET30", 30],
            ],
          )

          const [cod, net30] = listed.map((term) => term.id)
          const early = yield* prepare("party_term", ["PT-1,C-1,receivable,net30"])

          // The identity map fails after the assignment: neither may remain.
          yield* Effect.promise(
            () => client`alter table onboarding.source_identities
              add constraint refuse_identities check (false) not valid`,
          )
          assert.instanceOf(yield* Effect.flip(apply(early.batchId)), DatabaseFailure)
          assert.deepStrictEqual(yield* terms(one), [])
          yield* Effect.promise(
            () =>
              client`alter table onboarding.source_identities drop constraint refuse_identities`,
          )

          assert.strictEqual((yield* apply(early.batchId)).created, 1)
          assert.deepStrictEqual(yield* terms(one), [["receivable", net30]])

          const addressLines = [
            "A-1,C-1,billing,Jl. Satu 1,Jakarta,ID,",
            "A-2,C-1,billing,Jl. Gudang 2,Jakarta,id,no",
            "A-3,C-2,shipping,Jl. Dua 3,Bogor,ID,yes",
          ]

          assert.deepStrictEqual(yield* load("address", ...addressLines), [3, 0])
          assert.deepStrictEqual(yield* addresses(one), [
            ["Jl. Satu 1", true],
            ["Jl. Gudang 2", false],
          ])

          // The next export repeats the records unchanged and adds one.
          assert.deepStrictEqual(
            yield* load("address", ...addressLines, "A-4,C-2,billing,Jl. Dua 4,Bogor,ID,"),
            [1, 3],
          )
          assert.deepStrictEqual(
            yield* load("party_term", "PT-1,C-1,receivable,NET30", "PT-2,C-1,payable,COD"),
            [1, 1],
          )
          assert.deepStrictEqual(yield* load("payment_term", "T-1,NET30,30 hari,30"), [0, 1])

          // The simulation names what the owners would refuse.
          assert.deepStrictEqual(
            (yield* prepare("address", ["B-1,C-1,billing,Jl. Baru 9,Jakarta,ID,"])).errors,
            blocked("primary_taken"),
          )
          assert.deepStrictEqual(
            (yield* prepare("party_term", ["PT-3,C-1,receivable,NET30", "PT-4,C-9,payable,NOPE"]))
              .errors,
            [
              { code: "party_unknown", count: 1 },
              { code: "term_taken", count: 1 },
              { code: "term_unknown", count: 1 },
            ],
          )
          assert.deepStrictEqual(
            (yield* prepare("payment_term", ["T-9,cod,Lain,1"])).errors,
            blocked("code_taken"),
          )

          // Another source does not know this party.
          assert.deepStrictEqual(
            (yield* prepare("address", ["B-2,C-1,registered,Jl. X,Jakarta,ID,"], "other")).errors,
            blocked("party_unknown"),
          )

          // Importing the party later clears the same batch.
          const waiting = yield* prepare("address", ["D-1,C-3,billing,Jl. Tiga 1,Depok,ID,"])

          assert.deepStrictEqual(waiting.errors, blocked("party_unknown"))
          yield* load("party", "C-3,person,Budi,customer")
          yield* onboarding.rehearse({ ...scope, batchId: waiting.batchId })
          assert.strictEqual((yield* apply(waiting.batchId)).created, 1)

          // What a person sets after the simulation stays, and the apply creates nothing.
          const address = yield* prepare("address", [
            "E-1,C-1,registered,Jl. Impor 1,Jakarta,ID,",
            "E-2,C-2,registered,Jl. Impor 2,Bogor,ID,",
          ])

          const term = yield* prepare("party_term", ["E-3,C-2,receivable,COD"])

          const byHand = {
            principal,
            tenantId,
            partyId: two,
            purpose: "registered" as const,
            line1: "Jl. Manual",
            city: "Bogor",
            countryCode: "ID",
            primary: true,
          }

          const assignment = {
            principal,
            tenantId,
            partyId: two,
            side: "receivable" as const,
            paymentTermId: net30!,
            reason: "Kesepakatan baru",
          }

          yield* contacts.addAddress(byHand)
          const assigned = yield* settlement.assignPartyTerm(assignment)

          for (const { batchId } of [address, term]) {
            assert.instanceOf(yield* Effect.flip(apply(batchId)), ImportBatchHasBlockingErrors)
          }

          assert.strictEqual((yield* addresses(one)).length, 2)
          assert.deepInclude(yield* addresses(two), ["Jl. Manual", true])
          assert.deepStrictEqual(yield* terms(two), [["receivable", net30]])

          // The owners refuse it too, whoever asks, and still replace when told nothing.
          assert.instanceOf(
            yield* Effect.flip(contacts.addAddress({ ...byHand, keepPrimary: true })),
            PartyPrimaryAddressExists,
          )
          assert.instanceOf(
            yield* Effect.flip(settlement.assignPartyTerm({ ...assignment, onlyIfNone: true })),
            PartyTermAlreadyAssigned,
          )
          assert.deepStrictEqual(
            yield* settlement.assignPartyTerm({
              ...assignment,
              paymentTermId: cod!,
            }),
            assigned,
          )

          // Two files with the same record at once create it once.
          const races = [
            ["payment_term", "R-1,NET7,7 hari,7", "R-1,NET7,7 hari,07"],
            ["party_term", "R-2,C-3,receivable,COD", "R-2,C-3,receivable,cod"],
            ["address", "R-3,C-3,shipping,Jl. R,Depok,ID,", "R-3,C-3,shipping,Jl. R,Depok,ID,yes"],
          ] as const

          for (const [objectKind, first, second] of races) {
            const left = yield* prepare(objectKind, [first])
            const right = yield* prepare(objectKind, [second])

            const both = yield* Effect.all([apply(left.batchId), apply(right.batchId)], {
              concurrency: 2,
            })

            assert.deepStrictEqual(
              [both[0].created + both[1].created, both[0].linked + both[1].linked],
              [1, 1],
              objectKind,
            )
          }

          // Another apply creates the record between the two reads of this one: it links, too.
          const winner = yield* prepare("party_term", ["R-4,C-3,payable,COD"])
          const late = yield* prepare("party_term", ["R-4,C-3,payable,cod"])
          let applied = false

          const interrupted = yield* makeOnboardingService.pipe(
            Effect.provideService(SettlementService, {
              ...settlement,
              listPartyTerms: (input) =>
                Effect.gen(function* () {
                  if (!applied) {
                    applied = true
                    yield* Effect.orDie(apply(winner.batchId))
                  }

                  return yield* settlement.listPartyTerms(input)
                }),
            }),
            Effect.provide(XlsxReaderLive),
          )

          const linked = yield* interrupted.apply({ ...scope, batchId: late.batchId })

          assert.isTrue(applied)
          assert.deepStrictEqual([linked.created, linked.linked], [0, 1])

          // The operator's own grants apply.
          const denied = yield* prepare("address", ["F-1,C-3,registered,Jl. F,Depok,ID,"])

          assert.instanceOf(
            yield* Effect.flip(
              onboarding.apply({ ...scope, principal: clerk, batchId: denied.batchId }),
            ),
            AuthorizationDenied,
          )
        }).pipe(
          Effect.provide(
            OnboardingLive.pipe(Layer.provide(XlsxReaderLive), Layer.provideMerge(chain)),
          ),
        )
      }),
    ),
  { timeout: 120_000 },
)
