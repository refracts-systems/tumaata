import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { PartyCapabilities } from "../../erp/modules/party/mod.ts"
import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const { partyBankAccountAdd: bank } = PartyCapabilities
const { paymentMake: pay } = SettlementCapabilities
const reason = "Jabatan"

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

it.effect.skipIf(databaseUrl === undefined)(
  "refuses access that gives somebody two duties, whatever way it comes, and writes nothing",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, teams, duties, tenantId, people, allow, as } =
          yield* accessFixture(client, ["admin", "owner", "direct", "asked", "teamed", "raced"])

        const admin = as(people.admin)
        yield* allow(people.admin, Object.values(AuthorizationCapabilities))
        const rule = yield* duties.create({ ...admin, first: pay, second: bank, risk: "Risiko" })

        const payers = yield* roles.create({ ...admin, name: "Pembayar", capabilities: [pay] })
        const plain = yield* roles.create({ ...admin, name: "Kosong", capabilities: [] })
        const payTeam = yield* teams.create({ ...admin, name: "Kas", owner: people.owner })

        for (const person of [people.direct, people.asked, people.teamed]) {
          yield* allow(person, [bank])
        }

        const payersTo = (recipient: { userAccountId: string } | { teamId: string }) =>
          roles.grant({ ...admin, roleId: payers.id, ...recipient, reason })

        const addAsked = teams.addMember({
          ...admin,
          teamId: payTeam.id,
          userAccountId: people.asked,
        })

        const widenPlain = roles.update({ ...admin, roleId: plain.id, capabilities: [pay] })

        // The team has a holder of the other duty before it gets the role, and the other way around.
        yield* teams.addMember({ ...admin, teamId: payTeam.id, userAccountId: people.teamed })
        yield* roles.grant({ ...admin, roleId: plain.id, userAccountId: people.direct, reason })

        const direct = { tenantId, userAccountId: people.direct, capability: pay }

        assert.deepStrictEqual(
          [
            yield* refusal(authorization.grant(direct)),
            yield* refusal(payersTo({ userAccountId: people.direct })),
            yield* refusal(payersTo({ teamId: payTeam.id })),
            yield* refusal(widenPlain),
          ],
          Array.from({ length: 4 }, () => "DutyConflictOpen"),
        )

        yield* teams.removeMember({ ...admin, teamId: payTeam.id, userAccountId: people.teamed })
        yield* payersTo({ teamId: payTeam.id })
        assert.strictEqual(yield* refusal(addAsked), "DutyConflictOpen")

        // ---- Nothing of the refused changes stayed.
        for (const person of [people.direct, people.asked, people.teamed]) {
          const held = yield* authorization.listEffectiveCapabilities({
            tenantId,
            userAccountId: person,
          })

          assert.deepStrictEqual(held.tenant, [bank])
        }

        assert.lengthOf(yield* duties.conflicts(admin), 0)

        // ---- The refusal names the rule, the person, and the place.
        const refused = yield* authorization.grant(direct).pipe(Effect.flip)

        assert.deepStrictEqual("conflicts" in refused ? refused.conflicts : null, [
          {
            ruleId: rule.id,
            risk: "Risiko",
            userAccountId: people.direct,
            legalEntityId: null,
            warehouseId: null,
          },
        ])

        // ---- The two halves given at the same time do not both get in.
        const halves = yield* Effect.all(
          [bank, pay].map((capability) =>
            refusal(authorization.grant({ tenantId, userAccountId: people.raced, capability })),
          ),
          { concurrency: "unbounded" },
        )

        assert.sameMembers(halves, [null, "DutyConflictOpen"])
      }),
    ),
  { timeout: 300_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "lets an exception cover a conflict until it ends, and then shows the conflict again",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, duties, tenantId, people, allow, as, access, addLegalEntity } =
          yield* accessFixture(client, ["admin", "owner", "both", "away"])

        const admin = as(people.admin)
        yield* allow(people.admin, Object.values(AuthorizationCapabilities))
        const here = yield* addLegalEntity
        const rule = yield* duties.create({ ...admin, first: pay, second: bank, risk: "Risiko" })
        yield* allow(people.both, [bank])
        yield* authorization.suspendMember({ tenantId, userAccountId: people.away })

        const exception = {
          ...admin,
          ruleId: rule.id,
          userAccountId: people.both,
          owner: people.owner,
          reason,
          validTo: "2999-01-01",
        }

        // ---- Somebody else answers for it, it names a real rule, and it has not ended already.
        assert.deepStrictEqual(
          [
            yield* refusal(duties.giveException({ ...exception, owner: people.both })),
            yield* refusal(
              duties.giveException({
                ...exception,
                userAccountId: people.admin,
                owner: people.owner,
              }),
            ),
            yield* refusal(duties.giveException({ ...exception, owner: people.away })),
            yield* refusal(duties.giveException({ ...exception, ruleId: people.both })),
            yield* refusal(duties.giveException({ ...exception, legalEntityId: people.both })),
            yield* refusal(duties.giveException({ ...exception, validTo: "2020-01-01" })),
            yield* refusal(duties.giveException({ ...exception, ...as(people.owner) })),
          ],
          [
            "DutyExceptionOwnerInvalid",
            "DutyExceptionOwnerInvalid",
            "TenantMembershipNotActive",
            "DutyRuleNotFound",
            "GrantLegalEntityNotFound",
            "GrantEndsInPast",
            "AuthorizationDenied",
          ],
        )

        // ---- One for a legal entity does not cover the whole tenant.
        const grantPay = authorization.grant({
          tenantId,
          userAccountId: people.both,
          capability: pay,
        })

        yield* duties.giveException({ ...exception, legalEntityId: here })
        assert.strictEqual(yield* refusal(grantPay), "DutyConflictOpen")

        const whole = yield* duties.giveException(exception)
        yield* grantPay

        const open = duties
          .conflicts(admin)
          .pipe(Effect.map((found) => found.map((conflict) => conflict.open)))

        assert.deepStrictEqual(yield* open, [false])

        // ---- Past its last day the conflict is open, and nobody lost access.
        yield* Effect.promise(
          () =>
            client`update "authorization".duty_exceptions set valid_to = '2020-01-01'
              where id = ${whole.id}`,
        )
        assert.deepStrictEqual(yield* open, [true])
        assert.strictEqual(yield* access(people.both, pay), "membership")

        // ---- Ending it does the same, once.
        const second = yield* duties.giveException(exception)
        assert.deepStrictEqual(yield* open, [false])
        const end = duties.endException({ ...admin, exceptionId: second.id })
        yield* end
        assert.deepStrictEqual(yield* open, [true])
        assert.strictEqual(yield* refusal(end), "DutyExceptionNotFound")
      }),
    ),
  { timeout: 300_000 },
)
