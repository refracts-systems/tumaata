import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { IdentityCapabilities } from "../../framework/modules/identity/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const { paymentMake: pay, paymentReceive: receive } = SettlementCapabilities
const reason = "Mulai membantu kas bulan ini"

/** The reason an effect is refused with, or its tag; null when it is done. */
const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, {
    onSuccess: () => null,
    onFailure: (error) => ("reason" in error ? error.reason : error._tag),
  })

// ADR-0223.
it.effect.skipIf(databaseUrl === undefined)(
  "lets a person ask for a role, and gives it only when somebody else says so",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const fixture = yield* accessFixture(client, [
          "admin",
          "second",
          "manager",
          "clerk",
          "away",
        ])

        const { authorization, requests, roles, duties, managers, tenantId } = fixture
        const { people, allow, as, access } = fixture
        const [admin, second, clerk] = [as(people.admin), as(people.second), as(people.clerk)]

        yield* allow(people.admin, [
          ...Object.values(AuthorizationCapabilities),
          IdentityCapabilities.membershipManagerSet,
        ])
        yield* allow(people.second, [AuthorizationCapabilities.roleAssign])
        yield* managers.set({ ...admin, userAccountId: people.clerk, managerId: people.manager })
        yield* authorization.suspendMember({ tenantId, userAccountId: people.away })

        const legalEntityId = yield* fixture.addLegalEntity
        const payers = yield* roles.create({ ...admin, name: "Pembayar", capabilities: [pay] })
        const cashiers = yield* roles.create({ ...admin, name: "Kasir", capabilities: [receive] })
        const ask = { ...clerk, roleId: payers.id, reason }

        // ---- Any active member can ask, once for the same role and place, and it gives nothing.
        assert.deepStrictEqual(yield* requests.roles(clerk), [
          { id: cashiers.id, name: "Kasir" },
          { id: payers.id, name: "Pembayar" },
        ])

        const asked = yield* requests.ask({ ...ask, legalEntityId, validTo: "2999-06-30" })

        assert.deepStrictEqual(
          [
            yield* refusal(requests.ask({ ...ask, legalEntityId })),
            yield* refusal(requests.ask({ ...ask, ...as(people.away) })),
            yield* refusal(requests.ask({ ...ask, validTo: "2020-01-01" })),
            yield* refusal(requests.ask({ ...ask, legalEntityId: tenantId })),
            yield* refusal(requests.ask({ ...ask, reason: " " })),
            yield* access(people.clerk, pay),
          ],
          [
            "already_waiting",
            "TenantMembershipNotActive",
            "GrantEndsInPast",
            "GrantLegalEntityNotFound",
            "SchemaError",
            "denied",
          ],
        )

        // ---- Whoever may give the role answers, and sees whom to ask about it.
        const answer = { requestId: asked.id }
        assert.deepStrictEqual(
          (yield* requests.waiting(admin)).map(({ id, managerId }) => [id, managerId]),
          [[asked.id, people.manager]],
        )
        assert.deepStrictEqual(
          [
            yield* refusal(requests.waiting(clerk)),
            yield* refusal(requests.grant({ ...clerk, ...answer })),
            yield* refusal(requests.withdraw({ ...admin, ...answer })),
            yield* refusal(requests.grant({ ...admin, ...answer, validTo: "2999-07-01" })),
          ],
          [
            "AuthorizationDenied",
            "AuthorizationDenied",
            "AccessRequestNotFound",
            "longer_than_asked",
          ],
        )

        // ---- A conflict of duties stops the answer as it stops any grant, and the request waits on.
        yield* allow(people.clerk, [receive])
        const rule = yield* duties.create({ ...admin, first: pay, second: receive, risk: "Risiko" })
        assert.strictEqual(
          yield* refusal(requests.grant({ ...admin, ...answer })),
          "DutyConflictOpen",
        )
        assert.lengthOf(yield* requests.waiting(admin), 1)
        yield* duties.remove({ reason: "Agreed with finance", ...admin, ruleId: rule.id })

        // ---- A yes writes an ordinary grant, here for a shorter time than was asked for.
        const granted = yield* requests.grant({ ...admin, ...answer, validTo: "2999-03-31" })
        const [grant] = yield* roles.listGrants({ ...admin, roleId: payers.id })

        assert.deepStrictEqual(
          [granted.outcome?.answer, granted.outcome?.by, granted.outcome?.grantId],
          ["granted", people.admin, grant!.id],
        )
        assert.deepStrictEqual(
          [grant!.userAccountId, grant!.legalEntityId, grant!.validTo, grant!.reason],
          [people.clerk, legalEntityId, "2999-03-31", reason],
        )
        assert.deepStrictEqual(
          [
            yield* refusal(requests.decline({ ...admin, ...answer, note: "Terlambat" })),
            yield* refusal(requests.withdraw({ ...clerk, ...answer })),
            yield* refusal(requests.ask({ ...ask, legalEntityId })),
          ],
          ["already_answered", "already_answered", "RoleAlreadyGranted"],
        )

        // ---- A no has a note, a withdrawal needs none, and after either one can ask again.
        const wider = yield* requests.ask(ask)
        yield* requests.decline({ ...admin, requestId: wider.id, note: "Cukup untuk satu PT" })
        const again = yield* requests.ask(ask)
        yield* requests.withdraw({ ...clerk, requestId: again.id })

        assert.deepStrictEqual(
          (yield* requests.mine(clerk)).map(({ outcome }) => [outcome?.answer, outcome?.note]),
          [
            ["withdrawn", null],
            ["declined", "Cukup untuk satu PT"],
            ["granted", null],
          ],
        )

        // ---- Nobody answers their own request; another administrator does.
        const own = yield* requests.ask({ ...admin, roleId: cashiers.id, reason })
        assert.strictEqual(
          yield* refusal(requests.grant({ ...admin, requestId: own.id })),
          "own_request",
        )
        yield* requests.grant({ ...second, requestId: own.id })
        assert.strictEqual(yield* access(people.admin, receive), "role")

        // The database refuses an answer by the person who asked, whatever wrote it.
        const last = yield* requests.ask(ask)

        const forged = yield* Effect.tryPromise(
          () => client`update "authorization".access_requests set answer = 'declined', note = 'x',
            answered_by = ${people.clerk}, answered_at = now() where id = ${last.id}`,
        ).pipe(Effect.flip)

        assert.include(String(forged.cause), "access_requests_answered_by_check")
      }),
    ),
  { timeout: 120_000 },
)

// ADR-0245.
it.effect.skipIf(databaseUrl === undefined)(
  "lets a person ask for emergency access, and only whoever may give it answers",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { requests, roles, emergencies, people, allow, as, access } = yield* accessFixture(
          client,
          ["admin", "assigner", "guard", "clerk"],
        )

        const [admin, assigner] = [as(people.admin), as(people.assigner)]
        const [guard, clerk] = [as(people.guard), as(people.clerk)]
        yield* allow(people.admin, Object.values(AuthorizationCapabilities))
        yield* allow(people.assigner, [AuthorizationCapabilities.roleAssign])
        yield* allow(people.guard, [AuthorizationCapabilities.emergencyGrant])

        const payers = yield* roles.create({ ...admin, name: "Pembayar", capabilities: [pay] })
        const ask = { ...clerk, roleId: payers.id, reason }

        assert.deepStrictEqual(
          [
            yield* refusal(requests.ask({ ...ask, emergencyHours: 5 })),
            yield* refusal(requests.ask({ ...ask, emergencyHours: 2, validTo: "2999-01-01" })),
          ],
          ["EmergencyTooLong", "hours_or_last_day"],
        )

        // ---- It can wait beside an ordinary request, and each goes to the people who may answer it.
        const ordinary = yield* requests.ask(ask)
        const urgent = yield* requests.ask({ ...ask, emergencyHours: 4 })
        assert.strictEqual(
          yield* refusal(requests.ask({ ...ask, emergencyHours: 1 })),
          "already_waiting",
        )

        const seenBy = (who: typeof admin) =>
          Effect.map(requests.waiting(who), (found) => found.map(({ id }) => id))

        assert.deepStrictEqual(
          [yield* seenBy(admin), yield* seenBy(assigner), yield* seenBy(guard)],
          [[ordinary.id, urgent.id], [ordinary.id], [urgent.id]],
        )

        const answer = { requestId: urgent.id }
        assert.deepStrictEqual(
          [
            yield* refusal(requests.grant({ ...assigner, ...answer })),
            yield* refusal(requests.decline({ ...assigner, ...answer, note: "Tidak" })),
            yield* refusal(requests.grant({ ...guard, requestId: ordinary.id })),
            yield* refusal(requests.grant({ ...guard, ...answer, emergencyHours: 5 })),
            yield* refusal(requests.grant({ ...guard, ...answer, validTo: "2999-01-01" })),
            yield* refusal(
              requests.grant({ ...assigner, requestId: ordinary.id, emergencyHours: 1 }),
            ),
          ],
          [
            "AuthorizationDenied",
            "AuthorizationDenied",
            "AuthorizationDenied",
            "longer_than_asked",
            "hours_or_last_day",
            "hours_or_last_day",
          ],
        )

        // ---- What the tenant allows now counts, not what it allowed when it was asked for.
        yield* emergencies.setPolicy({
          reason: "Agreed with finance",
          ...admin,
          emergencyHours: 2,
          reviewMonths: 3,
        })
        assert.strictEqual(
          yield* refusal(requests.grant({ ...guard, ...answer })),
          "EmergencyTooLong",
        )

        const granted = yield* requests.grant({ ...guard, ...answer, emergencyHours: 2 })
        const [given] = yield* emergencies.list(admin)
        assert.strictEqual(granted.outcome?.grantId, given!.grant.id)
        assert.strictEqual(
          Date.parse(given!.grant.endsAt!) - Date.parse(given!.grant.grantedAt),
          2 * 3_600_000,
        )
        assert.strictEqual(yield* access(people.clerk, pay), "role")
        assert.deepStrictEqual(yield* seenBy(admin), [ordinary.id])
      }),
    ),
  { timeout: 120_000 },
)
