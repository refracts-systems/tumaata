import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { BillingCapabilities, BillingService } from "../../erp/modules/billing/mod.ts"
import { RuleReadersLive } from "../../erp/runtime/adapters/rule-readers.ts"
import { Database, uuidv7 } from "../../framework/foundation/mod.ts"
import {
  ApprovalCapabilities,
  ApprovalResolvers,
  ApprovalService,
} from "../../framework/modules/approvals/mod.ts"
import {
  AuthorizationCapabilities,
  AuthorizationService,
  RuleHistoryLive,
  RuleHistoryService,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { postgresConstraint } from "../support/postgres-error.ts"

const databaseUrl = process.env["DATABASE_URL"]
const subjectType = "test.order"
const approver = ApprovalCapabilities.requestRead

const refusal = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// ADR-0277
it.effect.skipIf(databaseUrl === undefined)(
  "keeps what each rule was, what it became, and why, for whoever may read the rule",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const {
          database,
          authorization,
          duties,
          emergencies,
          roles,
          teams,
          people,
          allow,
          as,
          addLegalEntity,
        } = yield* accessFixture(client, ["admin", "buyer", "clerk", "nobody"])

        yield* allow(people.admin, [
          ...Object.values(AuthorizationCapabilities),
          ...Object.values(ApprovalCapabilities),
          BillingCapabilities.documentRead,
          BillingCapabilities.billControlConfigure,
        ])
        yield* allow(people.buyer, [ApprovalCapabilities.policyRead])

        const admin = as(people.admin)
        const here = yield* addLegalEntity
        const there = yield* addLegalEntity

        const readers = yield* roles.create({
          ...admin,
          name: "Pembaca tagihan",
          capabilities: [BillingCapabilities.documentRead],
        })

        yield* roles.grant({
          ...admin,
          roleId: readers.id,
          userAccountId: people.clerk,
          legalEntityId: here,
          reason: "Jabatan",
        })

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService
          const billing = yield* BillingService
          const history = yield* RuleHistoryService

          const latest = (rule: string) =>
            Effect.map(history.list({ ...admin, rule }), ([change]) => change!)

          // ---- An approval policy: the first one has nothing before it.
          const policy = (above: string, reason: string) =>
            approvals.configurePolicy({
              ...admin,
              reason,
              subjectType,
              steps: [{ above, approverCapability: approver }],
            })

          yield* policy("50000000.00", "Batas kewenangan manajer dari direksi")
          const first = yield* latest("approvals.policy")
          assert.deepInclude(first, {
            subject: subjectType,
            legalEntityId: null,
            before: null,
            reason: "Batas kewenangan manajer dari direksi",
            reference: null,
            changedBy: people.admin,
          })

          yield* approvals.configurePolicy({
            ...admin,
            reason: "Harga bahan baku naik",
            reference: "https://chat.example/rapat/12",
            subjectType,
            steps: [{ above: "75000000.00", approverCapability: approver }],
          })
          const second = yield* latest("approvals.policy")
          assert.deepStrictEqual(second.before, first.after)
          assert.strictEqual(second.reference, "https://chat.example/rapat/12")

          // ---- The same steps again change nothing, so nothing is kept.
          yield* policy("75000000.00", "Disimpan ulang")
          assert.strictEqual((yield* latest("approvals.policy")).id, second.id)

          // ---- A version that waits is no change yet; activating it keeps the reason it was made with.
          const { draft } = yield* approvals.configurePolicy({
            ...admin,
            reason: "Kepala bagian yang tahu kebutuhannya",
            subjectType,
            steps: [{ approverCapability: approver, resolver: "nobody" }],
          })

          assert.strictEqual(draft!.reason, "Kepala bagian yang tahu kebutuhannya")
          assert.strictEqual((yield* latest("approvals.policy")).id, second.id)
          const version = { ...admin, draftId: draft!.id }
          yield* approvals.simulatePolicy(version)

          // A draft from before the reason was asked for has none, so it cannot be activated.
          const setReason = (reason: string | null) =>
            Effect.promise(
              () => client`update approvals.approval_policy_drafts set reason = ${reason}`,
            )

          yield* setReason(null)
          assert.strictEqual(
            yield* refusal(approvals.activatePolicy(version)),
            "ApprovalPolicyInvalid",
          )
          yield* setReason(draft!.reason)
          yield* approvals.activatePolicy(version)
          assert.strictEqual(
            (yield* latest("approvals.policy")).reason,
            "Kepala bagian yang tahu kebutuhannya",
          )

          // ---- Who hears of a request that nobody can decide.
          const team = yield* teams.create({ ...admin, name: "Kas", owner: people.admin })
          const named = { ...admin, subjectType, teamId: team.id }
          yield* approvals.setExceptionTeam({ ...named, reason: "Kas yang menindaklanjuti" })
          assert.deepInclude(yield* latest("approvals.exception_team"), {
            before: null,
            after: team.id,
          })

          // ---- Rules of one legal entity; before the first change the defaults counted.
          const tolerance = { percent: "20.00", amount: "1000.00" }
          const chosen = { ...admin, ...tolerance, reason: "Ongkos kirim sering beda" }
          yield* billing.configureBillTolerance({ ...chosen, legalEntityId: here })
          yield* billing.configureBillTolerance({ ...chosen, legalEntityId: there })
          assert.deepInclude(yield* latest("billing.bill_tolerance"), {
            legalEntityId: there,
            before: { amount: "500000.00", percent: "2.00" },
            after: tolerance,
          })

          yield* billing.configureBillLookalikeRules({
            ...admin,
            reason: "Pernah bayar dua kali",
            legalEntityId: here,
            sameNumber: "refuse",
            otherWriting: "refuse",
            oneCharacter: "refuse",
            sameDayTotal: "refuse",
          })
          assert.strictEqual((yield* latest("billing.bill_lookalikes")).legalEntityId, here)

          // ---- Rules about access. The risk of a pair is why its rule exists.
          yield* emergencies.setPolicy({
            ...admin,
            emergencyHours: 2,
            reviewMonths: 6,
            reason: "Temuan audit",
          })
          assert.deepInclude(yield* latest("authorization.access_policy"), {
            before: { emergencyHours: 4, reviewMonths: 3 },
            after: { emergencyHours: 2, reviewMonths: 6 },
          })

          const pair = {
            first: BillingCapabilities.documentRead,
            second: BillingCapabilities.billControlConfigure,
          }

          const rule = yield* duties.create({ ...admin, ...pair, risk: "Contoh risiko" })
          assert.deepInclude(yield* latest("authorization.duty_rule"), {
            subject: rule.id,
            before: null,
            reason: "Contoh risiko",
          })
          yield* duties.remove({ ...admin, ruleId: rule.id, reason: "Dipisah lewat peran" })
          assert.deepInclude(yield* latest("authorization.duty_rule"), {
            subject: rule.id,
            after: null,
            reason: "Dipisah lewat peran",
          })

          // ---- A blank reason and a link that is not https are refused, and the rule stays.
          for (const note of [
            { reason: " " },
            { reason: "Rapat", reference: "javascript:alert(1)" },
            { reason: "Rapat", reference: "http://chat.example" },
          ]) {
            assert.strictEqual(
              yield* refusal(
                billing.configureBillTolerance({
                  ...admin,
                  legalEntityId: here,
                  percent: "1.00",
                  amount: "1.00",
                  ...note,
                }),
              ),
              "SchemaError",
            )
          }

          assert.deepStrictEqual(
            yield* billing.getBillTolerance({ ...admin, legalEntityId: here }),
            tolerance,
          )

          // ---- Whoever may read a rule reads its history, and only there.
          const rulesOf = (person: string) =>
            Effect.map(history.list(as(person)), (changes) =>
              [...new Set(changes.map((change) => change.rule))].toSorted(),
            )

          assert.deepStrictEqual(yield* rulesOf(people.buyer), [
            "approvals.exception_team",
            "approvals.policy",
          ])
          assert.deepStrictEqual(yield* rulesOf(people.clerk), [
            "billing.bill_lookalikes",
            "billing.bill_tolerance",
          ])
          const clerk = as(people.clerk)
          assert.deepStrictEqual(
            (yield* history.list({ ...clerk, rule: "billing.bill_tolerance" })).map(
              ({ legalEntityId }) => legalEntityId,
            ),
            [here],
          )
          assert.deepStrictEqual(
            [
              yield* refusal(history.list(as(people.nobody))),
              yield* refusal(history.list({ ...clerk, rule: "approvals.policy" })),
              yield* refusal(history.list({ ...admin, rule: "no.such_rule" })),
            ],
            ["AuthorizationDenied", "AuthorizationDenied", "AuthorizationDenied"],
          )

          // ---- Found by the words of the reason; a sign of a pattern is only a letter.
          const found = (text: string) =>
            Effect.map(history.list({ ...admin, text }), (changes) =>
              changes.map(({ reason }) => reason),
            )

          assert.deepStrictEqual(yield* found("BAHAN baku"), ["Harga bahan baku naik"])
          assert.deepStrictEqual(yield* found("%"), [])

          // ---- The next page starts after the last change that was read.
          const all = yield* history.list(admin)
          assert.deepStrictEqual(
            yield* history.list({ ...admin, before: all[1]!.id }),
            all.slice(2),
          )

          // ---- Two changes at once wait for each other: each names what the other left.
          yield* Effect.all(
            ["3.00", "4.00", "5.00"].map((percent) =>
              billing.configureBillTolerance({
                ...admin,
                legalEntityId: here,
                percent,
                amount: "1000.00",
                reason: `Menjadi ${percent}`,
              }),
            ),
            { concurrency: "unbounded" },
          )

          const [last, middle, start] = yield* history.list({
            ...admin,
            rule: "billing.bill_tolerance",
            legalEntityId: here,
          })

          assert.deepStrictEqual(last!.before, middle!.after)
          assert.deepStrictEqual(middle!.before, start!.after)
          assert.deepStrictEqual(start!.before, tolerance)

          // ---- Nobody rewrites the history.
          for (const attempt of [
            () => client`update "authorization".rule_changes set reason = 'lain'`,
            () => client`delete from "authorization".rule_changes`,
            () => client`truncate "authorization".rule_changes`,
          ]) {
            const failure = yield* Effect.flip(
              Effect.tryPromise({ try: attempt, catch: (error) => error }),
            )

            assert.strictEqual(postgresConstraint(failure), "rule_changes_immutable")
          }

          assert.strictEqual(
            yield* refusal(history.list({ ...admin, before: uuidv7().slice(1) })),
            "SchemaError",
          )
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              RuleHistoryLive.pipe(
                Layer.provide(RuleReadersLive),
                Layer.provide(Layer.succeed(Database, database)),
                Layer.provide(Layer.succeed(AuthorizationService, authorization)),
              ),
              erpChainLayers(client, [], authorization).pipe(
                Layer.provide(
                  Layer.succeed(ApprovalResolvers, [
                    { name: "nobody", resolve: () => Effect.succeed([]) },
                  ]),
                ),
              ),
            ),
          ),
        )
      }),
    ),
  { timeout: 300_000 },
)
