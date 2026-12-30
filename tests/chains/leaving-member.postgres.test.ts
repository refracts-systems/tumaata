import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { runExtensionMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { HelpdeskCapabilities, HelpdeskService } from "../../extensions/helpdesk/mod.ts"
import { ApprovalCapabilities, ApprovalService } from "../../framework/modules/approvals/mod.ts"
import {
  AuthorizationCapabilities,
  MemberWorkService,
} from "../../framework/modules/authorization/mod.ts"
import { IdentityCapabilities } from "../../framework/modules/identity/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const minutes = 60_000

// ADR-0229. [HD-ASG-1]
it.effect.skipIf(databaseUrl === undefined)(
  "gives back the situations of somebody who leaves, and counts what else stands in their name",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const fixture = yield* accessFixture(client, ["admin", "agent", "colleague", "report"])
        yield* runExtensionMigrations(client)
        const { authorization, managers, teams, tenantId, people, allow, as } = fixture
        const admin = as(people.admin)

        yield* allow(people.admin, [
          ...Object.values(AuthorizationCapabilities),
          ...Object.values(HelpdeskCapabilities),
          ...Object.values(ApprovalCapabilities),
          SituationsCapabilities.situationAssign,
          SituationsCapabilities.situationDetect,
          SituationsCapabilities.situationRead,
          SituationsCapabilities.calendarConfigure,
          IdentityCapabilities.membershipManagerSet,
        ])
        yield* allow(people.agent, [
          HelpdeskCapabilities.ticketResolve,
          SituationsCapabilities.flowOwn,
        ])
        yield* allow(people.colleague, [
          SituationsCapabilities.flowOwn,
          HelpdeskCapabilities.ticketResolve,
        ])

        const { legalEntityId } = yield* Effect.promise(() =>
          seedLegalEntity(client, tenantId, "PT Contoh"),
        )

        yield* managers.set({ ...admin, userAccountId: people.report, managerId: people.agent })
        yield* teams.create({ ...admin, name: "Meja layanan", owner: people.agent })

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService
          const helpdesk = yield* HelpdeskService
          const situations = yield* SituationsService
          const work = yield* MemberWorkService
          const entity = { ...admin, legalEntityId }

          yield* situations.publishServiceHours({
            ...entity,
            hours: {
              timeZone: "Asia/Jakarta",
              weekly: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
                weekday,
                start: "00:00",
                end: "24:00",
              })),
              exceptions: [],
              nominalDayMinutes: 480,
            },
          })
          yield* helpdesk.setTargets({
            reason: "Agreed with finance",
            ...entity,
            targets: [
              {
                category: null,
                priority: "high",
                firstResponseMinutes: null,
                resolutionMinutes: 240,
              },
            ],
          })

          const ticket = yield* helpdesk.createTicket({
            ...entity,
            title: "Server mati",
            priority: "high",
          })

          yield* helpdesk.assign({ ...admin, ticketId: ticket.id, assignee: people.agent })

          yield* approvals.createDelegation({
            ...as(people.colleague),
            delegate: people.agent,
            capability: HelpdeskCapabilities.ticketResolve,
            validFrom: "2099-01-01",
            validTo: "2099-01-31",
            reason: "Cuti",
          })

          const instant = (used: number) =>
            new Date(Date.parse(ticket.createdAt) + used * minutes).toISOString()

          const detect = (used: number) => situations.detect({ ...entity, at: instant(used) })

          const open = Effect.map(situations.list({ ...admin, status: "open" }), (found) => {
            assert.lengthOf(found, 1)

            return found[0]!
          })

          const told = (userAccountId: string) =>
            Effect.map(
              situations
                .listInbox({ ...as(userAccountId) })
                .pipe(Effect.catchTag("AuthorizationDenied", () => Effect.succeed([]))),
              (items) => items.map(({ kind }) => kind).toSorted(),
            )

          yield* detect(125)
          const { id } = yield* open
          yield* situations.assign({ ...admin, situationIds: [id], ownerId: people.agent })

          // An owner who can own it keeps it, however often it is looked at.
          yield* detect(130)
          assert.strictEqual((yield* open).ownerId, people.agent)

          const held = [
            { kind: "authorization.team", count: 1 },
            { kind: "identity.managed_member", count: 1 },
            { kind: "approvals.delegation", count: 1 },
            { kind: "situations.situation", count: 1 },
            { kind: "helpdesk.ticket", count: 1 },
          ]

          const ofAgent = work.read({ ...admin, userAccountId: people.agent })

          assert.deepStrictEqual(yield* ofAgent, {
            userAccountId: people.agent,
            status: "active",
            work: held,
          })

          const denied = yield* Effect.flip(
            work.read({ ...as(people.colleague), userAccountId: people.agent }),
          )

          assert.strictEqual(denied._tag, "AuthorizationDenied")

          // Suspended: the next look gives the situation back, and its escalation starts again.
          yield* authorization.suspendMember({ tenantId, userAccountId: people.agent })
          yield* detect(135)

          const returned = yield* open
          assert.strictEqual(returned.id, id)
          assert.strictEqual(returned.ownerId, null)
          assert.strictEqual(returned.escalationLevel, 0)
          assert.isTrue(Date.parse(returned.escalationDueAt!) > Date.parse(instant(135)))
          assert.deepStrictEqual(yield* told(people.colleague), ["returned"])

          // Looking again tells nobody again.
          yield* detect(136)
          assert.deepStrictEqual(yield* told(people.colleague), ["returned"])

          // A warning about the ticket goes to who can give it to somebody else.
          const before = (yield* told(people.admin)).length
          yield* detect(185)
          assert.strictEqual((yield* open).severity, "medium")
          assert.lengthOf(yield* told(people.admin), before + 1)

          assert.deepStrictEqual(yield* ofAgent, {
            userAccountId: people.agent,
            status: "suspended",
            work: held.filter(({ kind }) => kind !== "situations.situation"),
          })

          // Taken and given back a second time.
          yield* situations.assign({ ...admin, situationIds: [id], ownerId: people.colleague })
          yield* authorization.removeMember({ tenantId, userAccountId: people.colleague })
          yield* detect(190)
          assert.strictEqual((yield* open).ownerId, null)

          // Somebody who is no member any more can still have work.
          yield* authorization.removeMember({ tenantId, userAccountId: people.agent })
          const gone = yield* ofAgent
          assert.strictEqual(gone.status, null)
          assert.deepInclude(gone.work, { kind: "helpdesk.ticket", count: 1 })
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }),
    ),
  { timeout: 300_000 },
)
