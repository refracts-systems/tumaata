import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { BillingCapabilities } from "../../erp/modules/billing/mod.ts"
import { PartyCapabilities } from "../../erp/modules/party/mod.ts"
import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// ADR-0191.
it.effect.skipIf(databaseUrl === undefined)(
  "reports who holds two duties that should be apart, and where",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, teams, duties, tenantId, people, allow, as, addLegalEntity } =
          yield* accessFixture(client, [
            "admin",
            "auditor",
            "both",
            "teamed",
            "limited",
            "apart",
            "suspended",
          ])

        const { partyBankAccountAdd: bank } = PartyCapabilities
        const { paymentMake: pay } = SettlementCapabilities

        yield* allow(people.admin, Object.values(AuthorizationCapabilities))
        yield* allow(people.auditor, [AuthorizationCapabilities.dutyRuleRead])

        const admin = as(people.admin)
        const auditor = as(people.auditor)
        const here = yield* addLegalEntity
        const there = yield* addLegalEntity

        // ---- Rules: one per pair, whatever the order, and only for who may configure them.
        const risk = "Mengganti rekening pemasok lalu membayar ke sana"
        const rule = yield* duties.create({ ...admin, first: pay, second: bank, risk })

        assert.deepStrictEqual(
          [
            yield* refusal(duties.create({ ...admin, first: bank, second: pay, risk })),
            yield* refusal(duties.create({ ...admin, first: pay, second: pay, risk })),
            yield* refusal(duties.create({ ...auditor, first: bank, second: pay, risk })),
            yield* refusal(duties.conflicts(as(people.both))),
          ],
          ["DutyRuleExists", "DutyRuleInvalid", "AuthorizationDenied", "AuthorizationDenied"],
        )
        assert.lengthOf(yield* duties.conflicts(auditor), 0)

        // ---- Holding both directly, through a team, and in one legal entity.
        yield* allow(people.both, [bank, pay])
        yield* allow(people.teamed, [bank])
        yield* allow(people.limited, [bank])
        yield* allow(people.suspended, [bank, pay])
        yield* authorization.suspendMember({ tenantId, userAccountId: people.suspended })

        const payers = yield* roles.create({ ...admin, name: "Pembayar", capabilities: [pay] })
        const team = yield* teams.create({ ...admin, name: "Kas", owner: people.admin })
        const reason = "Jabatan"

        yield* teams.addMember({ ...admin, teamId: team.id, userAccountId: people.teamed })
        yield* roles.grant({ ...admin, roleId: payers.id, teamId: team.id, reason })

        const limitedGrant = yield* roles.grant({
          ...admin,
          roleId: payers.id,
          userAccountId: people.limited,
          legalEntityId: here,
          reason,
        })

        const report = duties
          .conflicts(auditor)
          .pipe(
            Effect.map(
              (found) => new Map(found.map((row) => [row.userAccountId, row.legalEntityIds])),
            ),
          )

        assert.deepStrictEqual(
          yield* report,
          new Map([
            ...[people.both, people.teamed].toSorted().map((person) => [person, null] as const),
            [people.limited, [here]],
          ]),
        )

        // ---- A revoked grant and a removed rule leave the report.
        yield* roles.revoke({ ...admin, grantId: limitedGrant.id })
        assert.isFalse((yield* report).has(people.limited))

        yield* duties.remove({ ...admin, ruleId: rule.id })
        assert.lengthOf(yield* duties.list(auditor), 0)
        assert.lengthOf(yield* duties.conflicts(auditor), 0)
        assert.strictEqual(
          yield* refusal(duties.remove({ ...admin, ruleId: rule.id })),
          "DutyRuleNotFound",
        )

        // ---- Two limited grants conflict only in an entity they share.
        const { supplierBillCreate: bill } = BillingCapabilities
        const billRule = yield* duties.create({ ...admin, first: bill, second: pay, risk })
        const billers = yield* roles.create({ ...admin, name: "Tagihan", capabilities: [bill] })

        const give = (roleId: string, legalEntityId: string) =>
          roles.grant({ ...admin, roleId, userAccountId: people.apart, legalEntityId, reason })

        yield* give(payers.id, here)
        yield* give(billers.id, there)
        assert.lengthOf(yield* duties.conflicts(auditor), 0)

        yield* give(billers.id, here)
        assert.deepStrictEqual(yield* duties.conflicts(auditor), [
          { ruleId: billRule.id, userAccountId: people.apart, legalEntityIds: [here] },
        ])
      }),
    ),
  { timeout: 300_000 },
)
