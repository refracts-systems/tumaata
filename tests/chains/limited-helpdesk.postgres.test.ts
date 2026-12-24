import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { runExtensionMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { HelpdeskCapabilities, HelpdeskService } from "../../extensions/helpdesk/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// ADR-0187. [HD-LE-1]
it.effect.skipIf(databaseUrl === undefined)(
  "keeps a limited agent to the tickets of their legal entities, in one queue",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "one",
          "two",
        ])

        yield* runExtensionMigrations(client)
        yield* allow(people.admin, [
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          ...Object.values(HelpdeskCapabilities),
        ])

        const admin = as(people.admin)
        const one = as(people.one)
        const two = as(people.two)

        const entity = (name: string) =>
          Effect.promise(() => seedLegalEntity(client, tenantId, name)).pipe(
            Effect.map(({ legalEntityId }) => legalEntityId),
          )

        const jakarta = yield* entity("PT Jakarta")
        const surabaya = yield* entity("PT Surabaya")
        const medan = yield* entity("PT Medan")

        yield* Effect.gen(function* () {
          const helpdesk = yield* HelpdeskService

          const role = yield* roles.create({
            ...admin,
            name: "Meja layanan",
            capabilities: [
              HelpdeskCapabilities.ticketCreate,
              HelpdeskCapabilities.ticketRead,
              HelpdeskCapabilities.ticketAssign,
              HelpdeskCapabilities.ticketResolve,
            ],
          })

          for (const [userAccountId, legalEntityId] of [
            [people.one, jakarta],
            [people.one, surabaya],
            [people.two, jakarta],
          ] as const) {
            yield* roles.grant({
              ...admin,
              roleId: role.id,
              userAccountId,
              legalEntityId,
              reason: "Jabatan",
            })
          }

          const ticketIn = (legalEntityId: string, title: string) =>
            helpdesk.createTicket({ ...admin, legalEntityId, title })

          const here = yield* ticketIn(jakarta, "Jakarta")
          const there = yield* ticketIn(surabaya, "Surabaya")
          const hidden = yield* ticketIn(medan, "Medan")

          // One list over the caller's entities, and nothing of the others.
          const queueOf = (who: typeof one) =>
            helpdesk.queue(who).pipe(Effect.map((rows) => rows.map(({ id }) => id).toSorted()))

          assert.deepStrictEqual(yield* queueOf(one), [here.id, there.id].toSorted())
          assert.deepStrictEqual(yield* queueOf(two), [here.id])
          assert.lengthOf(yield* helpdesk.queue({ ...two, legalEntityId: surabaya }), 0)

          const resolution = "Selesai"

          const assignTo = (who: typeof one, ticketId: string, assignee: string) =>
            helpdesk.assign({ ...who, ticketId, assignee })

          for (const [effect, tag] of [
            [helpdesk.getTicket({ ...one, ticketId: hidden.id }), "TicketNotFound"],
            [helpdesk.listEvents({ ...one, ticketId: hidden.id }), "TicketNotFound"],
            [helpdesk.resolve({ ...one, ticketId: hidden.id, resolution }), "TicketNotFound"],
            [helpdesk.raise({ ...one, ticketId: hidden.id, note: "x" }), "TicketNotFound"],
            [assignTo(one, hidden.id, people.one), "TicketNotFound"],
            // Someone who works only Jakarta cannot be given a Surabaya ticket.
            [assignTo(one, there.id, people.two), "TicketAssigneeRefused"],
            [
              helpdesk.createTicket({ ...two, legalEntityId: surabaya, title: "x" }),
              "AuthorizationDenied",
            ],
            [helpdesk.createIncident({ ...one, title: "x" }), "AuthorizationDenied"],
            [helpdesk.listAgents(one), "AuthorizationDenied"],
          ] as const) {
            assert.strictEqual(yield* refusal<unknown, { readonly _tag: string }>(effect), tag)
          }

          assert.deepStrictEqual(
            yield* helpdesk.listAgents({ ...one, legalEntityId: surabaya }),
            [people.admin, people.one].toSorted(),
          )

          // A handover with a ticket the recipient could not work is refused as a whole.
          yield* assignTo(one, here.id, people.one)
          yield* assignTo(one, there.id, people.one)

          const handOver = (...ticketIds: ReadonlyArray<string>) =>
            helpdesk.createHandover({
              ...one,
              recipient: people.two,
              tickets: ticketIds.map((ticketId) => ({ ticketId, note: "Lanjutkan" })),
            })

          assert.strictEqual(
            yield* refusal(handOver(here.id, there.id)),
            "HandoverRecipientRefused",
          )

          const sent = yield* handOver(here.id)
          yield* helpdesk.acceptHandover({ ...two, handoverId: sent.id })

          assert.strictEqual(
            (yield* helpdesk.resolve({ ...two, ticketId: here.id, resolution })).status,
            "resolved",
          )
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }),
    ),
  { timeout: 300_000 },
)
