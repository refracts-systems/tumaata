import { and, asc, eq, inArray, isNotNull, or } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  approvalRequests,
  approvalRequestSteps,
  type approvalStepAgreements,
  approvalStepResolutions,
} from "../../../../db/schema/approvals.ts"
import type { DatabaseService } from "../../../foundation/mod.ts"
import { type AuthorizationServiceContract, Capability } from "../../authorization/mod.ts"
import type { ApprovalResolver } from "./contract.ts"

/** A step with the legal entity of its request, where its approvers must hold the capability. */
export type StepRow = typeof approvalRequestSteps.$inferSelect & {
  readonly legalEntityId: string | null
  /** Who agreed so far, in a step where everyone must. */
  readonly agreements: ReadonlyArray<typeof approvalStepAgreements.$inferSelect>
}

/** Whose holders are asked for: a capability in one legal entity, or tenant-wide for null. */
export type Holding = {
  readonly legalEntityId: string | null
  readonly approverCapability: string
}

const teamPrefix = "team:"

/** The team a step names as its resolver, if it names one. */
export const teamOf = (resolver: string) =>
  resolver.startsWith(teamPrefix) ? resolver.slice(teamPrefix.length) : undefined

const holdingKey = ({ legalEntityId, approverCapability }: Holding) =>
  `${legalEntityId ?? "tenant"}:${approverCapability}`

const nobody: ReadonlySet<string> = new Set()

/** Whom a resolver named for a step, and whether it cannot be decided now for want of one of them. */
export type StepApprovers = {
  readonly members: ReadonlyArray<string>
  /** Who still has to agree, where everyone must; null where one decision is enough. */
  readonly awaiting: ReadonlyArray<string> | null
  readonly noApprover: boolean
}

export const stepKey = (step: { readonly requestId: string; readonly stepNumber: number }) =>
  `${step.requestId}:${step.stepNumber}`

/** The people who already decided or agreed in a request, so they do it no second time. */
export const decidersOf = (steps: ReadonlyArray<StepRow>) =>
  steps.flatMap(({ decidedBy, onBehalfOf, agreements }) => [
    ...[decidedBy, onBehalfOf].filter((person) => person !== null),
    ...agreements.flatMap((agreement) => [agreement.member, agreement.decidedBy]),
  ])

/**
 * Who of the named members can decide a step: they hold its capability now, did not ask for it, and
 * decided no other step of the request. The exception and the simulation both use this rule.
 */
export const qualified = (
  members: Iterable<string>,
  holders: ReadonlySet<string>,
  excluded: ReadonlySet<string>,
) => [...members].filter((member) => holders.has(member) && !excluded.has(member))

/** Who a waiting step still needs, and whether it is stuck for want of them. */
const waitingState = (
  agreement: StepRow["agreement"],
  members: ReadonlyArray<string>,
  holders: ReadonlySet<string>,
  excluded: ReadonlySet<string>,
) => {
  const able = qualified(members, holders, excluded)

  if (agreement === "one") return { awaiting: null, noApprover: able.length === 0 }

  const awaiting = members.filter((member) => !excluded.has(member))

  // One person who no longer can decide holds the request up.
  return { awaiting, noApprover: able.length < Math.max(1, awaiting.length) }
}

export const makeApprovers = (
  database: DatabaseService,
  authorization: AuthorizationServiceContract,
  resolvers: ReadonlyArray<ApprovalResolver>,
) => {
  /** Who holds each capability in the legal entity it is asked for (ADR-0187). */
  const holdersOf = Effect.fn("ApprovalService.holdersOf")(function* (
    tenantId: string,
    holdings: ReadonlyArray<Holding>,
  ) {
    const holders = new Map<string, ReadonlySet<string>>()

    for (const holding of holdings) {
      const key = holdingKey(holding)

      if (holders.has(key)) continue

      const { legalEntityId, approverCapability } = holding
      const capability = yield* Schema.decodeUnknownEffect(Capability)(approverCapability)

      const members = yield* authorization.listCapabilityHolders({
        tenantId,
        capability,
        legalEntityId,
      })

      holders.set(key, new Set(members))
    }

    return (holding: Holding) => holders.get(holdingKey(holding)) ?? nobody
  })

  const namedBy = (name: string, tenantId: string, requestedBy: string) => {
    const teamId = teamOf(name)

    return teamId === undefined
      ? resolvers.find((candidate) => candidate.name === name)?.resolve({ tenantId, requestedBy })
      : authorization.listTeamMemberIds({ tenantId, teamId })
  }

  /** A resolver or team that is gone names nobody, so its steps fail closed. */
  const answer = Effect.fnUntraced(function* (name: string, tenantId: string, requestedBy: string) {
    const members = (yield* namedBy(name, tenantId, requestedBy) ?? Effect.succeed(null)) ?? []

    return [...new Set(members)].filter((member) => member !== requestedBy)
  })

  /** Records whom the resolver of each step names now; the newest record of a step counts. */
  const freeze = Effect.fn("ApprovalService.freezeApprovers")(function* (
    steps: ReadonlyArray<
      Pick<StepRow, "tenantId" | "requestId" | "stepNumber" | "resolver" | "requestedBy">
    >,
    resolvedBy: string,
  ) {
    for (const { tenantId, requestId, stepNumber, resolver, requestedBy } of steps) {
      if (resolver === null) continue

      const members = [...(yield* answer(resolver, tenantId, requestedBy))]

      yield* database.query(
        (db) =>
          db
            .insert(approvalStepResolutions)
            .values({ tenantId, requestId, stepNumber, resolver, members, resolvedBy }),
        "approvals.step.resolve",
      )
    }
  })

  /**
   * Who decides a request no more than its requester does, by request: whoever its owner named as a
   * contributor, and who asked for the same subject before in requests they withdrew, or two people
   * could swap roles and approve their own work.
   */
  const participants = Effect.fn("ApprovalService.participants")(function* (
    tenantId: string,
    requestIds: ReadonlyArray<string>,
  ) {
    if (requestIds.length === 0) return new Map<string, ReadonlyArray<string>>()

    const earlier = alias(approvalRequests, "earlier")

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            requestId: approvalRequests.id,
            contributors: approvalRequests.contributors,
            requestedBy: earlier.requestedBy,
          })
          .from(approvalRequests)
          .leftJoin(
            earlier,
            and(
              eq(earlier.tenantId, approvalRequests.tenantId),
              eq(earlier.subjectType, approvalRequests.subjectType),
              eq(earlier.subjectId, approvalRequests.subjectId),
              or(isNotNull(earlier.withdrawnAt), isNotNull(earlier.supersededAt)),
            ),
          )
          .where(
            and(
              eq(approvalRequests.tenantId, tenantId),
              inArray(approvalRequests.id, [...requestIds]),
            ),
          ),
      "approvals.request.participants",
    )

    return new Map(
      [...Map.groupBy(rows, (row) => row.requestId)].map(([requestId, found]) => [
        requestId,
        [...(found[0]?.contributors ?? []), ...found.flatMap((row) => row.requestedBy ?? [])],
      ]),
    )
  })

  /** The approvers of the steps that have a resolver; `steps` holds every step of each request. */
  const approversOf = Effect.fn("ApprovalService.approversOf")(function* (
    steps: ReadonlyArray<StepRow>,
  ) {
    const resolved = steps.filter((step) => step.resolver !== null)
    const found = new Map<string, StepApprovers>()

    if (resolved.length === 0) return found

    const { tenantId } = resolved[0]!

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(approvalStepResolutions)
          .where(
            and(
              eq(approvalStepResolutions.tenantId, tenantId),
              inArray(approvalStepResolutions.requestId, [
                ...new Set(resolved.map((step) => step.requestId)),
              ]),
            ),
          )
          .orderBy(asc(approvalStepResolutions.createdAt), asc(approvalStepResolutions.id)),
      "approvals.step.resolutions",
    )

    const latest = new Map(rows.map((row) => [stepKey(row), row.members]))
    const waiting = resolved.filter((step) => step.status === "pending")

    const holders = yield* holdersOf(tenantId, waiting)

    const byRequest = Map.groupBy(steps, (step) => step.requestId)

    const tookPart = yield* participants(tenantId, [
      ...new Set(waiting.map((step) => step.requestId)),
    ])

    for (const step of resolved) {
      const members = latest.get(stepKey(step)) ?? []
      const deciders = decidersOf(byRequest.get(step.requestId) ?? [])

      const excluded = new Set([
        step.requestedBy,
        ...(tookPart.get(step.requestId) ?? []),
        ...deciders,
      ])

      found.set(
        stepKey(step),
        step.status === "pending"
          ? { members, ...waitingState(step.agreement, members, holders(step), excluded) }
          : { members, awaiting: null, noApprover: false },
      )
    }

    return found
  })

  return { holdersOf, answer, freeze, participants, approversOf }
}

export type Approvers = ReturnType<typeof makeApprovers>
