import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { uuidv7 } from "../../framework/foundation/mod.ts"
import { runMigrations } from "../../framework/platform/mod.ts"
import { runExtensionMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { HelpdeskCapabilities, HelpdeskService } from "../../extensions/helpdesk/mod.ts"
import { seedErpFixture } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { postgresConstraint } from "../support/postgres-error.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const person = (name: string) => ({ userAccountId: name, sessionId: `${name}-session` })
const requester = person("hd-requester")
const agent = person("hd-agent")
const lead = person("hd-lead")
const other = person("hd-other")

// ADR-0132: tickets with a working-day due date, an assignee, and incidents that group them.
// [HD-AUTH-1] [HD-NUM-1] [HD-VIS-1] [HD-STA-1] [HD-SUB-1] [HD-INC-1] [HD-MIG-1]
it.effect.skipIf(databaseUrl === undefined)(
  "runs a ticket from request to close and groups tickets under an incident",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)

        // The core chain alone leaves no helpdesk objects; the extension chain adds them (ADR-0136).
        const before = yield* Effect.promise(
          () => client`select 1 from pg_namespace where nspname = 'helpdesk'`,
        )

        assert.lengthOf(before, 0)
        yield* runExtensionMigrations(client)
        yield* runExtensionMigrations(client)

        const journal = yield* Effect.promise(
          () => client`select name from system.extension_migrations_helpdesk`,
        )

        assert.lengthOf(journal, 5)

        const coreJournal = yield* Effect.promise(
          () => client`select 1 from system.schema_migrations where name like '%helpdesk%'`,
        )

        assert.lengthOf(coreJournal, 0)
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
          ...grant(lead, ...Object.values(HelpdeskCapabilities)),
          ...grant(other, HelpdeskCapabilities.ticketCreate),
        ]

        yield* Effect.gen(function* () {
          const helpdesk = yield* HelpdeskService
          const scope = { tenantId }

          // ---- Requesting: numbered, due in working days, never about an approval.
          const ticket = yield* helpdesk.createTicket({
            ...scope,
            principal: requester,
            legalEntityId,
            title: "Printer rusak",
            priority: "high",
          })

          assert.strictEqual(ticket.status, "open")
          assert.match(ticket.number, /^HD\//)
          assert.isFalse(ticket.breached)
          assert.isAbove(Date.parse(ticket.dueAt), Date.parse(ticket.createdAt))
          assert.isBelow(Date.parse(ticket.dueAt), Date.parse(ticket.createdAt) + 6 * 86_400_000)

          const second = yield* helpdesk.createTicket({
            ...scope,
            principal: requester,
            legalEntityId,
            title: "Second",
          })

          assert.notStrictEqual(second.number, ticket.number)

          assert.strictEqual(
            (yield* Effect.flip(
              helpdesk.createTicket({
                ...scope,
                principal: requester,
                legalEntityId,
                title: "Approve it",
                subjectType: "approvals.request",
                subjectId: uuidv7(),
              }),
            ))._tag,
            "TicketSubjectRefused",
          )

          assert.strictEqual(
            (yield* Effect.flip(helpdesk.queue({ ...scope, principal: requester })))._tag,
            "AuthorizationDenied",
          )

          // ---- Visibility: one's own tickets, else read right; a stranger sees nothing.
          assert.deepStrictEqual(
            (yield* helpdesk.listMine({ ...scope, principal: requester }))
              .map((t) => t.id)
              .toSorted(),
            [ticket.id, second.id].toSorted(),
          )
          assert.lengthOf(yield* helpdesk.listMine({ ...scope, principal: other }), 0)
          assert.strictEqual(
            (yield* Effect.flip(
              helpdesk.getTicket({ ...scope, principal: other, ticketId: ticket.id }),
            ))._tag,
            "TicketNotFound",
          )
          assert.strictEqual(
            (yield* helpdesk.getTicket({ ...scope, principal: agent, ticketId: ticket.id })).id,
            ticket.id,
          )

          // ---- Working it: assignment needs the assign right, the assignee moves it along.
          assert.strictEqual(
            (yield* Effect.flip(
              helpdesk.assign({
                ...scope,
                principal: agent,
                ticketId: ticket.id,
                assignee: agent.userAccountId,
              }),
            ))._tag,
            "AuthorizationDenied",
          )

          // [HD-ASG-1] Someone who may not resolve a ticket cannot be given one.
          for (const assignee of [other.userAccountId, "hd-nobody"]) {
            assert.strictEqual(
              (yield* Effect.flip(
                helpdesk.assign({ ...scope, principal: lead, ticketId: ticket.id, assignee }),
              ))._tag,
              "TicketAssigneeRefused",
            )
          }

          const assigned = yield* helpdesk.assign({
            ...scope,
            principal: lead,
            ticketId: ticket.id,
            assignee: agent.userAccountId,
          })

          assert.strictEqual(assigned.status, "in_progress")
          assert.strictEqual(assigned.assignee, agent.userAccountId)

          const waiting = yield* helpdesk.transition({
            ...scope,
            principal: agent,
            ticketId: ticket.id,
            to: "waiting",
          })

          assert.strictEqual(waiting.status, "waiting")

          assert.strictEqual(
            (yield* Effect.flip(
              helpdesk.transition({
                ...scope,
                principal: other,
                ticketId: ticket.id,
                to: "in_progress",
              }),
            ))._tag,
            "TicketNotFound",
          )

          // ---- Overdue is the database clock against the due instant.
          yield* Effect.promise(
            () =>
              client`update helpdesk.tickets set due_at = now() - interval '1 hour' where id = ${ticket.id}`,
          )

          assert.isTrue(
            (yield* helpdesk.getTicket({ ...scope, principal: agent, ticketId: ticket.id }))
              .breached,
          )

          const queue = yield* helpdesk.queue({ ...scope, principal: agent })
          assert.strictEqual(queue[0]!.id, ticket.id)

          // ---- Resolve, close, and the requester's right to reopen.
          const resolved = yield* helpdesk.resolve({
            ...scope,
            principal: agent,
            ticketId: ticket.id,
            resolution: "Toner diganti",
          })

          assert.strictEqual(resolved.status, "resolved")
          assert.isFalse(resolved.breached)
          assert.isNotNull(resolved.resolvedAt)

          assert.strictEqual(
            (yield* Effect.flip(
              helpdesk.resolve({
                ...scope,
                principal: agent,
                ticketId: ticket.id,
                resolution: "again",
              }),
            ))._tag,
            "TicketInvalidState",
          )

          const reopened = yield* helpdesk.reopen({
            ...scope,
            principal: requester,
            ticketId: ticket.id,
          })

          assert.strictEqual(reopened.status, "open")
          assert.isNull(reopened.resolution)

          yield* helpdesk.resolve({
            ...scope,
            principal: agent,
            ticketId: ticket.id,
            resolution: "Final",
          })

          const closed = yield* helpdesk.close({
            ...scope,
            principal: requester,
            ticketId: ticket.id,
          })

          assert.strictEqual(closed.status, "closed")

          assert.strictEqual(
            (yield* Effect.flip(
              helpdesk.close({ ...scope, principal: requester, ticketId: ticket.id }),
            ))._tag,
            "TicketInvalidState",
          )

          // ---- Incidents: tickets link to one incident; resolving it resolves the open ones.
          const incident = yield* helpdesk.createIncident({
            ...scope,
            principal: lead,
            title: "Jaringan mati",
          })

          assert.strictEqual(incident.status, "open")

          const linked = yield* helpdesk.linkTicket({
            ...scope,
            principal: lead,
            incidentId: incident.id,
            ticketId: second.id,
          })

          assert.deepStrictEqual(linked.ticketIds, [second.id])

          const other2 = yield* helpdesk.createIncident({
            ...scope,
            principal: lead,
            title: "Lain",
          })

          assert.strictEqual(
            (yield* Effect.flip(
              helpdesk.linkTicket({
                ...scope,
                principal: lead,
                incidentId: other2.id,
                ticketId: second.id,
              }),
            ))._tag,
            "TicketAlreadyInIncident",
          )

          assert.strictEqual(
            (yield* Effect.flip(
              helpdesk.createIncident({ ...scope, principal: agent, title: "Not allowed" }),
            ))._tag,
            "AuthorizationDenied",
          )

          // ---- What the screen picks from: agents, categories in use, and incidents.
          assert.deepStrictEqual(
            yield* helpdesk.listAgents({ ...scope, principal: lead }),
            [agent.userAccountId, lead.userAccountId].toSorted(),
          )
          assert.deepStrictEqual(
            yield* helpdesk.listCategories({ ...scope, principal: requester }),
            ["general"],
          )

          const listed = yield* helpdesk.listIncidents({ ...scope, principal: agent })

          assert.deepStrictEqual(
            listed.map(({ id, ticketIds }) => [id, ticketIds]),
            [
              [other2.id, []],
              [incident.id, [second.id]],
            ],
          )

          for (const refused of [
            helpdesk.listAgents({ ...scope, principal: agent }),
            helpdesk.listCategories({ ...scope, principal: agent }),
            helpdesk.listIncidents({ ...scope, principal: requester }).pipe(Effect.as([])),
          ]) {
            assert.strictEqual((yield* Effect.flip(refused))._tag, "AuthorizationDenied")
          }

          const done = yield* helpdesk.resolveIncident({
            ...scope,
            principal: lead,
            incidentId: incident.id,
            resolution: "Switch diganti",
          })

          assert.strictEqual(done.status, "resolved")

          // An open incident comes before a resolved one.
          assert.deepStrictEqual(
            (yield* helpdesk.listIncidents({ ...scope, principal: agent })).map(({ id }) => id),
            [other2.id, incident.id],
          )
          assert.lengthOf(
            yield* helpdesk.listIncidents({ ...scope, principal: agent, status: "resolved" }),
            1,
          )

          const after = yield* helpdesk.getTicket({
            ...scope,
            principal: requester,
            ticketId: second.id,
          })

          assert.strictEqual(after.status, "resolved")
          assert.strictEqual(after.resolution, "Switch diganti")

          assert.strictEqual(
            (yield* Effect.flip(
              helpdesk.resolveIncident({
                ...scope,
                principal: lead,
                incidentId: incident.id,
                resolution: "x",
              }),
            ))._tag,
            "IncidentInvalidState",
          )

          // ---- [HD-HIS-1] One row per change, for whoever reads the ticket, and never edited.
          const history = (who: typeof requester, ticketId: string) =>
            helpdesk.listEvents({ ...scope, principal: who, ticketId })

          assert.deepStrictEqual(
            (yield* history(requester, ticket.id)).map(({ kind, actor, status, note }) => [
              kind,
              actor,
              status,
              note,
            ]),
            [
              ["created", requester.userAccountId, "open", null],
              ["assigned", lead.userAccountId, "in_progress", null],
              ["transitioned", agent.userAccountId, "waiting", null],
              ["resolved", agent.userAccountId, "resolved", "Toner diganti"],
              ["reopened", requester.userAccountId, "open", null],
              ["resolved", agent.userAccountId, "resolved", "Final"],
              ["closed", requester.userAccountId, "closed", null],
            ],
          )
          assert.deepStrictEqual(
            (yield* history(agent, second.id)).map(({ kind, note }) => [kind, note]),
            [
              ["created", null],
              ["linked", "Jaringan mati"],
              ["resolved", "Switch diganti"],
            ],
          )
          assert.strictEqual((yield* Effect.flip(history(other, ticket.id)))._tag, "TicketNotFound")

          for (const edit of [
            () => client`update helpdesk.ticket_events set actor = 'someone'`,
            () => client`delete from helpdesk.ticket_events`,
            () => client`truncate helpdesk.ticket_events`,
          ]) {
            const refused = yield* Effect.tryPromise({ try: edit, catch: (cause) => cause }).pipe(
              Effect.flip,
            )

            assert.match(String(refused), /append-only/)
          }

          // ---- [HD-PRI-1] The pair gives the priority; a priority beside it is refused.
          const levels = ["high", "medium", "low"] as const
          const given: Array<string> = []

          for (const impact of levels) {
            for (const urgency of levels) {
              const made = yield* helpdesk.createTicket({
                ...scope,
                principal: other,
                legalEntityId,
                title: `${impact} ${urgency}`,
                impact,
                urgency,
              })

              assert.deepStrictEqual([made.impact, made.urgency], [impact, urgency])
              given.push(made.priority)
            }
          }

          assert.strictEqual(given.join(" "), "critical high normal high normal low normal low low")

          for (const input of [
            { impact: "high" as const },
            { urgency: "low" as const },
            { impact: "low" as const, urgency: "low" as const, priority: "critical" as const },
          ]) {
            assert.strictEqual(
              (yield* Effect.flip(
                helpdesk.createTicket({
                  ...scope,
                  principal: other,
                  legalEntityId,
                  title: "Refused",
                  ...input,
                }),
              ))._tag,
              "SchemaError",
            )
          }

          // ---- [HD-TIER-1] One tier at a time, with a note the requester does not read.
          const hard = yield* helpdesk.createTicket({
            ...scope,
            principal: requester,
            legalEntityId,
            title: "Wi-Fi gudang lambat",
          })

          const move = (note: string) => ({ ...scope, principal: agent, ticketId: hard.id, note })

          yield* helpdesk.assign({
            ...scope,
            principal: lead,
            ticketId: hard.id,
            assignee: agent.userAccountId,
          })

          assert.strictEqual(
            (yield* Effect.flip(helpdesk.returnTicket(move("no tier below"))))._tag,
            "TicketTierInvalid",
          )
          assert.strictEqual((yield* Effect.flip(helpdesk.raise(move("  "))))._tag, "SchemaError")
          assert.strictEqual(
            (yield* Effect.flip(helpdesk.raise({ ...move("mine"), principal: requester })))._tag,
            "TicketNotFound",
          )

          const raised = yield* helpdesk.raise(move("Titik akses sudah dinyalakan ulang"))

          assert.deepStrictEqual(
            [raised.tier, raised.status, raised.assignee, raised.dueAt],
            [2, "open", null, hard.dueAt],
          )
          assert.deepStrictEqual(
            (yield* helpdesk.queue({ ...scope, principal: agent, tier: 2 })).map(({ id }) => id),
            [hard.id],
          )
          assert.strictEqual((yield* helpdesk.raise(move("Perlu vendor"))).tier, 3)
          assert.strictEqual(
            (yield* Effect.flip(helpdesk.raise(move("no tier above"))))._tag,
            "TicketTierInvalid",
          )
          assert.strictEqual((yield* helpdesk.returnTicket(move("Bukan bagian kami"))).tier, 2)

          const moves = (who: typeof requester) =>
            history(who, hard.id).pipe(
              Effect.map((events) =>
                events.slice(2).map(({ kind, tier, note }) => [kind, tier, note]),
              ),
            )

          assert.deepStrictEqual(yield* moves(agent), [
            ["raised", 2, "Titik akses sudah dinyalakan ulang"],
            ["raised", 3, "Perlu vendor"],
            ["returned", 2, "Bukan bagian kami"],
          ])
          assert.deepStrictEqual(yield* moves(requester), [
            ["raised", 2, null],
            ["raised", 3, null],
            ["returned", 2, null],
          ])

          // ---- [HD-SHIFT-1] The sender holds the tickets until the recipient accepts.
          const give = (ticketId: string, assignee: string) =>
            helpdesk.assign({ ...scope, principal: lead, ticketId, assignee })

          const handOver = (...ticketIds: ReadonlyArray<string>) =>
            helpdesk.createHandover({
              ...scope,
              principal: agent,
              recipient: lead.userAccountId,
              tickets: ticketIds.map((ticketId) => ({ ticketId, note: "Hubungi vendor pagi ini" })),
            })

          const holderOf = (ticketId: string) =>
            helpdesk
              .getTicket({ ...scope, principal: agent, ticketId })
              .pipe(Effect.map(({ assignee }) => assignee))

          const waitingTicket = yield* helpdesk.createTicket({
            ...scope,
            principal: requester,
            legalEntityId,
            title: "Kasir tidak bisa login",
          })

          yield* give(waitingTicket.id, agent.userAccountId)

          // Not the sender's ticket, a finished one, and an unfit recipient.
          assert.strictEqual(
            (yield* Effect.flip(handOver(waitingTicket.id, hard.id)))._tag,
            "HandoverTicketRefused",
          )
          assert.strictEqual(
            (yield* Effect.flip(handOver(ticket.id)))._tag,
            "HandoverTicketRefused",
          )

          for (const recipient of [other.userAccountId, agent.userAccountId]) {
            assert.strictEqual(
              (yield* Effect.flip(
                helpdesk.createHandover({
                  ...scope,
                  principal: agent,
                  recipient,
                  tickets: [{ ticketId: waitingTicket.id, note: "x" }],
                }),
              ))._tag,
              "HandoverRecipientRefused",
            )
          }

          yield* give(hard.id, agent.userAccountId)
          const sent = yield* handOver(waitingTicket.id, hard.id)

          assert.strictEqual(yield* holderOf(hard.id), agent.userAccountId)
          assert.strictEqual((yield* Effect.flip(handOver(hard.id)))._tag, "HandoverTicketRefused")
          assert.strictEqual(
            (yield* Effect.flip(
              helpdesk.acceptHandover({ ...scope, principal: agent, handoverId: sent.id }),
            ))._tag,
            "HandoverNotFound",
          )

          const sentBack = yield* helpdesk.returnHandover({
            ...scope,
            principal: lead,
            handoverId: sent.id,
            reason: "Catatan kurang jelas",
          })

          assert.deepStrictEqual(
            [sentBack.status, sentBack.reason, yield* holderOf(hard.id)],
            ["returned", "Catatan kurang jelas", agent.userAccountId],
          )

          // A ticket raised while the handover waits stays in the queue of its new tier.
          const again = yield* handOver(waitingTicket.id, hard.id)
          yield* helpdesk.raise(move("Naik selagi menunggu"))

          const accepted = yield* helpdesk.acceptHandover({
            ...scope,
            principal: lead,
            handoverId: again.id,
          })

          assert.strictEqual(accepted.status, "accepted")
          assert.strictEqual(yield* holderOf(waitingTicket.id), lead.userAccountId)
          assert.isNull(yield* holderOf(hard.id))
          assert.deepStrictEqual(
            (yield* history(agent, waitingTicket.id)).at(-1)!.note,
            "Hubungi vendor pagi ini",
          )
          assert.isNull((yield* history(requester, waitingTicket.id)).at(-1)!.note)
          assert.strictEqual(
            (yield* Effect.flip(
              helpdesk.acceptHandover({ ...scope, principal: lead, handoverId: again.id }),
            ))._tag,
            "HandoverAlreadyDecided",
          )
          assert.deepStrictEqual(
            (yield* helpdesk.listHandovers({ ...scope, principal: agent })).map(({ id }) => id),
            [again.id, sent.id],
          )
          assert.lengthOf(yield* helpdesk.listHandovers({ ...scope, principal: other }), 0)

          // ---- The database refuses an approval subject whatever the service does.
          const direct = yield* Effect.tryPromise({
            try: () =>
              client`update helpdesk.tickets set subject_type = 'approvals.request', subject_id = ${uuidv7()} where id = ${second.id}`,
            catch: (cause) => cause,
          }).pipe(Effect.flip)

          assert.strictEqual(postgresConstraint(direct), "tickets_subject_not_approval_check")
        }).pipe(Effect.provide(erpChainLayers(client, grants)))
      }),
    ),
  { timeout: 300_000 },
)
