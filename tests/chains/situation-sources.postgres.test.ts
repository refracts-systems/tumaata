import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { runExtensionMigrations } from "../../erp/runtime/migrator/extensions.ts"
import { HelpdeskCapabilities, HelpdeskService } from "../../extensions/helpdesk/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { IdentityCapabilities } from "../../framework/modules/identity/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const minutes = 60_000
const reason = "Jabatan"

// ADR-0202, ADR-0198 decision 7, ADR-0199 decisions 5 and 6, ADR-0223 decision 6.
it.effect.skipIf(databaseUrl === undefined)(
  "tells people about ticket deadlines, ending exceptions, and access reviews",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const fixture = yield* accessFixture(client, [
          "admin",
          "agent",
          "both",
          "local",
          "manager",
          "owner",
        ])

        yield* runExtensionMigrations(client)

        const { authorization, duties, managers, requests, reviews, roles, tenantId } = fixture
        const { people, allow, as } = fixture
        const admin = as(people.admin)

        yield* allow(people.admin, [
          ...Object.values(AuthorizationCapabilities),
          ...Object.values(HelpdeskCapabilities),
          ...Object.values(SituationsCapabilities),
          IdentityCapabilities.membershipManagerSet,
        ])
        yield* allow(people.agent, [
          HelpdeskCapabilities.ticketRead,
          HelpdeskCapabilities.ticketResolve,
        ])

        const { legalEntityId } = yield* Effect.promise(() =>
          seedLegalEntity(client, tenantId, "PT Contoh"),
        )

        const readers = yield* roles.create({
          ...admin,
          name: "Pembaca",
          capabilities: [SituationsCapabilities.situationRead],
        })

        yield* roles.grant({
          ...admin,
          roleId: readers.id,
          userAccountId: people.local,
          legalEntityId,
          reason,
        })

        yield* Effect.gen(function* () {
          const helpdesk = yield* HelpdeskService
          const situations = yield* SituationsService
          const entity = { ...admin, legalEntityId }

          const detect = (place: string | null, at: string) =>
            situations.detect({ ...admin, legalEntityId: place, at })

          const open = Effect.map(situations.list({ ...admin, status: "open" }), (found) =>
            found.map(({ type, severity }) => [type, severity]).toSorted(),
          )

          const told = (userAccountId: string) =>
            Effect.map(situations.listInbox(as(userAccountId)), (items) =>
              items
                .toSorted((a, b) => a.id.localeCompare(b.id))
                .map(({ situationType, kind, severity }) => [situationType, kind, severity]),
            )

          // ---- A ticket warns at 50%, 75%, and 100% of its promise, once each.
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

          const ticketId = ticket.id
          yield* helpdesk.assign({ ...admin, ticketId, assignee: people.agent })

          const after = (used: number) =>
            detect(
              legalEntityId,
              new Date(Date.parse(ticket.createdAt) + used * minutes).toISOString(),
            )

          const type = "ticket_resolution_deadline"
          const steps = []

          for (const used of [110, 125, 130, 185, 190, 245, 300]) {
            yield* after(used)
            steps.push((yield* open).map(([, severity]) => severity))
          }

          assert.deepStrictEqual(steps, [
            [],
            ["low"],
            ["low"],
            ["medium"],
            ["medium"],
            ["high"],
            ["high"],
          ])
          assert.deepStrictEqual(yield* told(people.agent), [
            [type, "opened", "low"],
            [type, "raised", "medium"],
            [type, "raised", "high"],
          ])

          yield* helpdesk.resolve({ ...as(people.agent), ticketId, resolution: "Kabel diganti" })
          yield* after(310)
          assert.deepStrictEqual(yield* open, [])

          // ---- An exception tells its owner a week before it ends, and again once it has.
          const { paymentMake: first, paymentReceive: second } = SettlementCapabilities
          yield* allow(people.both, [first, second])
          const rule = yield* duties.create({ ...admin, first, second, risk: "Risiko" })

          const exception = yield* duties.giveException({
            ...admin,
            ruleId: rule.id,
            userAccountId: people.both,
            owner: people.owner,
            reason,
            validTo: "2998-06-30",
          })

          yield* detect(null, "2998-06-01T09:00:00.000Z")
          assert.deepStrictEqual(yield* open, [])
          yield* detect(null, "2998-06-25T09:00:00.000Z")

          yield* Effect.promise(async () => {
            await client`set session_replication_role = replica`
            await client`update "authorization".duty_exceptions set valid_to = '2020-01-01'
              where id = ${exception.id}`
            await client`set session_replication_role = default`
          })
          yield* detect(null, "2998-07-01T09:00:00.000Z")

          assert.deepStrictEqual(yield* told(people.owner), [
            ["duty_exception_ending", "opened", "medium"],
            ["duty_exception_ending", "raised", "high"],
          ])

          // A situation of the whole tenant stays hidden from somebody limited to one legal entity.
          assert.deepStrictEqual(yield* open, [["duty_exception_ending", "high"]])
          assert.deepStrictEqual(
            yield* situations
              .list({ ...as(people.local) })
              .pipe(Effect.map((found) => found.map((situation) => situation.type))),
            [type],
          )
          assert.strictEqual(
            (yield* situations.detectionTimes(as(people.local)).pipe(Effect.flip))._tag,
            "AuthorizationDenied",
          )

          yield* duties.remove({ reason: "Agreed with finance", ...admin, ruleId: rule.id })
          yield* detect(null, "2998-07-02T09:00:00.000Z")
          assert.deepStrictEqual(yield* open, [])

          // ---- A review asks its managers just before the last day, and administrators after it.
          yield* managers.set({ ...admin, userAccountId: people.both, managerId: people.manager })
          const review = yield* reviews.open({ ...admin, dueOn: "2999-01-10" })

          yield* detect(null, "2999-01-01T09:00:00.000Z")
          assert.deepStrictEqual(yield* open, [])
          yield* detect(null, "2999-01-08T09:00:00.000Z")
          assert.deepStrictEqual(yield* told(people.manager), [
            ["access_review_unanswered", "opened", "medium"],
          ])

          yield* detect(null, "2999-01-11T09:00:00.000Z")
          assert.deepStrictEqual(
            (yield* told(people.admin)).filter(([found]) => found === "access_review_unanswered"),
            [["access_review_unanswered", "raised", "high"]],
          )
          yield* reviews.close({ ...admin, reviewId: review.id })

          // ---- The next review is due some months after the last, for whoever may open one.
          const { nextOn } = yield* reviews.list(admin)
          yield* detect(null, `${nextOn}T09:00:00.000Z`)
          assert.deepStrictEqual(yield* open, [["access_review_due", "medium"]])

          const [step] = yield* situations.suggestNextSteps({
            ...admin,
            situationIds: (yield* situations.list({ ...admin, status: "open" })).map(
              ({ id }) => id,
            ),
          })

          assert.strictEqual(step!.messageCode, "situations.next_step.open_access_reviews")
          assert.deepStrictEqual((yield* told(people.admin)).at(-1), [
            "access_review_due",
            "opened",
            "medium",
          ])

          // ---- A request is told at once to whoever may answer, again after days, and ends with the answer.
          const request = yield* requests.ask({ ...as(people.agent), roleId: readers.id, reason })

          const requested = Effect.map(open, (found) =>
            found.filter(([found]) => found === "access_request_waiting"),
          )

          const daysOn = (days: number) =>
            detect(null, new Date(Date.parse(request.askedAt) + days * 86_400_000).toISOString())

          yield* daysOn(0)
          assert.deepStrictEqual(yield* requested, [["access_request_waiting", "medium"]])
          yield* daysOn(3)
          assert.deepStrictEqual((yield* told(people.admin)).slice(-2), [
            ["access_request_waiting", "opened", "medium"],
            ["access_request_waiting", "raised", "high"],
          ])

          yield* requests.decline({ ...admin, requestId: request.id, note: "Tidak perlu" })
          yield* daysOn(4)
          assert.deepStrictEqual(yield* requested, [])

          // ---- Emergency access is told when it is asked for, and until somebody looked back (ADR-0245).
          const urgent = yield* requests.ask({
            ...as(people.agent),
            roleId: readers.id,
            emergencyHours: 1,
            reason,
          })

          const emergency = Effect.map(open, (found) =>
            found.filter(([type]) => String(type).startsWith("emergency_access")),
          )

          yield* daysOn(4)
          assert.deepStrictEqual(yield* emergency, [["emergency_access_asked", "high"]])

          const { outcome } = yield* requests.grant({ ...admin, requestId: urgent.id })
          yield* daysOn(4)
          assert.deepStrictEqual(yield* emergency, [])

          yield* Effect.promise(
            () => client`update "authorization".role_grants
              set revoked_at = now(), revoked_by = ${people.admin} where id = ${outcome!.grantId!}`,
          )
          yield* daysOn(0)
          assert.deepStrictEqual(yield* emergency, [["emergency_access_ended", "medium"]])
          yield* daysOn(4)
          assert.deepStrictEqual(yield* emergency, [["emergency_access_ended", "high"]])

          // ---- An emergency sign-in is told to whoever looks back at it and to its person (ADR-0239).
          yield* Effect.promise(
            () =>
              client`insert into "authorization".emergency_sign_ins
                (tenant_id, emergency_account_id, user_account_id, token_hash)
                values (${tenantId}, ${tenantId}, ${people.owner}, 'token')`,
          )
          yield* daysOn(5)
          const used = ["emergency_sign_in", "opened", "high"]
          assert.deepStrictEqual((yield* told(people.admin)).at(-1), used)
          assert.deepStrictEqual((yield* told(people.owner)).at(-1), used)
        }).pipe(Effect.provide(erpChainLayers(client, [], authorization)))
      }),
    ),
  { timeout: 120_000 },
)
