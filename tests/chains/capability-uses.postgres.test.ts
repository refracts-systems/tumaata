import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const { paymentMake: pay, paymentReceive: receive } = SettlementCapabilities

// ADR-0225.
it.effect.skipIf(databaseUrl === undefined)(
  "keeps the last day a capability was used, and shows it to who reviews the access",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, emergencies, reviews, roles, people, allow, as } =
          yield* accessFixture(client, ["admin", "clerk", "helper"])

        const admin = as(people.admin)
        yield* allow(people.admin, Object.values(AuthorizationCapabilities))

        const both = yield* roles.create({ ...admin, name: "Kas", capabilities: [pay, receive] })
        const given = { ...admin, roleId: both.id, reason: "Jabatan" }
        yield* roles.grant({ ...given, userAccountId: people.clerk })
        yield* emergencies.give({ ...given, userAccountId: people.helper, hours: 1 })

        const uses = (userAccountId: string) =>
          Effect.promise(
            () => client<
              Array<{ capability: string; first: string; last: string; version: string }>
            >`
              select capability, first_used_on::text as first, last_used_on::text as last,
                xmin::text as version
              from "authorization".capability_uses where user_account_id = ${userAccountId}
              order by capability`,
          )

        const use = (userAccountId: string, capability: typeof pay | typeof receive) =>
          authorization.authorize({ ...as(userAccountId), capability })

        const today = new Date().toISOString().slice(0, 10)

        // ---- One row and one write a day; a refusal and emergency access are no use of it.
        yield* use(people.clerk, pay)
        const [first] = yield* uses(people.clerk)
        yield* use(people.clerk, pay)
        yield* authorization.warehouseReach({ ...as(people.clerk), capability: pay })
        assert.deepStrictEqual(yield* uses(people.clerk), [first!])
        assert.deepStrictEqual([first!.capability, first!.first, first!.last], [pay, today, today])

        yield* use(people.helper, pay)
        yield* authorization.legalEntityReach({ ...as(people.helper), capability: receive })
        yield* authorization
          .authorize({ ...as(people.clerk), capability: AuthorizationCapabilities.roleAssign })
          .pipe(Effect.flip)
        assert.lengthOf(yield* uses(people.helper), 0)
        assert.lengthOf(yield* uses(people.clerk), 1)

        // ---- A later day moves the last one only.
        yield* Effect.promise(
          () => client`update "authorization".capability_uses
            set first_used_on = '2026-01-05', last_used_on = '2026-02-05'
            where user_account_id = ${people.clerk}`,
        )

        // ---- Somebody else is keeping the same use in a transaction that is still open: nobody waits.
        const lock = `capability-use:${admin.tenantId}:${people.clerk}:${pay}`
        const other = yield* Effect.promise(() => client.reserve())
        yield* Effect.promise(async () => {
          await other`begin`
          await other`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`
        })
        yield* use(people.clerk, pay)
        yield* Effect.promise(async () => {
          await other`rollback`
          other.release()
        })
        assert.strictEqual((yield* uses(people.clerk))[0]!.last, "2026-02-05")

        const review = yield* reviews.open({ ...admin, dueOn: "2999-01-01" })

        const access = reviews
          .items({ ...admin, reviewId: review.id })
          .pipe(
            Effect.map((items) =>
              items.flatMap(({ userAccountId, lastUsedOn, unused, usesKnownSince }) =>
                userAccountId === people.clerk ? [{ lastUsedOn, unused, usesKnownSince }] : [],
              ),
            ),
          )

        const seen = { unused: [receive], usesKnownSince: "2026-01-05" }
        assert.deepStrictEqual(yield* access, [{ ...seen, lastUsedOn: "2026-02-05" }])

        yield* use(people.clerk, pay)
        assert.deepStrictEqual(yield* access, [{ ...seen, lastUsedOn: today }])
        assert.strictEqual((yield* uses(people.clerk))[0]!.first, "2026-01-05")
      }),
    ),
  { timeout: 120_000 },
)
