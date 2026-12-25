import { randomUUID } from "node:crypto"

import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { PartyCapabilities, PartyService } from "../../erp/modules/party/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { runExtensionMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { HelpdeskCapabilities, HelpdeskService } from "../../extensions/helpdesk/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { grantsFor, seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const lead = person("ah-lead")
const agent = person("ah-agent")
const requester = person("ah-requester")

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

it.effect.skipIf(databaseUrl === undefined)(
  "[HD-TIME-1] [HD-TIME-2] counts the time worked for a customer against what the agreement includes",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        yield* runExtensionMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grants = [
          ...grantsFor(lead.userAccountId, tenantId, [
            ...Object.values(HelpdeskCapabilities),
            ...Object.values(PartyCapabilities),
            ...Object.values(SituationsCapabilities),
          ]),
          ...grantsFor(agent.userAccountId, tenantId, [
            HelpdeskCapabilities.ticketRead,
            HelpdeskCapabilities.ticketResolve,
          ]),
          ...grantsFor(requester.userAccountId, tenantId, [HelpdeskCapabilities.ticketCreate]),
        ]

        yield* Effect.gen(function* () {
          const helpdesk = yield* HelpdeskService
          const party = yield* PartyService
          const situations = yield* SituationsService
          const scope = { principal: lead, tenantId }
          const entity = { ...scope, legalEntityId }

          const related = Effect.fnUntraced(function* (name: string) {
            const { id } = yield* party.create({ ...scope, kind: "organization", name })
            yield* party.assignRole({ ...scope, partyId: id, role: "customer" })
            yield* party.createRelationship({ ...entity, partyId: id, kind: "customer" })

            return id
          })

          const gold = yield* related("Emas")
          const plain = yield* related("Biasa")

          const sign = (
            customerId: string,
            startsOn: string,
            endsOn: string | null,
            allowance?: { readonly minutes: number; readonly per: "month" | "agreement" } | null,
          ) =>
            helpdesk.signAgreement({
              ...entity,
              customerId,
              reference: `KTR-${startsOn}`,
              startsOn,
              endsOn,
              hours: null,
              targets: [
                {
                  category: null,
                  priority: "high",
                  firstResponseMinutes: null,
                  resolutionMinutes: 60,
                },
              ],
              ...(allowance === undefined ? undefined : { allowance }),
            })

          const monthly = { minutes: 120, per: "month" as const }
          const whole = { minutes: 300, per: "agreement" as const }

          assert.strictEqual(
            yield* refusal(sign(gold, "2024-01-15", null, { ...monthly, minutes: 0 })),
            "SchemaError",
          )

          const first = yield* sign(gold, "2024-01-15", "2024-03-20", monthly)
          const second = yield* sign(gold, "2024-03-21", null, whole)
          const silent = yield* sign(plain, "2024-01-01", null)
          assert.deepStrictEqual(
            [first.allowance, second.allowance, silent.allowance],
            [monthly, whole, null],
          )

          const ticketFor = (customerId: string | undefined, title: string) =>
            helpdesk.createTicket({
              principal: requester,
              tenantId,
              legalEntityId,
              title,
              ...(customerId === undefined ? undefined : { customerId }),
            })

          const server = yield* ticketFor(gold, "Server mati")
          const printer = yield* ticketFor(gold, "Printer macet")
          const inside = yield* ticketFor(undefined, "Laptop baru")

          const record = (
            ticketId: string,
            workedOn: string,
            minutes: number,
            change: { principal?: typeof agent; entryId?: string; freeBecause?: string } = {},
          ) =>
            helpdesk.recordTime({
              principal: agent,
              tenantId,
              ticketId,
              entryId: randomUUID(),
              workedOn,
              minutes,
              note: "Memeriksa",
              ...change,
            })

          const useOf = (agreementId: string, on: string) =>
            helpdesk.agreementUse({ principal: agent, tenantId, agreementId, on })

          const totals = (agreementId: string, on: string) =>
            Effect.map(useOf(agreementId, on), (use) => [
              use.from,
              use.to,
              use.usedMinutes,
              use.freeMinutes,
              use.remainingMinutes,
            ])

          // ---- Whoever resolves tickets records their own work, once, on a day that has come.
          const entryId = randomUUID()
          const january = yield* record(server.id, "2024-01-31", 50, { entryId })
          assert.deepStrictEqual(yield* record(server.id, "2024-01-31", 50, { entryId }), january)
          assert.deepStrictEqual([january.worker, january.freeBecause], ["ah-agent", null])
          assert.deepStrictEqual(
            [
              yield* refusal(record(server.id, "2024-01-31", 5, { principal: requester })),
              yield* refusal(record(server.id, "2999-01-01", 5)),
              yield* refusal(record(printer.id, "2024-01-31", 50, { entryId })),
              yield* refusal(record(server.id, "2024-01-31", 0)),
              yield* refusal(record(randomUUID(), "2024-01-31", 5)),
            ],
            [
              "TicketNotFound",
              "TimeEntryRefused",
              "TimeEntryRefused",
              "SchemaError",
              "TicketNotFound",
            ],
          )

          // ---- Each month starts anew, more than is included shows as below zero, and time that is
          // ---- free for the customer counts apart.
          yield* record(server.id, "2024-02-01", 100)
          yield* record(printer.id, "2024-02-29", 45)
          yield* record(printer.id, "2024-02-29", 30, { freeBecause: "Kesalahan kami" })
          yield* record(inside.id, "2024-02-10", 500)
          assert.deepStrictEqual(yield* totals(first.id, "2024-01-20"), [
            "2024-01-15",
            "2024-01-31",
            50,
            0,
            70,
          ])
          assert.deepStrictEqual(yield* useOf(first.id, "2024-02-15"), {
            agreementId: first.id,
            allowance: monthly,
            from: "2024-02-01",
            to: "2024-02-29",
            usedMinutes: 145,
            freeMinutes: 30,
            remainingMinutes: -25,
            tickets: [
              {
                ticketId: server.id,
                number: server.number,
                title: "Server mati",
                usedMinutes: 100,
                freeMinutes: 0,
              },
              {
                ticketId: printer.id,
                number: printer.number,
                title: "Printer macet",
                usedMinutes: 45,
                freeMinutes: 30,
              },
            ],
          })

          // ---- The day of the work decides which agreement it uses.
          yield* record(server.id, "2024-03-20", 10)
          const april = yield* record(server.id, "2024-04-02", 200)
          yield* record(server.id, "2025-01-02", 20, { principal: lead })
          assert.deepStrictEqual(yield* totals(first.id, "2024-03-01"), [
            "2024-03-01",
            "2024-03-20",
            10,
            0,
            110,
          ])
          assert.deepStrictEqual(yield* totals(second.id, "2024-05-01"), [
            "2024-03-21",
            null,
            220,
            0,
            80,
          ])
          assert.deepStrictEqual(yield* totals(silent.id, "2024-05-01"), [
            "2024-05-01",
            "2024-05-31",
            0,
            0,
            null,
          ])
          assert.deepStrictEqual(
            [
              yield* refusal(useOf(first.id, "2024-03-21")),
              yield* refusal(useOf(randomUUID(), "2024-03-21")),
            ],
            ["ServiceAgreementPeriodInvalid", "ServiceAgreementNotFound"],
          )

          // ---- People are told at four fifths, and again when it is used up; a new month ends it.
          const told = Effect.fnUntraced(function* (on: string) {
            yield* situations.detect({ ...entity, at: `${on}T10:00:00.000Z` })
            const open = yield* situations.list({ ...scope, status: "open" })

            return open.flatMap(({ type, subjectId, severity }) =>
              type === "allowance_used" ? [[subjectId, severity]] : [],
            )
          })

          assert.deepStrictEqual(yield* told("2024-01-31"), [])
          assert.deepStrictEqual(yield* told("2024-02-20"), [[first.id, "medium"]])
          assert.deepStrictEqual(yield* told("2024-02-29"), [[first.id, "high"]])
          assert.deepStrictEqual(yield* told("2024-03-01"), [])
          yield* record(printer.id, "2024-04-03", 40)
          assert.deepStrictEqual(yield* told("2024-04-02"), [])
          assert.deepStrictEqual(yield* told("2024-04-03"), [[second.id, "medium"]])

          // ---- A mistake is withdrawn by who made it or by the lead, and stays readable.
          const withdraw = (id: string, principal = agent) =>
            helpdesk.withdrawTime({ principal, tenantId, entryId: id, reason: "Salah tiket" })

          const leads = (yield* helpdesk.listTime({ ...scope, ticketId: server.id })).at(-1)!
          assert.deepStrictEqual(
            [
              yield* refusal(withdraw(april.id, requester)),
              yield* refusal(withdraw(leads.id)),
              yield* refusal(
                helpdesk.listTime({ principal: requester, tenantId, ticketId: server.id }),
              ),
            ],
            ["TimeEntryNotFound", "TimeEntryNotFound", "TicketNotFound"],
          )

          const withdrawn = yield* withdraw(april.id)
          assert.deepStrictEqual(
            [withdrawn.withdrawnBy, withdrawn.withdrawnBecause],
            ["ah-agent", "Salah tiket"],
          )
          assert.deepStrictEqual(yield* withdraw(april.id, lead), withdrawn)
          assert.deepStrictEqual((yield* totals(second.id, "2024-05-01"))[2], 60)
          assert.deepStrictEqual(yield* told("2024-04-04"), [])
          assert.strictEqual(
            (yield* helpdesk.listTime({ ...scope, ticketId: server.id })).length,
            5,
          )

          for (const edit of [
            () => client`update helpdesk.time_entries set minutes = 1`,
            () => client`delete from helpdesk.time_entries`,
          ]) {
            assert.match(
              String(
                yield* Effect.tryPromise({ try: edit, catch: (cause) => cause }).pipe(Effect.flip),
              ),
              /append-only|never/,
            )
          }
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 120_000 },
)
