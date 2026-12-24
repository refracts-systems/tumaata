import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { SettlementCapabilities } from "../../erp/modules/settlement/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { IdentityCapabilities } from "../../framework/modules/identity/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const { paymentMake: pay, paymentReceive: receive } = SettlementCapabilities
const reason = "Jabatan"

/** The reason an effect is refused with, or its tag; null when it is done. */
const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, {
    onSuccess: () => null,
    onFailure: (error) => ("reason" in error ? error.reason : error._tag),
  })

// ADR-0199 decisions 4 and 5.
it.effect.skipIf(databaseUrl === undefined)(
  "asks the manager about access that exists, and changes only what somebody removes",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const fixture = yield* accessFixture(client, ["admin", "manager", "clerk", "loner", "away"])

        const { authorization, reviews, roles, teams, duties, managers, tenantId } = fixture
        const { people, allow, as, access } = fixture

        const admin = as(people.admin)
        const manager = as(people.manager)

        yield* allow(people.admin, [
          ...Object.values(AuthorizationCapabilities),
          IdentityCapabilities.membershipManagerSet,
        ])

        // The clerk has access in three ways, and each has its own item.
        const payers = yield* roles.create({ ...admin, name: "Pembayar", capabilities: [pay] })
        const cashiers = yield* roles.create({ ...admin, name: "Kasir", capabilities: [receive] })
        const team = yield* teams.create({ ...admin, name: "Kas", owner: people.admin })
        yield* roles.grant({ ...admin, roleId: cashiers.id, teamId: team.id, reason })
        yield* teams.addMember({ ...admin, teamId: team.id, userAccountId: people.clerk })
        yield* roles.grant({
          ...admin,
          roleId: payers.id,
          userAccountId: people.clerk,
          validTo: "2999-01-01",
          reason,
        })
        yield* allow(people.clerk, [receive])
        yield* allow(people.loner, [pay])
        yield* allow(people.manager, [pay])
        yield* allow(people.away, [pay])

        // The clerk reports to the manager, and the manager to somebody who is away.
        yield* managers.set({ ...admin, userAccountId: people.clerk, managerId: people.manager })
        yield* managers.set({ ...admin, userAccountId: people.manager, managerId: people.away })
        yield* authorization.suspendMember({ tenantId, userAccountId: people.away })
        yield* duties.create({ ...admin, first: pay, second: receive, risk: "Risiko" })

        const dueOn = "2999-01-01"
        assert.isNull((yield* reviews.list(admin)).nextOn)
        assert.strictEqual(
          yield* refusal(reviews.open({ ...admin, dueOn: "2020-01-01" })),
          "due_in_past",
        )
        assert.strictEqual(
          yield* refusal(reviews.open({ ...manager, dueOn })),
          "AuthorizationDenied",
        )

        const review = yield* reviews.open({ ...admin, dueOn })
        assert.strictEqual(yield* refusal(reviews.open({ ...admin, dueOn })), "already_open")
        assert.deepStrictEqual(review.items, { total: 6, kept: 0, removed: 0, unanswered: 6 })

        const all = reviews.items({ ...admin, reviewId: review.id })

        const reviewerOf = new Map(
          (yield* all).map((item) => [`${item.userAccountId}/${item.source}`, item.reviewerId]),
        )

        assert.deepStrictEqual(
          reviewerOf,
          new Map([
            [`${people.clerk}/role`, people.manager],
            [`${people.clerk}/team`, people.manager],
            [`${people.clerk}/direct`, people.manager],
            // Somebody away cannot answer, so an administrator does.
            [`${people.manager}/direct`, null],
            [`${people.loner}/direct`, null],
            [`${people.admin}/direct`, null],
          ]),
        )

        // ---- The manager sees only their people, with what each access gives and where it clashes.
        const mine = yield* reviews.mine(manager)
        const bySource = new Map(mine.map((item) => [item.source, item]))

        const [role, inTeam, direct] = [
          bySource.get("role")!,
          bySource.get("team")!,
          bySource.get("direct")!,
        ]

        assert.lengthOf(mine, 3)
        assert.deepStrictEqual(
          [
            role.sourceName,
            role.capabilities,
            role.validTo,
            role.conflicts.map(({ open }) => open),
          ],
          ["Pembayar", [pay], "2999-01-01", [true]],
        )
        assert.deepStrictEqual([inTeam.sourceName, inTeam.capabilities], ["Kas", [receive]])
        assert.lengthOf(yield* reviews.mine(as(people.clerk)), 0)

        const answer = (
          by: ReturnType<typeof as>,
          itemId: string,
          given: "keep" | "remove" | "ask",
          note?: string,
        ) =>
          reviews.answer({
            ...by,
            itemId,
            answer: given,
            ...(note === undefined ? { note: "Catatan" } : { note }),
          })

        const itemOf = (person: string) =>
          all.pipe(Effect.map((items) => items.find((item) => item.userAccountId === person)!.id))

        const [own, loners, managers_] = [
          yield* itemOf(people.admin),
          yield* itemOf(people.loner),
          yield* itemOf(people.manager),
        ]

        // ---- Who may answer what.
        assert.deepStrictEqual(
          [
            yield* refusal(answer(admin, role.id, "keep")),
            yield* refusal(answer(admin, own, "keep")),
            yield* refusal(answer(manager, managers_, "keep")),
            yield* refusal(answer(manager, loners, "keep")),
            yield* refusal(answer(admin, loners, "ask")),
            yield* refusal(answer(as(people.clerk), role.id, "keep")),
            yield* refusal(reviews.answer({ ...manager, itemId: role.id, answer: "ask" })),
          ],
          [
            "waits_for_manager",
            "own_access",
            "own_access",
            "AuthorizationDenied",
            "nobody_to_ask",
            "own_access",
            "SchemaError",
          ],
        )

        // ---- Keep changes nothing, remove ends that one access now, ask goes to an administrator.
        yield* answer(manager, inTeam.id, "keep")
        assert.strictEqual(yield* access(people.clerk, receive), "membership")
        yield* answer(manager, direct.id, "remove")
        assert.strictEqual(yield* access(people.clerk, receive), "team")
        assert.strictEqual(yield* refusal(answer(manager, direct.id, "keep")), "already_answered")

        const asked = yield* answer(manager, role.id, "ask", "Masih perlu?")
        assert.strictEqual(asked.state, "asked")
        assert.strictEqual(yield* refusal(answer(manager, role.id, "keep")), "AuthorizationDenied")
        assert.lengthOf(yield* reviews.mine(manager), 0)
        assert.strictEqual(yield* access(people.clerk, pay), "role")

        const removed = yield* answer(admin, role.id, "remove")
        assert.deepStrictEqual(
          removed.answers.map((given) => [given.answer, given.answeredBy]),
          [
            ["ask", people.manager],
            ["remove", people.admin],
          ],
        )
        assert.strictEqual(yield* access(people.clerk, pay), "denied")

        // ---- Silence is no answer: past the last day the access stays and is not shown as kept.
        yield* Effect.promise(
          () =>
            client`update "authorization".access_reviews set due_on = '2020-01-01'
              where id = ${review.id}`,
        )
        assert.strictEqual((yield* all).find(({ id }) => id === loners)!.state, "not_reviewed")
        assert.strictEqual(yield* access(people.loner, pay), "membership")
        yield* answer(admin, loners, "keep")

        // ---- Closing keeps what nobody answered as it is, and ends the answers.
        const close = reviews.close({ ...admin, reviewId: review.id })
        const closed = yield* close
        assert.deepStrictEqual(closed.items, { total: 6, kept: 2, removed: 2, unanswered: 2 })
        assert.strictEqual(yield* refusal(close), "closed")
        assert.strictEqual(yield* refusal(answer(admin, managers_, "keep")), "closed")

        // ---- The next one is due after the months of the policy, and may be opened before.
        const { reviews: listed, nextOn } = yield* reviews.list(admin)
        const opened = new Date(listed[0]!.openedAt)
        const months = (Number(nextOn!.slice(5, 7)) - (opened.getUTCMonth() + 1) + 12) % 12
        assert.strictEqual(months, 3)
        yield* reviews.open({ ...admin, dueOn })
      }),
    ),
  { timeout: 300_000 },
)

it.effect.skipIf(databaseUrl === undefined)(
  "does not let a review remove the last person who can give access",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, reviews, roles, tenantId, people, allow, as, access } =
          yield* accessFixture(client, ["admin", "reviewer"])

        const assign = AuthorizationCapabilities.roleAssign
        const reviewer = as(people.reviewer)

        yield* allow(people.admin, Object.values(AuthorizationCapabilities))
        yield* allow(people.reviewer, [
          AuthorizationCapabilities.accessReviewOpen,
          AuthorizationCapabilities.accessReviewDecide,
        ])

        const { id: reviewId } = yield* reviews.open({ ...reviewer, dueOn: "2999-01-01" })
        const items = yield* reviews.items({ ...reviewer, reviewId })
        const itemId = items.find(({ userAccountId }) => userAccountId === people.admin)!.id
        const remove = reviews.answer({ ...reviewer, itemId, answer: "remove" })

        assert.strictEqual(yield* refusal(remove), "last_administrator")
        assert.strictEqual(yield* access(people.admin, assign), "membership")

        // Somebody else can give access now, and what came after the review is not removed.
        const administrators = yield* roles.create({
          ...as(people.admin),
          name: "Administrator",
          capabilities: [assign],
        })

        yield* roles.grant({
          ...as(people.admin),
          roleId: administrators.id,
          userAccountId: people.reviewer,
          reason,
        })
        yield* authorization.grant({ tenantId, userAccountId: people.admin, capability: pay })
        yield* remove
        assert.strictEqual(yield* access(people.admin, assign), "denied")
        assert.strictEqual(yield* access(people.admin, pay), "membership")
      }),
    ),
  { timeout: 300_000 },
)
