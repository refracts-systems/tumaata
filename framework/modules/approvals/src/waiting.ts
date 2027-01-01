import { and, asc, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  type approvalDelegations,
  type approvalPolicySteps,
  approvalRequests,
  approvalRequestSteps,
} from "../../../../db/schema/approvals.ts"
import type { DatabaseFailure, DatabaseService } from "../../../foundation/mod.ts"
import { type AuthorizationServiceContract, reachingCommand } from "../../authorization/mod.ts"
import { normalize } from "./amounts.ts"
import {
  type Approvers,
  decidersOf,
  qualified,
  type StepApprovers,
  stepKey,
  type StepRow,
} from "./approvers.ts"
import { ApprovalCapabilities } from "./capabilities.ts"
import { type WaitingApproval, WaitingInput } from "./contract.ts"
import { covers } from "./measures.ts"
import { tableOf } from "./policies.ts"
import { isOpen, type Questions } from "./questions.ts"

type RequestRow = typeof approvalRequests.$inferSelect

type DelegationRow = typeof approvalDelegations.$inferSelect

type PolicyStep = typeof approvalPolicySteps.$inferSelect

/** What the service that owns the request lends to this view. */
type Shared = {
  readonly stepsOf: (
    tenantId: string,
    requestIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<StepRow>, DatabaseFailure>
  readonly activeSteps: (
    tenantId: string,
    subjectType?: string,
  ) => Effect.Effect<ReadonlyArray<PolicyStep>, DatabaseFailure>
  readonly exceptionTeams: (
    tenantId: string,
  ) => Effect.Effect<ReadonlyMap<string, string>, DatabaseFailure>
  readonly inForce: (
    tenantId: string,
    capabilities: ReadonlyArray<string>,
    day: string,
  ) => Effect.Effect<ReadonlyArray<DelegationRow>, DatabaseFailure>
  readonly today: Effect.Effect<string>
  readonly questionsOf: Questions["of"]
}

/** A request with the step that is next to be decided. */
type Waiting = {
  readonly row: RequestRow
  readonly current: StepRow
  readonly steps: ReadonlyArray<StepRow>
}

/** The requests that wait too long, or that nobody can decide, and whom to tell (ADR-0218). */
export const makeWaiting = (
  database: DatabaseService,
  authorization: AuthorizationServiceContract,
  approvers: Approvers,
  shared: Shared,
) => {
  const reaching = reachingCommand(authorization)

  /** Everyone who may decide the current step of each request now, with their delegates. */
  const candidatesOf = Effect.fnUntraced(function* (
    tenantId: string,
    waiting: ReadonlyArray<Waiting>,
    named: ReadonlyMap<string, StepApprovers>,
  ) {
    const current = waiting.map((item) => item.current)
    const holders = yield* approvers.holdersOf(tenantId, current)

    const tookPart = yield* approvers.participants(
      tenantId,
      waiting.map(({ row }) => row.id),
    )

    const delegations = yield* shared.inForce(
      tenantId,
      [...new Set(current.map((step) => step.approverCapability))],
      yield* shared.today,
    )

    return new Map(
      waiting.map(({ row, current: step, steps }) => {
        const held = holders(step)
        const approval = named.get(stepKey(step))

        const excluded = new Set([
          row.requestedBy,
          ...(tookPart.get(row.id) ?? []),
          ...decidersOf(steps),
        ])

        const able = qualified(approval?.awaiting ?? approval?.members ?? held, held, excluded)

        const delegates = delegations
          .filter(
            ({ capability, delegator }) =>
              capability === step.approverCapability && able.includes(delegator),
          )
          .map(({ delegate }) => delegate)

        return [
          row.id,
          [...new Set([...able, ...delegates])].filter((person) => !excluded.has(person)),
        ]
      }),
    )
  })

  /** The members of each policy's exception team. */
  const exceptionMembers = Effect.fnUntraced(function* (tenantId: string) {
    const told = new Map<string, ReadonlyArray<string>>()

    for (const [subjectType, teamId] of yield* shared.exceptionTeams(tenantId)) {
      // A team removed since then tells nobody; the policy's owners still hear of it.
      told.set(subjectType, (yield* authorization.listTeamMemberIds({ tenantId, teamId })) ?? [])
    }

    return told
  })

  return Effect.fn("ApprovalService.listWaiting")(function* (
    input: Schema.Codec.Encoded<typeof WaitingInput>,
  ) {
    const { decoded, within, require } = yield* reaching(
      WaitingInput,
      ApprovalCapabilities.requestRead,
    )(input)

    const { tenantId, legalEntityId } = decoded

    if (legalEntityId !== undefined) yield* require(legalEntityId)

    const dueBefore = new Date(decoded.dueBefore)

    const found = yield* database.query(
      (db) =>
        db
          .select()
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.tenantId, tenantId),
              eq(approvalRequests.status, "pending"),
              within(approvalRequests.legalEntityId),
              legalEntityId === undefined
                ? undefined
                : or(
                    eq(approvalRequests.legalEntityId, legalEntityId),
                    isNull(approvalRequests.legalEntityId),
                  ),
              inArray(
                approvalRequests.id,
                db
                  .select({ id: approvalRequestSteps.requestId })
                  .from(approvalRequestSteps)
                  .where(
                    and(
                      eq(approvalRequestSteps.tenantId, tenantId),
                      eq(approvalRequestSteps.status, "pending"),
                      or(
                        lt(approvalRequestSteps.dueAt, dueBefore),
                        isNotNull(approvalRequestSteps.resolver),
                      ),
                    ),
                  ),
              ),
            ),
          )
          .orderBy(asc(approvalRequests.createdAt), asc(approvalRequests.id))
          .limit(500),
      "approvals.request.waiting",
    )

    const steps = yield* shared.stepsOf(
      tenantId,
      found.map((row) => row.id),
    )

    const named = yield* approvers.approversOf(steps)

    const stuck = new Set(
      steps.flatMap((step) =>
        named.get(stepKey(step))?.noApprover === true ? [step.requestId] : [],
      ),
    )

    const byRequest = Map.groupBy(steps, (step) => step.requestId)

    const waiting = found.flatMap((row): ReadonlyArray<Waiting> => {
      const own = byRequest.get(row.id) ?? []
      const current = own.find((step) => step.status === "pending")

      return current !== undefined &&
        (stuck.has(row.id) || (current.dueAt !== null && current.dueAt < dueBefore))
        ? [{ row, current, steps: own }]
        : []
    })

    if (waiting.length === 0) return []

    const candidates = yield* candidatesOf(tenantId, waiting, named)

    const asked = new Set(
      (yield* shared.questionsOf(
        tenantId,
        waiting.map(({ row }) => row.id),
      ))
        .filter(isOpen)
        .map(({ requestId }) => requestId),
    )

    const policies = Map.groupBy(yield* shared.activeSteps(tenantId), (step) => step.subjectType)

    /** Also when the limits are in another currency by now: then it is told as if it reached the last step. */
    const reachesLast = (row: RequestRow) => {
      const last = tableOf(policies.get(row.subjectType) ?? [], row.legalEntityId).at(-1)

      if (last === undefined) return false

      return last.currency !== null && row.currency !== null && last.currency !== row.currency
        ? true
        : covers(last, row)
    }

    const told =
      stuck.size === 0
        ? new Map<string, ReadonlyArray<string>>()
        : yield* exceptionMembers(tenantId)

    return waiting.map(({ row, current }): WaitingApproval => {
      return {
        requestId: row.id,
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        amount: normalize(row.amount),
        requestedAt: row.createdAt.toISOString(),
        requestedBy: row.requestedBy,
        waitsForAnswer: asked.has(row.id),
        stepNumber: current.stepNumber,
        dueAt: current.dueAt?.toISOString() ?? null,
        candidates: candidates.get(row.id) ?? [],
        reachesLastStep: reachesLast(row),
        noApprover: stuck.has(row.id),
        exceptionTeam: stuck.has(row.id) ? (told.get(row.subjectType) ?? []) : [],
      }
    })
  })
}
