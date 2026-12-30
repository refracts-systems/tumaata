import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { PartyCapabilities } from "../../erp/modules/party/mod.ts"
import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { omitUndefined, uuidv7 } from "../../framework/foundation/mod.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import {
  AuthorizationCapabilities,
  CurrentAction,
} from "../../framework/modules/authorization/mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

const { partyBankAccountAdd: bank } = PartyCapabilities
const { paymentMake: pay } = SettlementCapabilities

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// ADR-0199 decision 3.
it.effect.skipIf(databaseUrl === undefined)(
  "gives access for a few hours, keeps what it was used for, and has someone else review it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, emergencies, duties, roles, tenantId, people, allow, as, access } =
          yield* accessFixture(client, ["admin", "helper", "auditor", "stranger"])

        const admin = as(people.admin)
        yield* allow(people.admin, Object.values(AuthorizationCapabilities))
        yield* allow(people.auditor, [AuthorizationCapabilities.emergencyReview])
        yield* allow(people.helper, [bank, AuthorizationCapabilities.emergencyReview])

        const payers = yield* roles.create({
          ...admin,
          name: "Pembayar",
          capabilities: [pay, bank],
        })

        const ask = {
          ...admin,
          roleId: payers.id,
          userAccountId: people.helper,
          hours: 4,
          reason: "Bank tutup jam tiga",
        }

        // ---- Limits: hours, oneself, and the duties of the tenant.
        assert.deepStrictEqual(
          [
            yield* refusal(emergencies.give({ ...ask, hours: 5 })),
            yield* refusal(emergencies.give({ ...ask, hours: 0 })),
            yield* refusal(emergencies.give({ ...ask, userAccountId: people.admin })),
            yield* refusal(emergencies.give({ ...ask, ...as(people.auditor) })),
          ],
          ["EmergencyTooLong", "SchemaError", "SelfGrantForbidden", "AuthorizationDenied"],
        )

        yield* emergencies.setPolicy({
          reason: "Agreed with finance",
          ...admin,
          emergencyHours: 8,
          reviewMonths: 6,
        })
        assert.deepStrictEqual(yield* emergencies.policy(admin), {
          emergencyHours: 8,
          reviewMonths: 6,
        })

        const rule = yield* duties.create({ ...admin, first: pay, second: bank, risk: "Risiko" })
        assert.strictEqual(yield* refusal(emergencies.give(ask)), "DutyConflictOpen")
        yield* duties.remove({ reason: "Agreed with finance", ...admin, ruleId: rule.id })

        const { grant } = yield* emergencies.give({ ...ask, hours: 8 })
        assert.isTrue(grant.inForce)
        assert.strictEqual(Date.parse(grant.endsAt!) - Date.parse(grant.grantedAt), 8 * 3_600_000)
        assert.strictEqual(yield* refusal(emergencies.give(ask)), "RoleAlreadyGranted")

        // ---- A decision names the grant only where nothing else allowed it, and that is a use.
        const viaEmergency = (capability: typeof bank | typeof pay) =>
          authorization
            .authorize({ ...as(people.helper), capability })
            .pipe(Effect.map(({ emergencyGrantId }) => emergencyGrantId ?? null))

        /** The same inside one request, as the API runs it. */
        const inRequest = (requestId: string, method: string, path: string) =>
          viaEmergency(pay).pipe(Effect.provideService(CurrentAction, { requestId, method, path }))

        assert.isNull(yield* viaEmergency(bank))
        assert.strictEqual(yield* viaEmergency(pay), grant.id)
        assert.strictEqual(yield* viaEmergency(pay), grant.id)

        // ---- Each request is kept once, however often it asks, with what it was and on what.
        const [first, second] = [uuidv7(), uuidv7()]
        yield* inRequest(first, "GET", "/payments")
        yield* inRequest(first, "GET", "/payments")
        yield* inRequest(second, "POST", `/payments/${first}/void`)

        const actions = (after?: string) =>
          emergencies.actions({
            ...as(people.auditor),
            grantId: grant.id,
            ...omitUndefined({ after }),
          })

        const done = yield* actions()
        assert.deepStrictEqual(
          done.map(({ capability, method, path }) => [capability, method, path]),
          [
            [pay, "GET", "/payments"],
            [pay, "POST", `/payments/${first}/void`],
          ],
        )
        assert.lengthOf(yield* actions(done[0]!.id), 1)
        assert.deepStrictEqual(
          [
            yield* refusal(emergencies.actions({ ...as(people.auditor), grantId: tenantId })),
            yield* refusal(emergencies.actions({ ...as(people.stranger), grantId: grant.id })),
          ],
          ["RoleGrantNotFound", "AuthorizationDenied"],
        )

        const listed = emergencies.list(as(people.auditor))
        const toReview = emergencies.list({ ...as(people.auditor), toReview: true })
        assert.deepStrictEqual(
          (yield* listed).map(({ uses }) => uses.map(({ capability }) => capability)),
          [[pay]],
        )
        assert.lengthOf(yield* toReview, 0)

        // ---- It is reviewed once, after it ended, by someone else.
        const answer = { grantId: grant.id, justified: true, note: "Sesuai bukti transfer" }
        const byAuditor = emergencies.review({ ...as(people.auditor), ...answer })
        const early = yield* byAuditor.pipe(Effect.flip)

        yield* Effect.promise(
          () =>
            client`update "authorization".role_grants set created_at = created_at - interval '1 day',
              ends_at = ends_at - interval '1 day' where id = ${grant.id}`,
        )

        assert.strictEqual(yield* access(people.helper, pay), "denied")
        assert.strictEqual(yield* access(people.helper, bank), "membership")
        assert.lengthOf(yield* toReview, 1)

        const own = yield* emergencies.review({ ...as(people.helper), ...answer }).pipe(Effect.flip)

        const { review } = yield* byAuditor
        const again = yield* byAuditor.pipe(Effect.flip)

        assert.deepStrictEqual(
          [early, own, again].map((error) => ("reason" in error ? error.reason : error._tag)),
          ["still_in_force", "own_access", "already_reviewed"],
        )
        assert.deepStrictEqual(
          [review?.justified, review?.reviewedBy, review?.note],
          [true, people.auditor, answer.note],
        )
        assert.lengthOf(yield* toReview, 0)

        // ---- An ordinary grant is no emergency access, and does not wait for one to end.
        yield* emergencies.give(ask)
        yield* roles.grant({
          ...admin,
          roleId: payers.id,
          userAccountId: people.helper,
          reason: "Jabatan",
        })
        assert.isNull(yield* viaEmergency(pay))
        assert.lengthOf(yield* listed, 2)
        assert.strictEqual(
          yield* refusal(
            emergencies.review({ ...as(people.auditor), ...answer, grantId: tenantId }),
          ),
          "RoleGrantNotFound",
        )
      }),
    ),
  { timeout: 300_000 },
)
