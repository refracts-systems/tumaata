import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// ADR-0199 decision 8.
it.effect.skipIf(databaseUrl === undefined)(
  "copies a template and widens the copy only with what an administrator accepts",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { roles, templates, duties, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "payer",
        ])

        const admin = as(people.admin)
        yield* allow(people.admin, Object.values(AuthorizationCapabilities))

        const { templates: shipped, dutyRules } = yield* templates.catalog(admin)
        const payables = shipped.find(({ key }) => key === "payables")!
        assert.isTrue(dutyRules.every(({ inUse }) => !inUse))

        const role = yield* templates.copy({ ...admin, template: "payables", name: "Utang" })
        assert.sameMembers([...role.capabilities], [...payables.capabilities])
        assert.deepStrictEqual(role.template, { key: "payables", version: payables.version })

        assert.deepStrictEqual(
          [
            yield* refusal(templates.copy({ ...admin, template: "none", name: "Lain" })),
            yield* refusal(templates.copy({ ...admin, template: "payables", name: "utang" })),
            yield* refusal(
              templates.copy({ ...as(people.payer), template: "payables", name: "Lain" }),
            ),
          ],
          ["RoleTemplateNotFound", "RoleNameTaken", "AuthorizationDenied"],
        )

        // ---- The tenant owns the copy, and the difference says what it changed.
        const pay = "settlement.payment.make" as const
        const bill = "billing.supplier_bill.create" as const
        const key = { ...admin, roleId: role.id }
        yield* roles.grant({ ...key, userAccountId: people.payer, reason: "Jabatan" })
        yield* roles.update({
          ...key,
          capabilities: role.capabilities.filter((id) => id !== pay && id !== bill),
        })

        const unchanged = yield* templates.difference(key)
        assert.deepStrictEqual(unchanged.added, [])
        assert.sameMembers([...unchanged.without], [pay, bill])

        // ---- A copy last compared with an older version sees what came since.
        yield* Effect.promise(
          () => client`update "authorization".roles set template_version = 0 where id = ${role.id}`,
        )
        const newer = yield* templates.difference(key)
        assert.sameMembers([...newer.added], [pay, bill])
        assert.deepStrictEqual([newer.fromVersion, newer.toVersion], [0, payables.version])

        const accept = (capabilities: ReadonlyArray<typeof pay | typeof bill | "party.create">) =>
          templates.accept({ ...key, accept: capabilities })

        assert.strictEqual(yield* refusal(accept(["party.create"])), "RoleTemplateAdditionInvalid")

        // ---- Accepting is an ordinary change of the role, so a duty rule stops it too.
        const receive = "procurement.purchase_receipt.receive" as const

        const receivers = yield* roles.create({
          ...admin,
          name: "Penerima",
          capabilities: [receive],
        })

        yield* roles.grant({
          ...admin,
          roleId: receivers.id,
          userAccountId: people.payer,
          reason: "Jabatan",
        })
        yield* duties.create({ ...admin, first: receive, second: bill, risk: "Risiko" })
        assert.isTrue(
          (yield* templates.catalog(admin)).dutyRules.find(
            (rule) => rule.key === "receive_and_bill",
          )!.inUse,
        )
        assert.strictEqual(yield* refusal(accept([bill])), "DutyConflictOpen")
        assert.strictEqual((yield* templates.difference(key)).fromVersion, 0)

        // ---- What was not accepted is declined, not asked again.
        const accepted = yield* accept([pay])
        assert.include(accepted.capabilities, pay)
        assert.notInclude(accepted.capabilities, bill)
        const after = yield* templates.difference(key)
        assert.deepStrictEqual([after.added, after.without], [[], [bill]])

        const plain = yield* roles.create({ ...admin, name: "Kosong", capabilities: [] })
        assert.isNull(plain.template)
        assert.strictEqual(
          yield* refusal(templates.difference({ ...admin, roleId: plain.id })),
          "RoleTemplateNotFound",
        )
      }),
    ),
  { timeout: 300_000 },
)
