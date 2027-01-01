import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm"
import type { AnyPgColumn } from "drizzle-orm/pg-core"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  approvalPolicies,
  approvalPolicyActivations,
  approvalPolicyDrafts,
  approvalPolicySimulations,
  approvalPolicySteps,
  approvalRequests,
} from "../../../../db/schema/approvals.ts"
import { type DatabaseService, omitUndefined } from "../../../foundation/mod.ts"
import {
  type AuthorizationServiceContract,
  Capability,
  scopedCommand,
  changeRule,
} from "../../authorization/mod.ts"
import { minor, normalize } from "./amounts.ts"
import { type Approvers, qualified, teamOf } from "./approvers.ts"
import { ApprovalCapabilities } from "./capabilities.ts"
import {
  type ApprovalPolicy,
  type ApprovalPolicyDraft,
  ApprovalPolicyStep,
  defaultStepDays,
  type ApprovalResolver,
  type ApprovalSubject,
  ConfigurePolicyInput,
  FollowGeneralPolicyInput,
  ListPoliciesInput,
  PolicyDraftInput,
  type PolicySimulation,
  type PolicyStepInput,
  SetExceptionTeamInput,
  SimulatedStep,
} from "./contract.ts"
import {
  ApprovalDraftNotFound,
  ApprovalPolicyInvalid,
  ApprovalSimulationRequired,
} from "./errors.ts"
import { type ApprovalMeasure, type Facts, testProblem } from "./measures.ts"
import { type ApprovalCurrencies, type ConvertedAmount, makeValuation } from "./valuation.ts"
import { countsNow } from "./withdrawal.ts"

const simulatedDays = 90
const dayMillis = 86_400_000

type PolicyKey = { readonly tenantId: string; readonly subjectType: string }

/** One table of a policy: the general one, or that of one legal entity (ADR-0302). */
type TableKey = PolicyKey & { readonly legalEntityId: string | null }

/** The steps that count for documents of an entity: its own table when it has one, else the general one. */
export const tableOf = <Step extends { readonly legalEntityId: string | null }>(
  steps: ReadonlyArray<Step>,
  legalEntityId: string | null,
): ReadonlyArray<Step> => {
  // An id of a caller may have capitals, and the stored ones have none.
  const entity = legalEntityId?.toLowerCase()

  const own = entity === undefined ? [] : steps.filter((step) => step.legalEntityId === entity)

  return own.length > 0 ? own : steps.filter((step) => step.legalEntityId === null)
}

type Conversion = Pick<
  typeof approvalRequests.$inferSelect,
  "documentAmount" | "documentCurrency" | "exchangeRate" | "rateDate"
>

/** What a request says its document had, when that was in another currency than its limits. */
export const conversionOf = ({
  documentAmount,
  documentCurrency,
  exchangeRate,
  rateDate,
}: Conversion): (ConvertedAmount & { readonly currency: string }) | null =>
  documentAmount === null || documentCurrency === null || exchangeRate === null || rateDate === null
    ? null
    : {
        amount: normalize(documentAmount),
        currency: documentCurrency,
        // The column keeps ten decimals.
        rate: exchangeRate.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""),
        rateDate,
      }

type StepInput = Schema.Schema.Type<typeof PolicyStepInput>

type DraftRow = typeof approvalPolicyDrafts.$inferSelect

type SimulationRow = typeof approvalPolicySimulations.$inferSelect

/** A request of the past, as far as a policy looks at it. */
type PastRequest = Facts &
  Conversion & {
    readonly requestedBy: string
    readonly legalEntityId: string | null
    readonly currency: string | null
    readonly createdAt: Date
  }

/** A request of the past with the steps of a draft that would cover it. */
type Replayed = {
  readonly requestedBy: string
  readonly legalEntityId: string | null
  readonly covering: ReadonlyArray<ApprovalPolicyStep>
}

const decodeSteps = Schema.decodeUnknownEffect(Schema.Array(ApprovalPolicyStep))
const decodeSimulated = Schema.decodeUnknownEffect(Schema.Array(SimulatedStep))

const toPolicyStep = (row: typeof approvalPolicySteps.$inferSelect): ApprovalPolicyStep => ({
  stepNumber: row.stepNumber,
  currency: row.currency,
  above: row.above === null ? null : normalize(row.above),
  upTo: row.upTo === null ? null : normalize(row.upTo),
  tests: row.tests,
  approverCapability: row.approverCapability,
  scopeLegalEntityId: row.scopeLegalEntityId,
  resolver: row.resolver,
  agreement: row.agreement,
  withinDays: row.withinDays,
})

const numbered = (step: StepInput, index: number, currency: string | null): ApprovalPolicyStep => ({
  stepNumber: index + 1,
  currency: step.above === undefined ? null : currency,
  above: step.above === undefined ? null : normalize(step.above),
  upTo: step.upTo === undefined ? null : normalize(step.upTo),
  tests: step.tests ?? [],
  approverCapability: step.approverCapability,
  scopeLegalEntityId: null,
  resolver: step.resolver ?? null,
  agreement: step.agreement ?? "one",
  withinDays: step.withinDays ?? defaultStepDays,
})

const ofEntity = (column: AnyPgColumn, legalEntityId: string | null) =>
  legalEntityId === null ? isNull(column) : eq(column, legalEntityId)

const toSimulation = (row: SimulationRow) =>
  Effect.map(decodeSimulated(row.steps), (steps): PolicySimulation => ({
    id: row.id,
    draftId: row.draftId,
    requests: row.requests,
    steps,
    simulatedBy: row.simulatedBy,
    simulatedAt: row.createdAt.toISOString(),
  }))

/** Why a step cannot cover what it says, if it cannot. */
const coverageProblem = (step: StepInput, measures: ReadonlyArray<ApprovalMeasure> | undefined) => {
  if (step.scopeLegalEntityId !== undefined) {
    return "a step cannot name a legal entity: approvers are found in the document's own"
  }

  if (
    step.upTo !== undefined &&
    (step.above === undefined || minor(step.upTo) <= minor(step.above))
  ) {
    return "a step must end above where it starts"
  }

  return step.tests?.map((test) => testProblem(test, measures)).find((found) => found !== undefined)
}

/** Why nobody could be named for a step; whether a team exists is asked of Authorization. */
const approverProblem = (
  { resolver, agreement }: StepInput,
  resolvers: ReadonlyArray<ApprovalResolver>,
) => {
  if (resolver === undefined) {
    return agreement === "all"
      ? "a step where everyone must agree needs a resolver that names them"
      : undefined
  }

  return teamOf(resolver) !== undefined || resolvers.some(({ name }) => name === resolver)
    ? undefined
    : "unknown resolver"
}

/** Why a step cannot be part of a policy, if it cannot. */
const stepProblem = (
  step: StepInput,
  resolvers: ReadonlyArray<ApprovalResolver>,
  measures: ReadonlyArray<ApprovalMeasure> | undefined,
) => {
  return (
    coverageProblem(step, measures) ??
    (Schema.is(Capability)(step.approverCapability) ? undefined : "unknown capability") ??
    approverProblem(step, resolvers)
  )
}

type LimitCurrency = { readonly currency: string | null; readonly problem?: string }

const known = (currency: string | null): LimitCurrency => ({ currency })
const unknown = (problem: string): LimitCurrency => ({ currency: null, problem })

/** The own table of a legal entity is in its base currency, and may say so. */
const ownCurrency = (base: string | undefined, stated: string | undefined) => {
  if (base === undefined) return unknown("the legal entity has no base currency")

  return stated === undefined || stated === base
    ? known(base)
    : unknown("the limits of a legal entity are in its base currency")
}

/** The general table is in the currency that all entities share, or in the one that it states. */
const generalCurrency = (bases: ReadonlyArray<string>, stated: string | undefined) =>
  stated === undefined && bases.length > 1
    ? unknown("the legal entities have different base currencies: state the one of the limits")
    : known(stated ?? bases[0] ?? null)

/** How often each member appears, most first. */
const tally = (members: ReadonlyArray<string>) =>
  [...Map.groupBy(members, (member) => member)]
    .map(([userAccountId, found]) => ({ userAccountId, requests: found.length }))
    .toSorted(
      (left, right) =>
        right.requests - left.requests || left.userAccountId.localeCompare(right.userAccountId),
    )

export const makePolicies = (
  database: DatabaseService,
  authorization: AuthorizationServiceContract,
  approvers: Approvers,
  resolvers: ReadonlyArray<ApprovalResolver>,
  subjects: ReadonlyArray<ApprovalSubject> | null,
  currencies: ApprovalCurrencies,
) => {
  const subjectOf = (subjectType: string) =>
    subjects?.find((subject) => subject.subjectType === subjectType)

  const authorized = scopedCommand(authorization)

  const teamExists = (tenantId: string, teamId: string) =>
    Effect.map(authorization.listTeamMemberIds({ tenantId, teamId }), (members) => members !== null)

  /** The steps in use, for one subject type or for all; a draft is never among them. */
  const activeSteps = (tenantId: string, subjectType?: string) =>
    database.query(
      (db) =>
        db
          .select()
          .from(approvalPolicySteps)
          .where(
            and(
              eq(approvalPolicySteps.tenantId, tenantId),
              subjectType === undefined
                ? undefined
                : eq(approvalPolicySteps.subjectType, subjectType),
            ),
          )
          .orderBy(asc(approvalPolicySteps.stepNumber)),
      "approvals.policy.steps",
    )

  /** Whether every team the steps name exists. */
  const teamsExist = (tenantId: string, steps: ReadonlyArray<StepInput>) =>
    Effect.forEach(
      steps.flatMap(({ resolver }) => teamOf(resolver ?? "") ?? []),
      (teamId) => teamExists(tenantId, teamId),
    ).pipe(Effect.map((found) => found.every(Boolean)))

  const openDrafts = (tenantId: string, only: { subjectType?: string; draftId?: string } = {}) =>
    database.query(
      (db) =>
        db
          .select()
          .from(approvalPolicyDrafts)
          .where(
            and(
              eq(approvalPolicyDrafts.tenantId, tenantId),
              isNull(approvalPolicyDrafts.closedAt),
              only.subjectType === undefined
                ? undefined
                : eq(approvalPolicyDrafts.subjectType, only.subjectType),
              only.draftId === undefined ? undefined : eq(approvalPolicyDrafts.id, only.draftId),
            ),
          ),
      "approvals.policy.drafts",
    )

  /** The policies of a tenant that name a team for their exceptions. */
  const exceptionTeams = (tenantId: string) =>
    database
      .query(
        (db) =>
          db
            .select({
              subjectType: approvalPolicies.subjectType,
              teamId: approvalPolicies.exceptionTeamId,
            })
            .from(approvalPolicies)
            .where(
              and(
                eq(approvalPolicies.tenantId, tenantId),
                isNotNull(approvalPolicies.exceptionTeamId),
              ),
            ),
        "approvals.policy.exception_teams",
      )
      .pipe(Effect.map((rows) => new Map(rows.map((row) => [row.subjectType, row.teamId!]))))

  const requireDraft = (tenantId: string, draftId: string) =>
    Effect.flatMap(openDrafts(tenantId, { draftId }), ([draft]) =>
      draft === undefined
        ? Effect.fail(new ApprovalDraftNotFound({ tenantId, draftId }))
        : Effect.succeed(draft),
    )

  const simulationsOf = (tenantId: string, draftIds: ReadonlyArray<string>) =>
    draftIds.length === 0
      ? Effect.succeed<ReadonlyArray<SimulationRow>>([])
      : database.query(
          (db) =>
            db
              .select()
              .from(approvalPolicySimulations)
              .where(
                and(
                  eq(approvalPolicySimulations.tenantId, tenantId),
                  inArray(approvalPolicySimulations.draftId, [...draftIds]),
                ),
              )
              .orderBy(
                desc(approvalPolicySimulations.createdAt),
                desc(approvalPolicySimulations.id),
              ),
          "approvals.policy.simulations",
        )

  const toDraft = Effect.fnUntraced(function* (
    row: DraftRow,
    simulations: ReadonlyArray<SimulationRow>,
  ) {
    const latest = simulations.find((simulation) => simulation.draftId === row.id)

    return {
      id: row.id,
      steps: yield* decodeSteps(row.steps),
      reason: row.reason,
      reference: row.reference,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      simulation: latest === undefined ? null : yield* toSimulation(latest),
    } satisfies ApprovalPolicyDraft
  })

  /** The policies of these subject types, with their open drafts. */
  const read = Effect.fnUntraced(function* (tenantId: string, subjectType?: string) {
    const steps = yield* activeSteps(tenantId, subjectType)
    const drafts = yield* openDrafts(tenantId, subjectType === undefined ? {} : { subjectType })
    const teams = yield* exceptionTeams(tenantId)

    const simulations = yield* simulationsOf(
      tenantId,
      drafts.map((draft) => draft.id),
    )

    // A stored type that is no longer known is shown too, so that it does not stay hidden.
    const inTable =
      (type: string, legalEntityId: string | null) =>
      (row: { readonly subjectType: string; readonly legalEntityId: string | null }) =>
        row.subjectType === type && row.legalEntityId === legalEntityId

    const tableFor = Effect.fnUntraced(function* (type: string, legalEntityId: string | null) {
      const draft = drafts.find(inTable(type, legalEntityId))

      return {
        steps: steps.filter(inTable(type, legalEntityId)).map(toPolicyStep),
        draft: draft === undefined ? null : yield* toDraft(draft, simulations),
      }
    })

    const types =
      subjectType === undefined
        ? new Set([
            ...(subjects ?? []).map((subject) => subject.subjectType),
            ...teams.keys(),
            ...[...steps, ...drafts].map((row) => row.subjectType),
          ])
        : [subjectType]

    return yield* Effect.forEach([...types].toSorted(), (type) =>
      Effect.gen(function* () {
        const entities = new Set(
          [...steps, ...drafts].flatMap((row) =>
            row.subjectType === type && row.legalEntityId !== null ? [row.legalEntityId] : [],
          ),
        )

        return {
          tenantId,
          subjectType: type,
          measures: subjectOf(type)?.measures ?? [],
          ...(yield* tableFor(type, null)),
          entityPolicies: yield* Effect.forEach([...entities].toSorted(), (legalEntityId) =>
            Effect.map(tableFor(type, legalEntityId), (table) => ({ legalEntityId, ...table })),
          ),
          exceptionTeamId: teams.get(type) ?? null,
        } satisfies ApprovalPolicy
      }),
    )
  })

  /** Creates the policy when it is new, and locks it, so its versions change one after the other. */
  const lockPolicy = ({ tenantId, subjectType }: PolicyKey) =>
    database.query(
      (db) =>
        db
          .insert(approvalPolicies)
          .values({ tenantId, subjectType })
          .onConflictDoUpdate({
            target: [approvalPolicies.tenantId, approvalPolicies.subjectType],
            set: { updatedAt: new Date() },
          }),
      "approvals.policy.configure",
    )

  const closeDraft = ({ tenantId, subjectType, legalEntityId }: TableKey, closedBy: string) =>
    database.query(
      (db) =>
        db
          .update(approvalPolicyDrafts)
          .set({ closedAt: sql`now()`, closedBy })
          .where(
            and(
              eq(approvalPolicyDrafts.tenantId, tenantId),
              eq(approvalPolicyDrafts.subjectType, subjectType),
              ofEntity(approvalPolicyDrafts.legalEntityId, legalEntityId),
              isNull(approvalPolicyDrafts.closedAt),
            ),
          ),
      "approvals.policy.draft.close",
    )

  /** Replaces the steps in use together; requests already submitted keep their own. */
  const replaceSteps = Effect.fnUntraced(function* (
    { tenantId, subjectType, legalEntityId }: TableKey,
    steps: ReadonlyArray<ApprovalPolicyStep>,
  ) {
    yield* database.query(
      (db) =>
        db
          .delete(approvalPolicySteps)
          .where(
            and(
              eq(approvalPolicySteps.tenantId, tenantId),
              eq(approvalPolicySteps.subjectType, subjectType),
              ofEntity(approvalPolicySteps.legalEntityId, legalEntityId),
            ),
          ),
      "approvals.policy.steps.clear",
    )

    if (steps.length === 0) return

    yield* database.query(
      (db) =>
        db
          .insert(approvalPolicySteps)
          .values(steps.map((step) => ({ ...step, tenantId, subjectType, legalEntityId }))),
      "approvals.policy.steps.insert",
    )
  })

  const stepsOf = (
    { tenantId, subjectType, legalEntityId }: TableKey,
    { userAccountId }: { readonly userAccountId: string },
  ) => ({
    tenantId,
    changedBy: userAccountId,
    rule: "approvals.policy",
    subject: subjectType,
    ...omitUndefined({ legalEntityId: legalEntityId ?? undefined }),
    read: activeSteps(tenantId, subjectType).pipe(
      Effect.map((found) => {
        const steps = found.filter((step) => step.legalEntityId === legalEntityId)

        return steps.length === 0 ? null : steps.map(toPolicyStep)
      }),
    ),
  })

  /** What the limits of a table are in, or why that cannot be said (ADR-0302). */
  const limitCurrency = Effect.fnUntraced(function* (
    { tenantId, legalEntityId }: TableKey,
    steps: ReadonlyArray<StepInput>,
    stated: string | undefined,
  ) {
    // An own table is looked at also without limits, so that none is kept for an entity that does not exist.
    if (legalEntityId === null && steps.every((step) => step.above === undefined))
      return known(null)

    const bases = yield* currencies.baseCurrencies(tenantId)

    return legalEntityId === null
      ? generalCurrency([...new Set(bases.values())], stated)
      : ownCurrency(bases.get(legalEntityId), stated)
  })

  const configurePolicy = Effect.fn("ApprovalService.configurePolicy")(function* (
    input: Schema.Codec.Encoded<typeof ConfigurePolicyInput>,
  ) {
    const decoded = yield* authorized(
      ConfigurePolicyInput,
      ApprovalCapabilities.policyConfigure,
    )(input)

    const { principal, tenantId, subjectType, reason, reference } = decoded

    const table = {
      tenantId,
      subjectType,
      legalEntityId: decoded.legalEntityId?.toLowerCase() ?? null,
    }

    const invalid = (reason: string) => Effect.fail(new ApprovalPolicyInvalid({ tenantId, reason }))

    // A policy of a type nobody asks about would be stored and never apply.
    if (subjects !== null && subjectOf(subjectType) === undefined) {
      return yield* invalid("unknown subject type")
    }

    const requested: ReadonlyArray<StepInput> = decoded.steps ?? [
      { above: decoded.threshold!, approverCapability: decoded.approverCapability! },
    ]

    if (requested.length === 0) return yield* invalid("a policy needs at least one step")

    const problem = requested
      .map((step) => stepProblem(step, resolvers, subjectOf(subjectType)?.measures))
      .find((found) => found !== undefined)

    if (problem !== undefined) return yield* invalid(problem)

    if (!(yield* teamsExist(tenantId, requested))) return yield* invalid("unknown team")

    const limits = yield* limitCurrency(table, requested, decoded.currency)

    if (limits.problem !== undefined) return yield* invalid(limits.problem)

    const steps = requested.map((step, index) => numbered(step, index, limits.currency))

    yield* database.withTransaction(
      Effect.gen(function* () {
        yield* lockPolicy(decoded)
        yield* closeDraft(table, principal.userAccountId)

        // A resolver can leave requests without an approver, so its policy is simulated first.
        yield* steps.some((step) => step.resolver !== null)
          ? database.query(
              (db) =>
                db.insert(approvalPolicyDrafts).values({
                  ...table,
                  steps,
                  reason,
                  reference: reference ?? null,
                  createdBy: principal.userAccountId,
                }),
              "approvals.policy.draft.create",
            )
          : changeRule(database, {
              ...stepsOf(table, principal),
              note: decoded,
              write: replaceSteps(table, steps),
            })
      }),
      "approvals.policy.configure.atomic",
    )

    return (yield* read(tenantId, subjectType))[0]!
  })

  const followGeneralPolicy = Effect.fn("ApprovalService.followGeneralPolicy")(function* (
    input: Schema.Codec.Encoded<typeof FollowGeneralPolicyInput>,
  ) {
    const { principal, tenantId, subjectType, legalEntityId, ...note } = yield* authorized(
      FollowGeneralPolicyInput,
      ApprovalCapabilities.policyConfigure,
    )(input)

    const table = { tenantId, subjectType, legalEntityId: legalEntityId.toLowerCase() }

    yield* database.withTransaction(
      Effect.gen(function* () {
        yield* lockPolicy(table)
        yield* closeDraft(table, principal.userAccountId)
        yield* changeRule(database, {
          ...stepsOf(table, principal),
          note,
          write: replaceSteps(table, []),
        })
      }),
      "approvals.policy.follow_general.atomic",
    )

    return (yield* read(tenantId, subjectType))[0]!
  })

  const setExceptionTeam = Effect.fn("ApprovalService.setExceptionTeam")(function* (
    input: Schema.Codec.Encoded<typeof SetExceptionTeamInput>,
  ) {
    const { principal, tenantId, subjectType, teamId, ...note } = yield* authorized(
      SetExceptionTeamInput,
      ApprovalCapabilities.policyConfigure,
    )(input)

    const invalid = (reason: string) => Effect.fail(new ApprovalPolicyInvalid({ tenantId, reason }))

    if (subjects !== null && subjectOf(subjectType) === undefined) {
      return yield* invalid("unknown subject type")
    }

    if (teamId !== null && !(yield* teamExists(tenantId, teamId))) {
      return yield* invalid("unknown team")
    }

    const chosen = {
      exceptionTeamId: teamId,
      exceptionTeamSetBy: principal.userAccountId,
    }

    yield* changeRule(database, {
      tenantId,
      changedBy: principal.userAccountId,
      rule: "approvals.exception_team",
      subject: subjectType,
      note,
      read: exceptionTeams(tenantId).pipe(Effect.map((teams) => teams.get(subjectType) ?? null)),
      write: database.query(
        (db) =>
          db
            .insert(approvalPolicies)
            .values({ tenantId, subjectType, ...chosen })
            .onConflictDoUpdate({
              target: [approvalPolicies.tenantId, approvalPolicies.subjectType],
              set: { ...chosen, updatedAt: sql`now()` },
            }),
        "approvals.policy.exception_team.set",
      ),
    })

    return (yield* read(tenantId, subjectType))[0]!
  })

  const listPolicies = Effect.fn("ApprovalService.listPolicies")(function* (
    input: Schema.Codec.Encoded<typeof ListPoliciesInput>,
  ) {
    const { tenantId } = yield* authorized(
      ListPoliciesInput,
      ApprovalCapabilities.policyRead,
    )(input)

    return yield* read(tenantId)
  })

  const listResolvers = Effect.fn("ApprovalService.listResolvers")(function* (
    input: Schema.Codec.Encoded<typeof ListPoliciesInput>,
  ) {
    yield* authorized(ListPoliciesInput, ApprovalCapabilities.policyRead)(input)

    return resolvers.map(({ name }) => name)
  })

  /** Whom each requester's request would go to, for every resolver the steps name. */
  const answersFor = Effect.fnUntraced(function* (
    tenantId: string,
    steps: ReadonlyArray<ApprovalPolicyStep>,
    past: ReadonlyArray<Replayed>,
  ) {
    const answers = new Map<string, ReadonlyArray<string>>()

    for (const resolver of new Set(steps.map((step) => step.resolver))) {
      if (resolver === null) continue

      for (const requestedBy of new Set(past.map((request) => request.requestedBy))) {
        answers.set(
          `${resolver}:${requestedBy}`,
          yield* approvers.answer(resolver, tenantId, requestedBy),
        )
      }
    }

    return answers
  })

  const replay = Effect.fnUntraced(function* (
    tenantId: string,
    steps: ReadonlyArray<ApprovalPolicyStep>,
    requests: ReadonlyArray<PastRequest>,
  ) {
    const valuation = yield* makeValuation(currencies, tenantId)

    // The limits of a draft may be in another currency than those the request met, so its document is
    // compared again, with the rate of the day it was submitted.
    const past = yield* Effect.forEach(requests, (request) => {
      const { measures, requestedBy, legalEntityId, createdAt } = request
      const { amount, currency } = conversionOf(request) ?? request

      return valuation
        .match(
          steps,
          { amount, currency, measures, legalEntityId },
          createdAt.toISOString().slice(0, 10),
        )
        .pipe(Effect.map(({ covering }): Replayed => ({ requestedBy, legalEntityId, covering })))
    })

    const answers = yield* answersFor(tenantId, steps, past)

    const holders = yield* approvers.holdersOf(
      tenantId,
      past.flatMap(({ legalEntityId }) =>
        steps.map(({ approverCapability }) => ({ legalEntityId, approverCapability })),
      ),
    )

    /** Who could have decided each step that covers the request, in order. */
    const decidersOf = ({ requestedBy, legalEntityId, covering }: Replayed) => {
      const excluded = new Set([requestedBy])

      return covering.map((step) => {
        const holding = holders({ legalEntityId, approverCapability: step.approverCapability })
        const answer = answers.get(`${step.resolver}:${requestedBy}`) ?? []
        const asked = step.resolver === null ? [...holding] : answer
        const able = qualified(asked, holding, excluded)
        const missing = asked.some((member) => !excluded.has(member) && !holding.has(member))
        const everyone = step.agreement === "all"

        // Whoever has to decide this step cannot decide a later one of the same request.
        if (everyone || able.length === 1) for (const member of able) excluded.add(member)

        return {
          stepNumber: step.stepNumber,
          able,
          stuck: able.length === 0 || (everyone && missing),
        }
      })
    }

    const replayed = past.flatMap(decidersOf)

    return steps.map(({ stepNumber }): SimulatedStep => {
      const reached = replayed.filter((step) => step.stepNumber === stepNumber)

      return {
        stepNumber,
        requests: reached.length,
        withoutApprover: reached.filter((step) => step.stuck).length,
        approvers: tally(reached.flatMap((step) => step.able)),
      }
    })
  })

  const simulatePolicy = Effect.fn("ApprovalService.simulatePolicy")(function* (
    input: Schema.Codec.Encoded<typeof PolicyDraftInput>,
  ) {
    const { principal, tenantId, draftId } = yield* authorized(
      PolicyDraftInput,
      ApprovalCapabilities.policyConfigure,
    )(input)

    const draft = yield* requireDraft(tenantId, draftId)
    const clock = yield* Clock.Clock
    const since = new Date(clock.currentTimeMillisUnsafe() - simulatedDays * dayMillis)

    const requests = yield* database.query(
      (db) =>
        db
          .select({
            amount: approvalRequests.amount,
            currency: approvalRequests.currency,
            documentAmount: approvalRequests.documentAmount,
            documentCurrency: approvalRequests.documentCurrency,
            exchangeRate: approvalRequests.exchangeRate,
            rateDate: approvalRequests.rateDate,
            measures: approvalRequests.measures,
            requestedBy: approvalRequests.requestedBy,
            legalEntityId: approvalRequests.legalEntityId,
            createdAt: approvalRequests.createdAt,
          })
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.tenantId, tenantId),
              eq(approvalRequests.subjectType, draft.subjectType),
              gte(approvalRequests.createdAt, since),
              // A request submitted again would count twice.
              countsNow,
            ),
          ),
      "approvals.policy.simulation.requests",
    )

    const active = yield* activeSteps(tenantId, draft.subjectType)
    const own = new Set(active.map((step) => step.legalEntityId))

    // Only the requests that this table would decide: those of its entity, or of every entity without one.
    const past = requests.filter(({ legalEntityId }) =>
      draft.legalEntityId === null
        ? legalEntityId === null || !own.has(legalEntityId)
        : legalEntityId === draft.legalEntityId,
    )

    const steps = yield* replay(tenantId, yield* decodeSteps(draft.steps), past)

    const [row] = yield* database.query(
      (db) =>
        db
          .insert(approvalPolicySimulations)
          .values({
            tenantId,
            draftId,
            requests: past.length,
            steps,
            simulatedBy: principal.userAccountId,
          })
          .returning(),
      "approvals.policy.simulate",
    )

    return yield* toSimulation(row!)
  })

  const activatePolicy = Effect.fn("ApprovalService.activatePolicy")(function* (
    input: Schema.Codec.Encoded<typeof PolicyDraftInput>,
  ) {
    const { principal, tenantId, draftId } = yield* authorized(
      PolicyDraftInput,
      ApprovalCapabilities.policyConfigure,
    )(input)

    const { subjectType } = yield* requireDraft(tenantId, draftId)

    yield* database.withTransaction(
      Effect.gen(function* () {
        yield* lockPolicy({ tenantId, subjectType })

        // Read again under the lock: another version may have replaced it.
        const draft = yield* requireDraft(tenantId, draftId)
        const [simulation] = yield* simulationsOf(tenantId, [draftId])

        if (simulation === undefined) {
          return yield* Effect.fail(new ApprovalSimulationRequired({ tenantId, draftId }))
        }

        if (draft.reason === null) {
          return yield* Effect.fail(
            new ApprovalPolicyInvalid({
              tenantId,
              reason: "the draft does not say why; enter it again",
            }),
          )
        }

        yield* changeRule(database, {
          ...stepsOf(draft, principal),
          note: { reason: draft.reason, reference: draft.reference },
          write: replaceSteps(draft, yield* decodeSteps(draft.steps)),
        })
        yield* database.query(
          (db) =>
            db.insert(approvalPolicyActivations).values({
              tenantId,
              draftId,
              simulationId: simulation.id,
              activatedBy: principal.userAccountId,
            }),
          "approvals.policy.activate",
        )
        yield* closeDraft(draft, principal.userAccountId)
      }),
      "approvals.policy.activate.atomic",
    )

    return (yield* read(tenantId, subjectType))[0]!
  })

  return {
    activeSteps,
    exceptionTeams,
    setExceptionTeam,
    configurePolicy,
    followGeneralPolicy,
    listPolicies,
    listResolvers,
    simulatePolicy,
    activatePolicy,
  }
}
