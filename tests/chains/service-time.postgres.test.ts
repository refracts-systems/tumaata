import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { runExtensionMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { HelpdeskCapabilities, HelpdeskService } from "../../extensions/helpdesk/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { ruleChangesOf } from "../support/rule-changes.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const requester = person("st-requester")
const agent = person("st-agent")
const lead = person("st-lead")
const stranger = person("st-stranger")

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// [HD-SLA-1] [HD-ASK-1] [HD-TGT-1] ADR-0198: clocks with segments, evidence, targets, and hours.
it.effect.skipIf(databaseUrl === undefined)(
  "measures a ticket with the hours and the promise it started with",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        yield* runExtensionMigrations(client)
        const { tenantId, legalEntityId } = yield* seedErpFixture(client)

        const grant = (who: { userAccountId: string }, ...capabilities: ReadonlyArray<string>) =>
          capabilities.map((capability) => ({
            userAccountId: who.userAccountId,
            tenantId,
            capability,
          }))

        const grants = [
          ...grant(requester, HelpdeskCapabilities.ticketCreate),
          ...grant(agent, HelpdeskCapabilities.ticketRead, HelpdeskCapabilities.ticketResolve),
          ...grant(
            lead,
            ...Object.values(HelpdeskCapabilities),
            SituationsCapabilities.calendarConfigure,
            SituationsCapabilities.situationRead,
          ),
        ]

        yield* Effect.gen(function* () {
          const helpdesk = yield* HelpdeskService
          const situations = yield* SituationsService
          const scope = { tenantId }
          const entity = { ...scope, principal: lead, legalEntityId }

          const days = [1, 2, 3, 4, 5, 6, 7]

          const around = {
            timeZone: "Asia/Jakarta",
            weekly: days.map((weekday) => ({ weekday, start: "00:00", end: "24:00" })),
            exceptions: [],
            nominalDayMinutes: 480,
          }

          // ---- Hours are published in versions; the calendar's days off come along.
          assert.isNull((yield* situations.getServiceHours(entity)).version)

          yield* situations.configureCalendar({
            ...entity,
            weekdays: [1, 2, 3, 4, 5],
            nonWorkingDays: [{ day: "2099-01-01", name: "Tahun baru" }],
          })

          const hours = yield* situations.publishServiceHours({ ...entity, hours: around })
          assert.deepStrictEqual(
            [hours.version, hours.timeZone, hours.exceptions],
            [1, "Asia/Jakarta", [{ day: "2099-01-01", name: "Tahun baru", sessions: [] }]],
          )
          assert.strictEqual(
            yield* refusal(
              situations.publishServiceHours({ ...entity, principal: agent, hours: around }),
            ),
            "AuthorizationDenied",
          )

          // ---- The most specific promise counts: category, then priority, then the default.
          const targets = [
            { category: null, priority: "high", firstResponseMinutes: 60, resolutionMinutes: 600 },
            {
              category: "server",
              priority: "high",
              firstResponseMinutes: 15,
              resolutionMinutes: 240,
            },
          ] as const

          assert.deepStrictEqual(
            yield* helpdesk.setTargets({ reason: "Agreed with finance", ...entity, targets }),
            [...targets],
          )
          assert.strictEqual(
            yield* refusal(
              helpdesk.setTargets({
                reason: "Agreed with finance",
                ...entity,
                principal: agent,
                targets,
              }),
            ),
            "AuthorizationDenied",
          )
          assert.strictEqual(
            yield* refusal(
              helpdesk.setTargets({
                reason: "Agreed with finance",
                ...entity,
                targets: [targets[0], targets[0]],
              }),
            ),
            "SchemaError",
          )

          const create = (category: string, priority: "high" | "low") =>
            helpdesk.createTicket({
              ...scope,
              principal: requester,
              legalEntityId,
              title: "Server mati",
              category,
              priority,
            })

          const clocksOf = (ticketId: string) =>
            helpdesk.listClocks({ ...scope, principal: requester, ticketId })

          const promises = (ticketId: string) =>
            clocksOf(ticketId).pipe(
              Effect.map((clocks) =>
                clocks.map(({ metric, targetSource, targetMinutes }) => [
                  metric,
                  targetSource,
                  targetMinutes,
                ]),
              ),
            )

          const ticket = yield* create("server", "high")
          const other = yield* create("printer", "high")
          const slow = yield* create("server", "low")

          assert.deepStrictEqual(
            [yield* promises(ticket.id), yield* promises(other.id), yield* promises(slow.id)],
            [
              [
                ["first_response", "category", 15],
                ["resolution", "category", 240],
              ],
              [
                ["first_response", "priority", 60],
                ["resolution", "priority", 600],
              ],
              [
                ["first_response", "default", null],
                ["resolution", "default", 4800],
              ],
            ],
          )
          assert.strictEqual(Date.parse(ticket.dueAt) - Date.parse(ticket.createdAt), 240 * 60_000)

          // ---- A later version or target changes no clock that runs.
          yield* situations.publishServiceHours({
            ...entity,
            hours: { ...around, weekly: [{ weekday: 1, start: "08:00", end: "09:00" }] },
          })
          yield* helpdesk.setTargets({ reason: "Agreed with finance", ...entity, targets: [] })
          assert.strictEqual((yield* clocksOf(ticket.id))[1]!.dueAt, ticket.dueAt)

          yield* situations.publishServiceHours({ ...entity, hours: around })
          yield* helpdesk.setTargets({ reason: "Agreed with finance", ...entity, targets })

          // ADR-0277
          assert.deepStrictEqual(
            (yield* ruleChangesOf(client, "helpdesk.service_target")).map((change) => [
              change.legalEntityId,
              change.before,
              change.after,
            ]),
            [
              [legalEntityId, [], targets],
              [legalEntityId, targets, []],
              [legalEntityId, [], targets],
            ],
          )

          // ---- Waiting for a colleague does not stop the clock.
          const on = { ...scope, principal: agent, ticketId: ticket.id }

          yield* helpdesk.assign({ ...on, principal: lead, assignee: agent.userAccountId })
          const waiting = yield* helpdesk.transition({ ...on, to: "waiting" })
          assert.strictEqual(waiting.dueAt, ticket.dueAt)
          assert.strictEqual((yield* clocksOf(ticket.id))[1]!.state, "running")
          yield* helpdesk.transition({ ...on, to: "in_progress" })

          // ---- Asking the requester does, with a message, a reason, and a time to look again.
          const inHours = (hoursAhead: number) =>
            new Date(Date.now() + hoursAhead * 3_600_000).toISOString()

          const question = { body: "Lampu apa yang menyala?", reason: "Menunggu jawaban" }

          assert.deepStrictEqual(
            [
              yield* refusal(helpdesk.askRequester({ ...on, ...question, reviewAt: inHours(-1) })),
              yield* refusal(helpdesk.askRequester({ ...on, ...question, reviewAt: inHours(999) })),
              yield* refusal(
                helpdesk.askRequester({ ...on, ...question, body: " ", reviewAt: inHours(2) }),
              ),
              yield* refusal(
                helpdesk.askRequester({
                  ...on,
                  ...question,
                  principal: stranger,
                  reviewAt: inHours(2),
                }),
              ),
            ],
            ["TicketAskRefused", "TicketAskRefused", "SchemaError", "TicketNotFound"],
          )

          const reviewAt = inHours(2)
          const asked = yield* helpdesk.askRequester({ ...on, ...question, reviewAt })
          assert.strictEqual(asked.status, "waiting")

          const [response, resolution] = yield* clocksOf(ticket.id)
          assert.strictEqual(response!.state, "finished")
          assert.strictEqual(resolution!.state, "paused")
          assert.strictEqual(resolution!.dueAt, asked.dueAt)

          const pause = resolution!.segments.at(-1)!
          assert.deepStrictEqual(
            [pause.mode, pause.cause, pause.note, pause.actor, pause.reviewAt],
            ["paused", "asked", question.reason, agent.userAccountId, reviewAt],
          )
          // Due as if nobody answers: later by the whole wait.
          assert.strictEqual(
            Date.parse(asked.dueAt) - Date.parse(ticket.dueAt),
            Date.parse(reviewAt) - Date.parse(pause.startedAt),
          )

          // ---- Two answers at once let it go on once; the first is the evidence.
          const reply = (body: string) =>
            helpdesk.sendMessage({ ...on, principal: requester, body })

          yield* Effect.all([reply("Merah"), reply("Dan kuning")], { concurrency: "unbounded" })
          const messages = yield* helpdesk.listMessages({ ...on, principal: requester })
          assert.deepStrictEqual(
            messages.map(({ toRequester }) => toRequester),
            [true, false, false],
          )

          const answered = (yield* clocksOf(ticket.id))[1]!
          assert.deepStrictEqual(
            answered.segments.map(({ mode, cause }) => [mode, cause]),
            [
              ["running", "started"],
              ["paused", "asked"],
              ["running", "answered"],
            ],
          )
          assert.include(
            messages.filter(({ toRequester }) => !toRequester).map(({ id }) => id),
            answered.segments[2]!.messageId,
          )

          const back = yield* helpdesk.getTicket(on)
          assert.strictEqual(back.status, "in_progress")
          assert.strictEqual(back.dueAt, answered.dueAt)
          assert.isBelow(Date.parse(back.dueAt), Date.parse(asked.dueAt))

          // ---- Taking the ticket up again without an answer resumes the clock too.
          yield* helpdesk.askRequester({ ...on, ...question, reviewAt })
          yield* helpdesk.transition({ ...on, to: "in_progress" })
          assert.strictEqual((yield* clocksOf(ticket.id))[1]!.segments.at(-1)!.cause, "resumed")

          // ---- Another priority: another promise, the time used stays, and the reason is internal.
          const calmer = yield* helpdesk.reprioritize({
            ...on,
            priority: "low",
            note: "Ada cadangan",
          })

          assert.strictEqual(calmer.priority, "low")
          assert.isAbove(Date.parse(calmer.dueAt), Date.parse(back.dueAt))

          const kinds = (yield* helpdesk.listEvents({ ...on, principal: requester })).map(
            ({ kind, note }) => [kind, note],
          )

          assert.deepStrictEqual(kinds.slice(4), [
            ["asked", question.reason],
            ["answered", null],
            ["asked", question.reason],
            ["transitioned", null],
            ["reprioritized", null],
          ])

          // ---- Resolving ends it; reopening starts another cycle and keeps the first.
          yield* helpdesk.resolve({ ...on, resolution: "Kabel diganti" })
          assert.strictEqual(
            yield* refusal(helpdesk.sendMessage({ ...on, body: "Halo" })),
            "TicketInvalidState",
          )

          const reopened = yield* helpdesk.reopen({ ...on, principal: requester })
          const cycles = yield* clocksOf(ticket.id)
          assert.deepStrictEqual(
            cycles.map(({ metric, cycle, state }) => [metric, cycle, state]),
            [
              ["first_response", 1, "finished"],
              ["resolution", 1, "finished"],
              ["resolution", 2, "running"],
            ],
          )
          assert.strictEqual(cycles[2]!.dueAt, reopened.dueAt)

          // ---- An incident ends the clocks of its tickets, and a resolution is an answer.
          const incident = yield* helpdesk.createIncident({ ...scope, principal: lead, title: "X" })
          const link = { ...scope, principal: lead, incidentId: incident.id }
          yield* helpdesk.linkTicket({ ...link, ticketId: other.id })
          yield* helpdesk.resolveIncident({ ...link, resolution: "Selesai" })
          assert.deepStrictEqual(
            (yield* clocksOf(other.id)).map(({ state }) => state),
            ["finished", "finished"],
          )

          // ---- A ticket from before there were clocks gets one when it first needs it.
          yield* Effect.promise(() =>
            client.begin(async (tx) => {
              await tx`set local session_replication_role = replica`
              await tx`delete from helpdesk.clock_segments where clock_id in
                (select id from helpdesk.ticket_clocks where ticket_id = ${slow.id})`
              await tx`delete from helpdesk.ticket_clocks where ticket_id = ${slow.id}`
            }),
          )

          const old = { ...on, ticketId: slow.id }
          yield* helpdesk.assign({ ...old, principal: lead, assignee: agent.userAccountId })
          assert.deepStrictEqual(yield* clocksOf(slow.id), [])
          yield* helpdesk.askRequester({ ...old, ...question, reviewAt })

          const [late] = yield* clocksOf(slow.id)
          assert.deepStrictEqual(
            [late!.metric, late!.segments[0]!.startedAt, late!.state],
            ["resolution", slow.createdAt, "paused"],
          )

          // ---- What happened is not edited, also not directly.
          for (const edit of [
            () => client`update helpdesk.clock_segments set ended_at = now()`,
            () => client`update helpdesk.clock_segments set cause = 'resumed'`,
            () => client`delete from helpdesk.clock_segments`,
            () => client`update helpdesk.ticket_clocks set hours = '{}'`,
            () => client`update helpdesk.ticket_messages set body = 'lain'`,
            () => client`update situations.service_hours set time_zone = 'UTC'`,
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
  { timeout: 300_000 },
)
