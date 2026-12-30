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
const lead = person("sa-lead")
const agent = person("sa-agent")

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

const days = [1, 2, 3, 4, 5, 6, 7]

const allDay = (timeZone: string) => ({
  timeZone,
  weekly: days.map((weekday) => ({ weekday, start: "00:00", end: "24:00" })),
  exceptions: [],
  nominalDayMinutes: 1440,
})

const promise = (
  category: string | null,
  priority: "critical" | "high",
  firstResponseMinutes: number | null,
  resolutionMinutes: number,
) => ({ category, priority, firstResponseMinutes, resolutionMinutes })

// ADR-0198 decision 5.
it.effect.skipIf(databaseUrl === undefined)(
  "[HD-AGR-1] keeps what was promised to a customer apart from what everybody gets",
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
            HelpdeskCapabilities.ticketCreate,
            HelpdeskCapabilities.ticketRead,
            HelpdeskCapabilities.ticketResolve,
          ]),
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

          const stranger = yield* party.create({
            ...scope,
            kind: "organization",
            name: "Belum pelanggan",
          })

          yield* situations.publishServiceHours({
            ...entity,
            hours: { ...allDay("Asia/Jakarta"), nominalDayMinutes: 480 },
          })
          yield* helpdesk.setTargets({
            reason: "Agreed with finance",
            ...entity,
            targets: [promise(null, "high", null, 480)],
          })

          // ---- Terms are signed by whoever may, for a customer, and never overlap.
          const terms = {
            legalEntityId,
            customerId: gold,
            reference: "KTR-2020-01",
            startsOn: "2020-01-01",
            endsOn: null,
            hours: allDay("Asia/Tokyo"),
            targets: [promise(null, "high", 30, 120), promise("server", "high", 10, 60)],
          }

          const sign = (change: Partial<typeof terms>, principal = lead) =>
            helpdesk.signAgreement({ principal, tenantId, ...terms, ...change })

          assert.deepStrictEqual(
            [
              yield* refusal(sign({}, agent)),
              yield* refusal(sign({ customerId: stranger.id })),
              yield* refusal(sign({ targets: [] })),
              yield* refusal(sign({ targets: [terms.targets[0]!, terms.targets[0]!] })),
            ],
            ["AuthorizationDenied", "TicketCustomerRefused", "SchemaError", "SchemaError"],
          )

          const agreement = yield* sign({})
          assert.deepStrictEqual(
            [agreement.signedBy, agreement.endsOn, agreement.hours?.timeZone],
            [lead.userAccountId, null, "Asia/Tokyo"],
          )
          assert.strictEqual(
            yield* refusal(sign({ reference: "KTR-2", startsOn: "2026-01-01" })),
            "ServiceAgreementOverlaps",
          )

          // ---- The agreement comes first, with its hours; what it leaves out is as for everybody.
          const ticketFor = (
            customerId: string | undefined,
            category: string,
            priority: "critical" | "high",
          ) =>
            helpdesk.createTicket({
              principal: agent,
              tenantId,
              legalEntityId,
              title: "Server mati",
              category,
              priority,
              ...(customerId === undefined ? undefined : { customerId }),
            })

          const promisesOf = (ticketId: string) =>
            Effect.map(helpdesk.listClocks({ principal: agent, tenantId, ticketId }), (clocks) =>
              clocks.map((clock) => [
                clock.metric,
                clock.targetSource,
                clock.targetMinutes,
                clock.timeZone,
                clock.agreementId,
              ]),
            )

          const server = yield* ticketFor(gold, "server", "high")
          const printer = yield* ticketFor(gold, "printer", "high")
          const critical = yield* ticketFor(gold, "server", "critical")
          const other = yield* ticketFor(plain, "server", "high")
          const inside = yield* ticketFor(undefined, "server", "high")

          const own = (metric: string, minutes: number) => [
            metric,
            "agreement",
            minutes,
            "Asia/Tokyo",
            agreement.id,
          ]

          const everybody = [
            ["first_response", "priority", null, "Asia/Jakarta", null],
            ["resolution", "priority", 480, "Asia/Jakarta", null],
          ]

          assert.strictEqual(server.customerId, gold)
          assert.deepStrictEqual(yield* promisesOf(server.id), [
            own("first_response", 10),
            own("resolution", 60),
          ])
          assert.deepStrictEqual(yield* promisesOf(printer.id), [
            own("first_response", 30),
            own("resolution", 120),
          ])
          assert.deepStrictEqual(yield* promisesOf(critical.id), [
            ["first_response", "default", null, "Asia/Jakarta", null],
            ["resolution", "default", 480, "Asia/Jakarta", null],
          ])
          assert.deepStrictEqual(yield* promisesOf(other.id), everybody)
          assert.deepStrictEqual(yield* promisesOf(inside.id), everybody)
          assert.strictEqual(
            yield* refusal(ticketFor(stranger.id, "server", "high")),
            "TicketCustomerRefused",
          )

          // ---- Another priority takes the agreement's promise for it.
          const urgent = {
            ...scope,
            ticketId: critical.id,
            priority: "high" as const,
            note: "Turun",
          }

          yield* helpdesk.reprioritize(urgent)
          assert.deepStrictEqual(
            (yield* promisesOf(critical.id)).map(([, source, minutes]) => [source, minutes]),
            [
              ["agreement", 10],
              ["agreement", 60],
            ],
          )

          // ---- It ends earlier once, and a clock that runs keeps its promise.
          const end = (endsOn: string) =>
            helpdesk.endAgreement({
              ...scope,
              agreementId: agreement.id,
              endsOn,
              reason: "Pindah pemasok",
            })

          assert.strictEqual(yield* refusal(end("2019-12-31")), "ServiceAgreementPeriodInvalid")
          assert.strictEqual((yield* end("2025-12-31")).endReason, "Pindah pemasok")
          assert.strictEqual(yield* refusal(end("2025-06-30")), "ServiceAgreementPeriodInvalid")
          assert.strictEqual((yield* promisesOf(server.id))[0]![1], "agreement")
          assert.deepStrictEqual(
            yield* promisesOf((yield* ticketFor(gold, "server", "high")).id),
            everybody,
          )

          const next = yield* sign({ reference: "KTR-2", startsOn: "2026-01-01" })
          assert.deepStrictEqual(
            (yield* helpdesk.listAgreements({ ...entity, customerId: gold })).map(({ id }) => id),
            [next.id, agreement.id],
          )

          // ---- The report counts what ended: kept, and breached.
          const resolve = (ticketId: string) =>
            helpdesk.resolve({ principal: agent, tenantId, ticketId, resolution: "Selesai" })

          yield* resolve(server.id)
          yield* resolve(other.id)
          yield* Effect.promise(() =>
            client.begin(async (tx) => {
              await tx`set local session_replication_role = replica`
              await tx`update helpdesk.clock_segments set started_at = now() - interval '3 hours'
                where clock_id in (select id from helpdesk.ticket_clocks where ticket_id = ${printer.id})`
              await tx`update helpdesk.ticket_clocks set target_since = now() - interval '3 hours'
                where ticket_id = ${printer.id}`
            }),
          )
          yield* resolve(printer.id)

          const period = { ...entity, from: "2020-01-01", to: "2099-12-31" }

          const line = {
            priority: "high" as const,
            promised: 2,
            kept: 1,
            breached: 1,
            unpromised: 0,
          }

          assert.deepStrictEqual(yield* helpdesk.serviceReport({ ...period, customerId: gold }), [
            { ...line, metric: "first_response" },
            { ...line, metric: "resolution" },
          ])
          assert.deepStrictEqual(yield* helpdesk.serviceReport(period), [
            { ...line, metric: "first_response", unpromised: 1 },
            { ...line, metric: "resolution", promised: 3, kept: 2 },
          ])
          assert.deepStrictEqual(yield* helpdesk.serviceReport({ ...period, to: "2020-12-31" }), [])

          // ---- What was signed is not edited, also not directly.
          for (const edit of [
            () => client`update helpdesk.service_agreements set reference = 'lain'`,
            () => client`update helpdesk.service_agreement_targets set resolution_minutes = 1`,
            () => client`delete from helpdesk.service_agreements`,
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
