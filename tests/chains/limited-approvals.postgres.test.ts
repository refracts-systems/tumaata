import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { Database, uuidv7 } from "../../framework/foundation/mod.ts"
import {
  ApprovalCapabilities,
  ApprovalResolvers,
  ApprovalService,
  ApprovalsLive,
} from "../../framework/modules/approvals/mod.ts"
import {
  AuthorizationCapabilities,
  AuthorizationService,
  type CapabilityType,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { seedLegalEntity } from "../support/erp-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]
const approve = "procurement.purchase_order.approve" satisfies CapabilityType
const subjectType = "test.order"

const names = ["admin", "buyer", "boss", "here", "elsewhere", "deputy"] as const

/** Runs an effect and gives the tag it is refused with, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, { onSuccess: () => null, onFailure: ({ _tag }) => _tag })

// ADR-0187 decision 11.
it.effect.skipIf(databaseUrl === undefined)(
  "finds the approver of a request in the document's legal entity",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { database, authorization, roles, tenantId, people, allow, as } =
          yield* accessFixture(client, names)

        const entity = (name: string) =>
          Effect.promise(() => seedLegalEntity(client, tenantId, name)).pipe(
            Effect.map(({ legalEntityId }) => legalEntityId),
          )

        const here = yield* entity("PT Sini")
        const elsewhere = yield* entity("PT Sana")
        const admin = as(people.admin)

        yield* allow(people.admin, [
          AuthorizationCapabilities.roleConfigure,
          AuthorizationCapabilities.roleAssign,
          ApprovalCapabilities.policyConfigure,
          ApprovalCapabilities.requestRead,
        ])
        yield* allow(people.boss, [approve, ApprovalCapabilities.requestRead])
        yield* allow(people.deputy, [ApprovalCapabilities.requestRead])

        const role = yield* roles.create({
          ...admin,
          name: "Penyetuju",
          capabilities: [approve, ApprovalCapabilities.requestRead],
        })

        for (const [userAccountId, legalEntityId] of [
          [people.here, here],
          [people.elsewhere, elsewhere],
        ] as const) {
          yield* roles.grant({
            ...admin,
            roleId: role.id,
            userAccountId,
            legalEntityId,
            reason: "Jabatan",
          })
        }

        // The resolver names the approver of the other entity, whichever document is asked for.
        const resolvers = [
          { name: "fixed", resolve: () => Effect.succeed([people.elsewhere]) },
        ] as const

        const approvals = yield* ApprovalService.pipe(
          Effect.provide(
            ApprovalsLive.pipe(
              Layer.provide(
                Layer.mergeAll(
                  Layer.succeed(Database, database),
                  Layer.succeed(AuthorizationService, authorization),
                  Layer.succeed(ApprovalResolvers, resolvers),
                ),
              ),
            ),
          ),
        )

        const step = { above: "0.00", approverCapability: approve } as const
        yield* approvals.configurePolicy({
          reason: "Agreed with finance",
          ...admin,
          subjectType,
          steps: [step],
        })

        const ask = (legalEntityId: string | null, subjectId = uuidv7()) =>
          approvals.submit({
            ...as(people.buyer),
            subjectType,
            subjectId,
            legalEntityId,
            amount: "100.00",
            currency: null,
            reason: "order",
          })

        const decide = (person: string, requestId: string) =>
          approvals.decide({ ...as(person), requestId, decision: "approve" })

        // The day of the test clock.
        const today = "1970-01-01"

        const waitingFor = (person: string) =>
          approvals
            .personDay({ ...as(person), date: today, timeZone: "UTC" })
            .pipe(Effect.map(({ waiting }) => waiting.map(({ id }) => id).toSorted()))

        const listed = (person: string) =>
          approvals
            .list(as(person))
            .pipe(Effect.map((requests) => requests.map(({ id }) => id).toSorted()))

        const inHere = yield* ask(here)
        const inElsewhere = yield* ask(elsewhere)
        const withoutEntity = yield* ask(null)
        const requestIds = [inHere.id, inElsewhere.id, withoutEntity.id]

        assert.deepStrictEqual(
          [inHere, inElsewhere, withoutEntity].map((request) => request.legalEntityId),
          [here, elsewhere, null],
        )

        // ---- What a person reads and is asked to decide is what they may decide.
        assert.deepStrictEqual(yield* waitingFor(people.here), [inHere.id])
        assert.deepStrictEqual(yield* waitingFor(people.elsewhere), [inElsewhere.id])
        assert.deepStrictEqual(yield* waitingFor(people.boss), requestIds.toSorted())
        assert.deepStrictEqual(yield* listed(people.here), [inHere.id])
        assert.deepStrictEqual(yield* listed(people.boss), requestIds.toSorted())

        assert.deepStrictEqual(
          (yield* approvals.findSubjects({ ...as(people.here), requestIds })).map(
            ({ requestId }) => requestId,
          ),
          [inHere.id],
        )

        assert.deepStrictEqual(
          (yield* approvals.listWaiting({
            ...as(people.here),
            dueBefore: "2100-01-01T00:00:00.000Z",
          })).map(({ requestId }) => requestId),
          [inHere.id],
        )

        // ---- The same subject cannot be asked for again under another entity.
        assert.strictEqual((yield* ask(here, inHere.subjectId)).id, inHere.id)
        assert.strictEqual(
          yield* refusal(ask(elsewhere, inHere.subjectId)),
          "ApprovalLegalEntityMismatch",
        )

        // ---- A delegate decides where the delegator could, and is shown only there.
        yield* approvals.createDelegation({
          ...as(people.here),
          delegate: people.deputy,
          capability: approve,
          validFrom: today,
          validTo: today,
          reason: "Cuti",
        })

        assert.strictEqual(
          yield* refusal(
            approvals.createDelegation({
              ...as(people.deputy),
              delegate: people.boss,
              capability: approve,
              validFrom: today,
              validTo: today,
              reason: "Tidak punya",
            }),
          ),
          "AuthorizationDenied",
        )

        assert.deepStrictEqual(yield* waitingFor(people.deputy), [inHere.id])

        const delegatesOf = new Map(
          (yield* approvals.list(as(people.boss))).map((request) => [
            request.id,
            request.steps[0]!.delegates.map(({ delegate }) => delegate),
          ]),
        )

        assert.deepStrictEqual(
          requestIds.map((id) => delegatesOf.get(id)),
          [[people.deputy], [], []],
        )

        assert.deepStrictEqual(
          yield* Effect.forEach(
            [
              decide(people.here, inElsewhere.id),
              decide(people.here, withoutEntity.id),
              decide(people.elsewhere, inHere.id),
              decide(people.deputy, inElsewhere.id),
              decide(people.deputy, withoutEntity.id),
              decide(people.deputy, inHere.id),
              decide(people.elsewhere, inElsewhere.id),
              decide(people.boss, withoutEntity.id),
            ],
            refusal,
          ),
          [...Array.from({ length: 5 }, () => "AuthorizationDenied"), null, null, null],
        )

        const [decided] = (yield* approvals.list(as(people.here))).flatMap(({ steps }) => steps)
        assert.deepStrictEqual(
          [decided!.decidedBy, decided!.onBehalfOf],
          [people.deputy, people.here],
        )

        // ---- A resolver narrows; whom it names still needs the capability in that entity.
        const draft = (yield* approvals.configurePolicy({
          reason: "Agreed with finance",
          ...admin,
          subjectType,
          steps: [{ ...step, resolver: "fixed" }],
        })).draft!

        // Of the three requests so far, only the one of the other entity would have an approver.
        const simulation = yield* approvals.simulatePolicy({ ...admin, draftId: draft.id })
        assert.deepStrictEqual([simulation.requests, simulation.steps[0]!.withoutApprover], [3, 2])
        yield* approvals.activatePolicy({ ...admin, draftId: draft.id })

        const stuck = yield* ask(here)
        const ready = yield* ask(elsewhere)

        assert.deepStrictEqual(
          [stuck, ready].map(({ steps }) => steps[0]!.noApprover),
          [true, false],
        )
        assert.strictEqual(
          yield* refusal(decide(people.elsewhere, stuck.id)),
          "AuthorizationDenied",
        )
        assert.isNull(yield* refusal(decide(people.elsewhere, ready.id)))
      }),
    ),
  { timeout: 60_000 },
)
