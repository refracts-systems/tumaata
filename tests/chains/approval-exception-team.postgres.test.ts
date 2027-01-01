import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { uuidv7 } from "../../framework/foundation/mod.ts"
import {
  ApprovalCapabilities,
  ApprovalResolvers,
  ApprovalService,
} from "../../framework/modules/approvals/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { erpChainLayers } from "../support/erp-layers.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const subjectType = "test.order"

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// ADR-0174 decision 5.
it.effect.skipIf(databaseUrl === undefined)(
  "tells the policy's team, beside its owners, that nobody can decide a request",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, teams, tenantId, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "helper",
          "left",
          "buyer",
        ])

        yield* allow(people.admin, [
          AuthorizationCapabilities.teamCreate,
          AuthorizationCapabilities.teamUpdate,
          AuthorizationCapabilities.teamMembershipAdd,
          ApprovalCapabilities.policyRead,
          ApprovalCapabilities.policyConfigure,
          ApprovalCapabilities.requestRead,
          SituationsCapabilities.situationDetect,
          SituationsCapabilities.situationRead,
        ])
        yield* allow(people.helper, [ApprovalCapabilities.policyRead])

        const admin = as(people.admin)
        const team = yield* teams.create({ ...admin, name: "Pengadaan", owner: people.admin })

        for (const userAccountId of [people.helper, people.left]) {
          yield* teams.addMember({ ...admin, teamId: team.id, userAccountId })
        }

        yield* authorization.suspendMember({ tenantId, userAccountId: people.left })

        const { legalEntityId } = yield* Effect.promise(() =>
          seedLegalEntity(client, tenantId, "PT Uji"),
        )

        yield* Effect.gen(function* () {
          const approvals = yield* ApprovalService
          const situations = yield* SituationsService

          const { draft } = yield* approvals.configurePolicy({
            reason: "Agreed with finance",
            ...admin,
            subjectType,
            steps: [
              {
                above: "0.00",
                approverCapability: ApprovalCapabilities.requestRead,
                resolver: "nobody",
              },
            ],
          })

          yield* approvals.simulatePolicy({ ...admin, draftId: draft!.id })
          yield* approvals.activatePolicy({ ...admin, draftId: draft!.id })

          const name = (who: typeof admin, teamId: string | null) =>
            approvals.setExceptionTeam({
              reason: "Agreed with finance",
              ...who,
              subjectType,
              teamId,
            })

          assert.deepStrictEqual(
            [
              yield* refusal(name(admin, uuidv7())),
              yield* refusal(name(as(people.helper), team.id)),
            ],
            ["ApprovalPolicyInvalid", "AuthorizationDenied"],
          )
          assert.strictEqual((yield* name(admin, team.id)).exceptionTeamId, team.id)

          // Naming the team leaves the active steps alone.
          const [listed] = yield* approvals.listPolicies(admin)

          assert.deepStrictEqual([listed?.steps.length, listed?.exceptionTeamId], [1, team.id])

          const ask = () =>
            approvals.submit({
              ...as(people.buyer),
              subjectType,
              subjectId: uuidv7(),
              legalEntityId,
              amount: "100.00",
              currency: null,
              reason: "order",
            })

          const detect = (at: string) =>
            situations.detect({ ...admin, legalEntityId, type: "approval_waiting", at })

          const toldTimes = (person: string) =>
            Effect.map(situations.listInbox(as(person)), (items) => items.length)

          yield* ask()
          yield* detect("2020-01-01T03:00:00.000Z")

          // The active member and the policy's owner are told; the suspended member is not.
          assert.deepStrictEqual(
            [
              yield* toldTimes(people.admin),
              yield* toldTimes(people.helper),
              yield* toldTimes(people.left),
              yield* toldTimes(people.buyer),
            ],
            [1, 1, 0, 0],
          )

          // Without a team only the owners hear of the next one.
          assert.isNull((yield* name(admin, null)).exceptionTeamId)
          yield* ask()
          yield* detect("2020-01-01T03:00:00.000Z")
          assert.deepStrictEqual(
            [yield* toldTimes(people.admin), yield* toldTimes(people.helper)],
            [2, 1],
          )
        }).pipe(
          Effect.provide(
            erpChainLayers(client, [], authorization).pipe(
              Layer.provide(
                Layer.succeed(ApprovalResolvers, [
                  { name: "nobody", resolve: () => Effect.succeed([]) },
                ]),
              ),
            ),
          ),
        )
      }),
    ),
  { timeout: 300_000 },
)
