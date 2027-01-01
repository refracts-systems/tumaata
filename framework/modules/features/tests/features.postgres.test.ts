import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { accessFixture } from "../../../../tests/support/access-fixture.ts"
import { partial } from "../../../../tests/support/partial.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { Database } from "../../../foundation/mod.ts"
import { AuthService, type AuthServiceContract } from "../../auth/mod.ts"
import { AuthorizationService } from "../../authorization/mod.ts"
import type { Feature } from "../../module/mod.ts"
import { FeatureCapabilities, featuresLayer, FeatureService } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

const feature = (name: string, deliveredOn: string, onForAllFrom: string): Feature => ({
  id: `orders.${name}`,
  title: { id: name, en: name },
  change: { id: "Cara kerjanya berubah.", en: "The work changes." },
  deliveredOn,
  onForAllFrom,
})

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// ADR-0308
it.effect.skipIf(databaseUrl === undefined)(
  "leaves a change of work off until the company turns it on or its day comes",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { database, authorization, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "clerk",
          "nobody",
        ])

        yield* allow(people.admin, Object.values(FeatureCapabilities))
        yield* allow(people.clerk, [FeatureCapabilities.read])

        const features = yield* Effect.provide(
          FeatureService,
          featuresLayer([
            feature("split", "2027-01-03", "2027-02-01"),
            feature("for_all", "2026-06-01", "2027-01-31"),
            feature("before_company", "2027-01-02", "2027-06-01"),
          ]).pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(
                  AuthService,
                  partial<AuthServiceContract>()({
                    currentTenantDay: () =>
                      Effect.succeed({
                        date: "2027-01-31",
                        timeZone: "Asia/Jakarta",
                        startedOn: "2027-01-02",
                      }),
                  }),
                ),
                Layer.succeed(Database, database),
                Layer.succeed(AuthorizationService, authorization),
              ),
            ),
          ),
        )

        const admin = as(people.admin)
        const clerk = as(people.clerk)
        const reason = "Gudang sudah dilatih"

        assert.deepStrictEqual(
          (yield* features.list(clerk)).map(({ id, on, because }) => [id, on, because]),
          [
            ["orders.split", false, "not_chosen"],
            ["orders.for_all", true, "on_for_all"],
            ["orders.before_company", true, "new_company"],
          ],
        )

        const turnOn = { feature: "orders.split", on: true, reason }
        assert.strictEqual((yield* features.choose({ ...admin, ...turnOn })).because, "chosen")
        assert.isTrue(yield* features.isOn(admin.tenantId, "orders.split"))

        // A company may go back as long as the day for all has not come.
        yield* features.choose({ ...admin, ...turnOn, on: false })
        assert.isFalse(yield* features.isOn(admin.tenantId, "orders.split"))
        yield* features.choose({ ...admin, ...turnOn, feature: "orders.before_company", on: false })
        assert.isFalse(yield* features.isOn(admin.tenantId, "orders.before_company"))

        const history = yield* Effect.promise(
          () => client<{ subject: string; before: unknown; after: unknown; reason: string }[]>`
            select subject, before, after, reason from "authorization".rule_changes
            where rule = 'features.feature' order by id
          `,
        )

        assert.deepStrictEqual(
          history.map((change) => ({ ...change })),
          [
            { subject: "orders.split", before: { on: false }, after: { on: true }, reason },
            { subject: "orders.split", before: { on: true }, after: { on: false }, reason },
            {
              subject: "orders.before_company",
              before: { on: true },
              after: { on: false },
              reason,
            },
          ],
        )

        const refused = (caller: typeof admin, id: string) =>
          refusal(features.choose({ ...caller, ...turnOn, feature: id, on: false }))

        assert.strictEqual(yield* refused(admin, "orders.for_all"), "FeatureOnForAll")
        assert.strictEqual(yield* refused(admin, "orders.unknown"), "FeatureNotFound")
        assert.strictEqual(yield* refused(clerk, "orders.split"), "AuthorizationDenied")
        assert.strictEqual(yield* refusal(features.list(as(people.nobody))), "AuthorizationDenied")
      }),
    ),
)
