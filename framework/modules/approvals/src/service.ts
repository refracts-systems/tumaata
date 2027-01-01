import { and, asc, desc, eq, getColumns, gte, inArray, isNull, lte, or } from "drizzle-orm"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  approvalDelegations,
  approvalRequests,
  approvalRequestSteps,
  approvalStepAgreements,
} from "../../../../db/schema/approvals.ts"
import { Database, omitUndefined } from "../../../foundation/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  Capability,
  reachingCommand,
} from "../../authorization/mod.ts"
import { normalize } from "./amounts.ts"
import {
  decidersOf,
  makeApprovers,
  type StepApprovers,
  stepKey,
  type StepRow,
} from "./approvers.ts"
import { ApprovalCapabilities } from "./capabilities.ts"
import {
  type ApprovalRequest,
  type ApprovalRequestStep,
  ApprovalService,
  ApprovalDeadlines,
  ApprovalResolvers,
  ApprovalSubjects,
  AskApprovalQuestionInput,
  CreateDelegationInput,
  DecideApprovalInput,
  type Delegation,
  ListApprovalsInput,
  type SubjectApproval,
  type TakeBackDecisionInput,
  UseDecisionInput,
  type WithdrawApprovalInput,
  ListDelegationsInput,
  QuestionsToAnswerInput,
  RequestSubjectsInput,
  RequirementInput,
  ResolveApproversInput,
  RevokeDelegationInput,
  SubjectInput,
  SubmitApprovalInput,
} from "./contract.ts"
import {
  ApprovalAlreadyDecided,
  ApprovalLegalEntityMismatch,
  ApprovalReasonRequired,
  ApproverNotDesignated,
  ApproversAlreadyResolved,
  ApprovalPolicyNotFound,
  ApprovalRequestNotFound,
  DelegationAlreadyRevoked,
  DelegationInvalid,
  DelegationNotFound,
  DistinctApproverRequired,
  SelfApprovalForbidden,
} from "./errors.ts"
import { type MeasureValues, normalizeMeasures } from "./measures.ts"
import { makePersonDay } from "./person-day.ts"
import { conversionOf, makePolicies, tableOf } from "./policies.ts"
import { makeQuestions, toQuestion } from "./questions.ts"
import { ApprovalCurrencies, makeValuation } from "./valuation.ts"
import { makeWaiting } from "./waiting.ts"
import { makeTakeBack, ownDecision, toTakenBack, useDecision } from "./take-back.ts"
import {
  countsNow,
  makeSubjectClosing,
  makeSubjectSuperseding,
  makeWithdrawal,
} from "./withdrawal.ts"

type DelegationRow = typeof approvalDelegations.$inferSelect

const toDelegation = (row: DelegationRow): Delegation => ({
  id: row.id,
  tenantId: row.tenantId,
  delegator: row.delegator,
  delegate: row.delegate,
  capability: row.capability,
  validFrom: row.validFrom,
  validTo: row.validTo,
  reason: row.reason,
  createdAt: row.createdAt.toISOString(),
  revokedAt: row.revokedAt?.toISOString() ?? null,
  revokedBy: row.revokedBy,
})

const instantOf = (at: Date | null) => at?.toISOString() ?? null

/** The delegations that let somebody else decide a waiting step. */
const delegatesOf = (
  row: StepRow,
  inForce: ReadonlyArray<DelegationRow>,
  approvers: StepApprovers | undefined,
): ApprovalRequestStep["delegates"] =>
  inForce.flatMap((delegation) =>
    delegation.capability === row.approverCapability &&
    (approvers === undefined || approvers.members.includes(delegation.delegator))
      ? [
          {
            delegationId: delegation.id,
            delegator: delegation.delegator,
            delegate: delegation.delegate,
            validTo: delegation.validTo,
          },
        ]
      : [],
  )

const toStep = (
  row: StepRow,
  inForce: ReadonlyArray<DelegationRow>,
  approvers: StepApprovers | undefined,
): ApprovalRequestStep => ({
  stepNumber: row.stepNumber,
  approverCapability: row.approverCapability,
  scopeLegalEntityId: row.scopeLegalEntityId,
  status: row.status,
  decidedBy: row.decidedBy,
  onBehalfOf: row.onBehalfOf,
  decidedAt: instantOf(row.decidedAt),
  decisionReason: row.decisionReason,
  withinDays: row.withinDays,
  dueAt: instantOf(row.dueAt),
  delegates: row.status === "pending" ? delegatesOf(row, inForce, approvers) : [],
  resolver: row.resolver,
  approvers: approvers?.members ?? null,
  noApprover: approvers?.noApprover ?? false,
  agreement: row.agreement,
  agreements: row.agreements.map((agreement) => ({
    member: agreement.member,
    decidedBy: agreement.decidedBy,
    decidedAt: agreement.createdAt.toISOString(),
    reason: agreement.reason,
  })),
  awaiting: approvers?.awaiting ?? null,
})

const toRequest = (
  row: typeof approvalRequests.$inferSelect,
  steps: ReadonlyArray<ApprovalRequestStep>,
  questions: ApprovalRequest["questions"],
  takenBack: ApprovalRequest["takenBack"],
): ApprovalRequest => ({
  id: row.id,
  tenantId: row.tenantId,
  subjectType: row.subjectType,
  subjectId: row.subjectId,
  legalEntityId: row.legalEntityId,
  amount: normalize(row.amount),
  currency: row.currency,
  converted: conversionOf(row),
  measures: row.measures,
  reason: row.reason,
  status: row.status,
  requestedBy: row.requestedBy,
  contributors: row.contributors,
  decidedBy: row.decidedBy,
  decidedAt: row.decidedAt?.toISOString() ?? null,
  withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
  actedOnAt: instantOf(row.actedOnAt),
  steps,
  questions,
  takenBack,
})

type DecisionScope = Pick<
  Schema.Schema.Type<typeof DecideApprovalInput>,
  "principal" | "tenantId" | "requestId"
>

/** What the owner stated, as it is compared. */
const factsOf = (input: {
  readonly legalEntityId: string | null
  readonly amount: string
  readonly currency: string | null
  readonly measures?: MeasureValues | undefined
}) => ({
  legalEntityId: input.legalEntityId,
  amount: input.amount,
  currency: input.currency,
  measures: normalizeMeasures(input.measures ?? {}),
})

const countsForSubject = (request: ApprovalRequest): request is SubjectApproval =>
  request.status !== "withdrawn"

/** The decision of a step as it is stored. */
type StepDecision = Pick<
  typeof approvalRequestSteps.$inferInsert,
  "onBehalfOf" | "decisionReason"
> & {
  readonly status: "approved" | "rejected"
  readonly decidedBy: string
  readonly decidedAt: Date
}

/** A rejection ends a request; an approval ends it only at its last undecided step. */
const endsRequest = (
  status: "approved" | "rejected",
  steps: ReadonlyArray<StepRow>,
  decidedStep: number,
) =>
  status === "rejected" ||
  steps.every((step) => step.stepNumber === decidedStep || step.status === "approved")

export const makeApprovalService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const subjects = yield* ApprovalSubjects
  const resolvers = yield* ApprovalResolvers
  const deadlines = yield* ApprovalDeadlines
  const currencies = yield* ApprovalCurrencies
  const approvers = makeApprovers(database, authorization, resolvers)
  const reaching = reachingCommand(authorization)
  const questions = makeQuestions(database, authorization)
  const takenBack = makeTakeBack(database, authorization, questions)

  const { activeSteps, exceptionTeams, ...policies } = makePolicies(
    database,
    authorization,
    approvers,
    resolvers,
    subjects,
    currencies,
  )

  const today = Effect.gen(function* () {
    const clock = yield* Clock.Clock

    return new Date(clock.currentTimeMillisUnsafe()).toISOString().slice(0, 10)
  })

  /** The delegations in force on a day for these capabilities. */
  const inForce = (tenantId: string, capabilities: ReadonlyArray<string>, day: string) =>
    capabilities.length === 0
      ? Effect.succeed<ReadonlyArray<DelegationRow>>([])
      : database.query(
          (db) =>
            db
              .select()
              .from(approvalDelegations)
              .where(
                and(
                  eq(approvalDelegations.tenantId, tenantId),
                  inArray(approvalDelegations.capability, [...capabilities]),
                  isNull(approvalDelegations.revokedAt),
                  lte(approvalDelegations.validFrom, day),
                  gte(approvalDelegations.validTo, day),
                ),
              )
              .orderBy(asc(approvalDelegations.createdAt)),
          "approvals.delegation.in_force",
        )

  const agreementsOf = (tenantId: string, requestIds: ReadonlyArray<string>) =>
    database.query(
      (db) =>
        db
          .select()
          .from(approvalStepAgreements)
          .where(
            and(
              eq(approvalStepAgreements.tenantId, tenantId),
              inArray(approvalStepAgreements.requestId, [...requestIds]),
            ),
          )
          .orderBy(asc(approvalStepAgreements.createdAt), asc(approvalStepAgreements.member)),
      "approvals.request.agreements",
    )

  const stepsOf = Effect.fnUntraced(function* (
    tenantId: string,
    requestIds: ReadonlyArray<string>,
  ) {
    if (requestIds.length === 0) return []

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            ...getColumns(approvalRequestSteps),
            legalEntityId: approvalRequests.legalEntityId,
          })
          .from(approvalRequestSteps)
          .innerJoin(
            approvalRequests,
            and(
              eq(approvalRequests.tenantId, approvalRequestSteps.tenantId),
              eq(approvalRequests.id, approvalRequestSteps.requestId),
            ),
          )
          .where(
            and(
              eq(approvalRequestSteps.tenantId, tenantId),
              inArray(approvalRequestSteps.requestId, [...requestIds]),
            ),
          )
          .orderBy(asc(approvalRequestSteps.stepNumber)),
      "approvals.request.steps",
    )

    const agreements = rows.some((row) => row.agreement === "all")
      ? Map.groupBy(yield* agreementsOf(tenantId, requestIds), stepKey)
      : new Map<string, StepRow["agreements"]>()

    return rows.map((row): StepRow => ({ ...row, agreements: agreements.get(stepKey(row)) ?? [] }))
  })

  const withSteps = (rows: ReadonlyArray<typeof approvalRequests.$inferSelect>) =>
    Effect.gen(function* () {
      if (rows.length === 0) return []

      const steps = yield* stepsOf(
        rows[0]!.tenantId,
        rows.map((row) => row.id),
      )

      const asked = yield* questions.of(
        rows[0]!.tenantId,
        rows.map((row) => row.id),
      )

      const undone = yield* takenBack.of(
        rows[0]!.tenantId,
        rows.map((row) => row.id),
      )

      const named = yield* approvers.approversOf(steps)

      const delegations = yield* inForce(
        rows[0]!.tenantId,
        [...new Set(steps.map((step) => step.approverCapability))],
        yield* today,
      )

      const delegated = new Set(delegations.map((delegation) => delegation.capability))

      const holders = yield* approvers.holdersOf(
        rows[0]!.tenantId,
        steps.filter((step) => step.status === "pending" && delegated.has(step.approverCapability)),
      )

      /** A delegate decides only where the delegator could. */
      const usable = (step: StepRow) =>
        delegations.filter((delegation) => holders(step).has(delegation.delegator))

      return rows.map((row) =>
        toRequest(
          row,
          steps
            .filter((step) => step.requestId === row.id)
            .map((step) => toStep(step, usable(step), named.get(stepKey(step)))),
          asked.filter((question) => question.requestId === row.id).map(toQuestion),
          undone.filter((decision) => decision.requestId === row.id).map(toTakenBack),
        ),
      )
    })

  const loadForSubject = (tenantId: string, subjectType: string, subjectId: string) =>
    database
      .query(
        (db) =>
          db
            .select()
            .from(approvalRequests)
            .where(
              and(
                eq(approvalRequests.tenantId, tenantId),
                eq(approvalRequests.subjectType, subjectType),
                eq(approvalRequests.subjectId, subjectId),
                countsNow,
              ),
            ),
        "approvals.request.by_subject",
      )
      .pipe(
        Effect.flatMap(withSteps),
        Effect.map((requests) => requests.find(countsForSubject) ?? null),
      )

  const isRequired = Effect.fn("ApprovalService.isRequired")(function* (
    input: Schema.Codec.Encoded<typeof RequirementInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(RequirementInput)(input)

    const steps = tableOf(
      yield* activeSteps(decoded.tenantId, decoded.subjectType),
      decoded.legalEntityId,
    )

    return yield* (yield* makeValuation(currencies, decoded.tenantId)).isCovered(
      steps,
      factsOf(decoded),
    )
  })

  /** Stores the request unless the subject has one that counts. */
  const store = Effect.fn("ApprovalService.store")(function* (
    decoded: Schema.Schema.Type<typeof SubmitApprovalInput>,
  ) {
    yield* database.withTransaction(
      Effect.gen(function* () {
        // The steps that cover the amount are copied now, and the rate is kept, so a later policy or rate
        // leaves this request as it was.
        const table = tableOf(
          yield* activeSteps(decoded.tenantId, decoded.subjectType),
          decoded.legalEntityId,
        )

        const facts = factsOf(decoded)
        const valuation = yield* makeValuation(currencies, decoded.tenantId)
        const { value, covering } = yield* valuation.match(table, facts)

        const created = yield* database.query(
          (db) =>
            db
              .insert(approvalRequests)
              .values({
                tenantId: decoded.tenantId,
                subjectType: decoded.subjectType,
                subjectId: decoded.subjectId,
                legalEntityId: decoded.legalEntityId,
                amount: value.amount,
                currency: value.currency,
                documentAmount: value.converted?.amount ?? null,
                documentCurrency: value.converted?.currency ?? null,
                exchangeRate: value.converted?.rate ?? null,
                rateDate: value.converted?.rateDate ?? null,
                measures: facts.measures,
                reason: decoded.reason,
                requestedBy: decoded.principal.userAccountId,
                contributors: [...new Set(decoded.contributors)],
              })
              .onConflictDoNothing()
              .returning({ id: approvalRequests.id, createdAt: approvalRequests.createdAt }),
          "approvals.request.submit",
        )

        if (created[0] === undefined || covering.length === 0) return

        // Only the first step waits from now on; each later one is due once its turn comes (ADR-0218).
        const firstDue = yield* deadlines.dueAfter({
          tenantId: decoded.tenantId,
          legalEntityId: decoded.legalEntityId,
          from: created[0].createdAt,
          workingDays: covering[0]!.withinDays,
        })

        const steps = covering.map((step, index) => ({
          tenantId: decoded.tenantId,
          requestId: created[0]!.id,
          stepNumber: index + 1,
          approverCapability: step.approverCapability,
          scopeLegalEntityId: step.scopeLegalEntityId,
          resolver: step.resolver,
          agreement: step.agreement,
          withinDays: step.withinDays,
          dueAt: index === 0 ? firstDue : null,
          requestedBy: decoded.principal.userAccountId,
        }))

        yield* database.query(
          (db) => db.insert(approvalRequestSteps).values(steps),
          "approvals.request.steps.insert",
        )

        // Whom a resolver names is frozen now too; naming nobody never stops the submission.
        yield* approvers.freeze(steps, decoded.principal.userAccountId)
      }),
      "approvals.request.submit.atomic",
    )

    return yield* loadForSubject(decoded.tenantId, decoded.subjectType, decoded.subjectId)
  })

  const submit = Effect.fn("ApprovalService.submit")(function* (
    input: Schema.Codec.Encoded<typeof SubmitApprovalInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(SubmitApprovalInput)(input)
    let request = yield* store(decoded)

    // The request that stood in the way was withdrawn just now, so this one is stored next.
    while (request === null) request = yield* store(decoded)

    // A request made before requests named an entity stays with the tenant-wide approvers.
    if (
      request.legalEntityId !== null &&
      request.legalEntityId !== decoded.legalEntityId?.toLowerCase()
    ) {
      const { tenantId, subjectType, subjectId } = decoded

      return yield* Effect.fail(
        new ApprovalLegalEntityMismatch({ tenantId, subjectType, subjectId }),
      )
    }

    return request
  })

  const closeForSubject = makeSubjectClosing(database, questions)
  const supersedeForSubject = makeSubjectSuperseding(database, questions)
  const withdrawRow = makeWithdrawal(database, authorization, questions)

  const withdraw = (input: Schema.Codec.Encoded<typeof WithdrawApprovalInput>) =>
    asRequest(withdrawRow(input))

  /**
   * Who a decision counts as: the caller themself when they hold the step's capability in the
   * request's legal entity (ADR-0187), otherwise the delegator whose delegation in force lets them decide, as long as that delegator still holds it.
   * When a resolver named the approvers, the caller or that delegator has to be one of them.
   */
  const actingFor = Effect.fn("ApprovalService.actingFor")(function* (
    decoded: DecisionScope,
    step: StepRow,
    named: StepApprovers | undefined,
    day: string,
  ) {
    const { principal, tenantId } = decoded
    const legalEntityId = step.legalEntityId ?? undefined
    const capability = yield* Schema.decodeUnknownEffect(Capability)(step.approverCapability)
    const isNamed = (person: string) => named === undefined || named.members.includes(person)

    const denialOf = (person: Schema.Schema.Type<typeof DecideApprovalInput>["principal"]) =>
      authorization
        .authorize({
          principal: person,
          tenantId,
          capability,
          ...omitUndefined({ legalEntityId }),
        })
        .pipe(
          Effect.as<AuthorizationDenied | null>(null),
          Effect.catchTag("AuthorizationDenied", (denied) => Effect.succeed(denied)),
        )

    const denied = yield* denialOf(principal)

    if (denied === null && isNamed(principal.userAccountId)) return null

    const delegations = yield* database.query(
      (db) =>
        db
          .select()
          .from(approvalDelegations)
          .where(
            and(
              eq(approvalDelegations.tenantId, tenantId),
              eq(approvalDelegations.delegate, principal.userAccountId),
              eq(approvalDelegations.capability, step.approverCapability),
              isNull(approvalDelegations.revokedAt),
              lte(approvalDelegations.validFrom, day),
              gte(approvalDelegations.validTo, day),
            ),
          )
          .orderBy(asc(approvalDelegations.createdAt)),
      "approvals.delegation.for_delegate",
    )

    for (const { delegator } of delegations) {
      if (!isNamed(delegator)) continue

      const refused = yield* denialOf({ userAccountId: delegator, sessionId: "delegation" })

      if (refused === null) return delegator
    }

    return yield* Effect.fail(
      denied ?? new ApproverNotDesignated({ tenantId, requestId: decoded.requestId }),
    )
  })

  /** The refusal separation of duties and distinct approvers call for, if any. */
  const conflictOf = (
    row: typeof approvalRequests.$inferSelect,
    steps: ReadonlyArray<StepRow>,
    decider: string,
    onBehalfOf: string | null,
    tookPart: ReadonlyArray<string>,
  ) => {
    const scope = { tenantId: row.tenantId, requestId: row.id }
    const people = new Set([decider, ...(onBehalfOf === null ? [] : [onBehalfOf])])

    // Who asked or took part never decides, nor through a delegation, nor after withdrawing before.
    if ([row.requestedBy, ...tookPart].some((person) => people.has(person))) {
      return new SelfApprovalForbidden(scope)
    }

    // One person decides one step: not the same user, nor the person they acted for.
    return decidersOf(steps).some((person) => people.has(person))
      ? new DistinctApproverRequired(scope)
      : undefined
  }

  /** The request locked with its steps, and the step that is next to be decided (or the last). */
  const lockRequest = Effect.fn("ApprovalService.lockRequest")(function* (
    decoded: Schema.Schema.Type<typeof ResolveApproversInput>,
  ) {
    const row = (yield* database.query(
      (db) =>
        db
          .select()
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.tenantId, decoded.tenantId),
              eq(approvalRequests.id, decoded.requestId),
            ),
          )
          .for("update"),
      "approvals.request.lock",
    ))[0]

    if (row === undefined) {
      return yield* Effect.fail(
        new ApprovalRequestNotFound({
          tenantId: decoded.tenantId,
          requestId: decoded.requestId,
        }),
      )
    }

    const steps = yield* stepsOf(decoded.tenantId, [row.id])
    const current = steps.find((step) => step.status === "pending") ?? steps.at(-1)

    if (current === undefined) {
      return yield* Effect.fail(
        new ApprovalPolicyNotFound({
          tenantId: decoded.tenantId,
          subjectType: row.subjectType,
        }),
      )
    }

    return { row, steps, current }
  })

  /** Records that one of the people who must all agree did. */
  const agree = (step: StepRow, member: string, decision: StepDecision) =>
    database.query(
      (db) =>
        db.insert(approvalStepAgreements).values({
          tenantId: step.tenantId,
          requestId: step.requestId,
          stepNumber: step.stepNumber,
          member,
          decidedBy: decision.decidedBy,
          reason: decision.decisionReason,
          createdAt: decision.decidedAt,
        }),
      "approvals.request.step.agree",
    )

  /** The clock of a step starts when the one before it is approved (ADR-0218). */
  const startNextStep = Effect.fnUntraced(function* (
    row: typeof approvalRequests.$inferSelect,
    steps: ReadonlyArray<StepRow>,
    decidedStep: number,
    from: Date,
  ) {
    const next = steps.find((step) => step.status === "pending" && step.stepNumber !== decidedStep)

    if (next === undefined) return

    const dueAt = yield* deadlines.dueAfter({
      tenantId: row.tenantId,
      legalEntityId: row.legalEntityId,
      from,
      workingDays: next.withinDays,
    })

    yield* database.query(
      (db) =>
        db
          .update(approvalRequestSteps)
          .set({ dueAt })
          .where(
            and(
              eq(approvalRequestSteps.tenantId, row.tenantId),
              eq(approvalRequestSteps.requestId, row.id),
              eq(approvalRequestSteps.stepNumber, next.stepNumber),
            ),
          ),
      "approvals.request.step.start",
    )
  })

  /** Decides a step of a locked request, and with it the request when nothing else waits. */
  const closeStep = Effect.fnUntraced(function* (
    row: typeof approvalRequests.$inferSelect,
    steps: ReadonlyArray<StepRow>,
    stepNumber: number,
    decision: StepDecision,
  ) {
    const { status, decidedBy, decidedAt } = decision

    yield* database.query(
      (db) =>
        db
          .update(approvalRequestSteps)
          .set(decision)
          .where(
            and(
              eq(approvalRequestSteps.tenantId, row.tenantId),
              eq(approvalRequestSteps.requestId, row.id),
              eq(approvalRequestSteps.stepNumber, stepNumber),
            ),
          ),
      "approvals.request.step.decide",
    )

    yield* questions.close(row.tenantId, row.id, "decided")

    if (!endsRequest(status, steps, stepNumber)) {
      yield* startNextStep(row, steps, stepNumber, decidedAt)

      return row
    }

    const [decided] = yield* database.query(
      (db) =>
        db
          .update(approvalRequests)
          .set({ status, decidedBy, decidedAt })
          .where(eq(approvalRequests.id, row.id))
          .returning(),
      "approvals.request.decide",
    )

    return decided!
  })

  /** Closes the step, unless it is an agreement that others still have to join. */
  const recordDecision = Effect.fnUntraced(function* (
    row: typeof approvalRequests.$inferSelect,
    steps: ReadonlyArray<StepRow>,
    current: StepRow,
    named: StepApprovers | undefined,
    decision: StepDecision,
  ) {
    // One rejection ends the request, also where everyone must agree.
    if (decision.status === "approved" && current.agreement === "all") {
      const member = decision.onBehalfOf ?? decision.decidedBy
      yield* agree(current, member, decision)

      if (named?.awaiting?.some((person) => person !== member) === true) return row
    }

    return yield* closeStep(row, steps, current.stepNumber, decision)
  })

  /** The locked request, for somebody who can decide its current step now. */
  const lockForDecider = Effect.fnUntraced(function* (decoded: DecisionScope) {
    const { principal, tenantId, requestId } = decoded
    const { row, steps, current } = yield* lockRequest(decoded)
    const named = (yield* approvers.approversOf(steps)).get(stepKey(current))
    const onBehalfOf = yield* actingFor(decoded, current, named, yield* today)

    if (row.status !== "pending" || current.status !== "pending") {
      return yield* Effect.fail(
        new ApprovalAlreadyDecided({ tenantId, requestId, status: row.status }),
      )
    }

    const tookPart = (yield* approvers.participants(row.tenantId, [row.id])).get(row.id)
    const conflict = conflictOf(row, steps, principal.userAccountId, onBehalfOf, tookPart ?? [])

    if (conflict !== undefined) return yield* Effect.fail(conflict)

    return { row, steps, current, named, onBehalfOf }
  })

  const askQuestion = Effect.fn("ApprovalService.askQuestion")(function* (
    input: Schema.Codec.Encoded<typeof AskApprovalQuestionInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(AskApprovalQuestionInput)(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { row, current } = yield* lockForDecider(decoded)
        yield* questions.ask(current, decoded.principal.userAccountId, decoded.question)

        return (yield* withSteps([row]))[0]!
      }),
      "approvals.question.ask.atomic",
    )
  })

  const asRequest = <Failure>(
    ended: Effect.Effect<typeof approvalRequests.$inferSelect, Failure>,
  ) =>
    ended.pipe(
      Effect.flatMap((row) => withSteps([row])),
      Effect.map((requests) => requests[0]!),
    )

  const questionsToAnswer = Effect.fn("ApprovalService.questionsToAnswer")(function* (
    input: Schema.Codec.Encoded<typeof QuestionsToAnswerInput>,
  ) {
    const { principal, tenantId } = yield* Schema.decodeUnknownEffect(QuestionsToAnswerInput)(input)

    // Everybody reads the questions about their own requests, and nobody else's.
    return yield* withSteps(yield* questions.toAnswer(tenantId, principal.userAccountId))
  })

  const decide = Effect.fn("ApprovalService.decide")(function* (
    input: Schema.Codec.Encoded<typeof DecideApprovalInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(DecideApprovalInput)(input)

    if (decoded.decision === "reject" && decoded.reason === undefined) {
      const { tenantId, requestId } = decoded

      return yield* Effect.fail(new ApprovalReasonRequired({ tenantId, requestId }))
    }

    const decider = decoded.principal.userAccountId

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { row, steps, current, named, onBehalfOf } = yield* lockForDecider(decoded)
        yield* questions.requireNoneBy(row.tenantId, row.id, decider)

        const decided = yield* recordDecision(row, steps, current, named, {
          status: decoded.decision === "approve" ? "approved" : "rejected",
          decidedBy: decider,
          onBehalfOf,
          decidedAt: new Date(),
          decisionReason: decoded.reason ?? null,
        })

        return (yield* withSteps([decided]))[0]!
      }),
      "approvals.request.decide.atomic",
    )
  })

  const takeBackRow = takenBack.takeBack(lockRequest)

  const takeBackDecision = (input: Schema.Codec.Encoded<typeof TakeBackDecisionInput>) =>
    asRequest(takeBackRow(input))

  const resolveApprovers = Effect.fn("ApprovalService.resolveApprovers")(function* (
    input: Schema.Codec.Encoded<typeof ResolveApproversInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ResolveApproversInput)(input)
    const { principal, tenantId, requestId } = decoded

    yield* authorization.authorize({
      principal,
      tenantId,
      capability: ApprovalCapabilities.policyConfigure,
    })

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const { row, steps, current } = yield* lockRequest(decoded)

        if (row.status !== "pending") {
          return yield* Effect.fail(
            new ApprovalAlreadyDecided({ tenantId, requestId, status: row.status }),
          )
        }

        const named = yield* approvers.approversOf(steps)
        const stuck = steps.filter((step) => named.get(stepKey(step))?.noApprover === true)

        if (stuck.length === 0) {
          return yield* Effect.fail(new ApproversAlreadyResolved({ tenantId, requestId }))
        }

        yield* approvers.freeze(stuck, principal.userAccountId)

        // Those who agreed before may be all who are named now.
        const last = current.agreements.at(-1)

        const complete =
          last !== undefined &&
          (yield* approvers.approversOf(steps)).get(stepKey(current))?.awaiting?.length === 0

        return (yield* withSteps([
          complete
            ? yield* closeStep(row, steps, current.stepNumber, {
                status: "approved",
                decidedBy: last.decidedBy,
                onBehalfOf: last.member === last.decidedBy ? null : last.member,
                decidedAt: last.createdAt,
                decisionReason: last.reason,
              })
            : row,
        ]))[0]!
      }),
      "approvals.request.resolve.atomic",
    )
  })

  const list = Effect.fn("ApprovalService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListApprovalsInput>,
  ) {
    const { decoded, within } = yield* reaching(
      ListApprovalsInput,
      ApprovalCapabilities.requestRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.tenantId, decoded.tenantId),
              within(approvalRequests.legalEntityId),
              ...(decoded.status === undefined
                ? []
                : [eq(approvalRequests.status, decoded.status)]),
            ),
          )
          .orderBy(desc(approvalRequests.createdAt), desc(approvalRequests.id))
          .limit(decoded.limit ?? 100),
      "approvals.request.list",
    )

    return yield* withSteps(rows)
  })

  const listWaiting = makeWaiting(database, authorization, approvers, {
    stepsOf,
    activeSteps,
    exceptionTeams,
    inForce,
    today,
    questionsOf: questions.of,
  })

  const personDay = makePersonDay(database, authorization, approvers, {
    today,
    stepsOf,
    withSteps,
    questionsOf: questions.of,
    refuses: (...decision) => conflictOf(...decision) !== undefined,
    canTakeBack: (...decision) => ownDecision(...decision)?.used === false,
  })

  const getForSubject = Effect.fn("ApprovalService.getForSubject")(function* (
    input: Schema.Codec.Encoded<typeof SubjectInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(SubjectInput)(input)

    return yield* loadForSubject(decoded.tenantId, decoded.subjectType, decoded.subjectId)
  })

  const findSubjects = Effect.fn("ApprovalService.findSubjects")(function* (
    input: Schema.Codec.Encoded<typeof RequestSubjectsInput>,
  ) {
    const { decoded, within } = yield* reaching(
      RequestSubjectsInput,
      ApprovalCapabilities.requestRead,
    )(input)

    if (decoded.requestIds.length === 0) return []

    return yield* database.query(
      (db) =>
        db
          .select({
            requestId: approvalRequests.id,
            subjectType: approvalRequests.subjectType,
            subjectId: approvalRequests.subjectId,
          })
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.tenantId, decoded.tenantId),
              within(approvalRequests.legalEntityId),
              inArray(approvalRequests.id, [...decoded.requestIds]),
            ),
          ),
      "approvals.request.subjects",
    )
  })

  const createDelegation = Effect.fn("ApprovalService.createDelegation")(function* (
    input: Schema.Codec.Encoded<typeof CreateDelegationInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(CreateDelegationInput)(input)
    const delegator = decoded.principal.userAccountId

    // A delegator can only hand over what they hold themselves, so a delegate cannot pass it on.
    // Holding it for one legal entity is enough: a decision checks the delegator in the request's.
    yield* authorization.legalEntityReach({
      principal: decoded.principal,
      tenantId: decoded.tenantId,
      capability: yield* Schema.decodeUnknownEffect(Capability)(decoded.capability),
    })

    const refuse = (reason: string) =>
      Effect.fail(new DelegationInvalid({ tenantId: decoded.tenantId, reason }))

    if (decoded.delegate === delegator) return yield* refuse("a delegation to oneself")

    if (decoded.validTo < decoded.validFrom) return yield* refuse("the dates run backwards")

    const members = yield* authorization.listMembers({
      tenantId: decoded.tenantId,
      status: "active",
      userAccountIds: [decoded.delegate],
    })

    if (members.length === 0) return yield* refuse("the delegate is not an active member")

    const created = yield* database.query(
      (db) =>
        db
          .insert(approvalDelegations)
          .values({
            tenantId: decoded.tenantId,
            delegator,
            delegate: decoded.delegate,
            capability: decoded.capability,
            validFrom: decoded.validFrom,
            validTo: decoded.validTo,
            reason: decoded.reason,
          })
          .returning(),
      "approvals.delegation.create",
    )

    return toDelegation(created[0]!)
  })

  const revokeDelegation = Effect.fn("ApprovalService.revokeDelegation")(function* (
    input: Schema.Codec.Encoded<typeof RevokeDelegationInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(RevokeDelegationInput)(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const row = (yield* database.query(
          (db) =>
            db
              .select()
              .from(approvalDelegations)
              .where(
                and(
                  eq(approvalDelegations.tenantId, decoded.tenantId),
                  eq(approvalDelegations.id, decoded.delegationId),
                ),
              )
              .for("update"),
          "approvals.delegation.lock",
        ))[0]

        if (row === undefined) {
          return yield* Effect.fail(
            new DelegationNotFound({
              tenantId: decoded.tenantId,
              delegationId: decoded.delegationId,
            }),
          )
        }

        // The delegator revokes their own; anyone else needs the revoke capability.
        if (row.delegator !== decoded.principal.userAccountId) {
          yield* authorization.authorize({
            principal: decoded.principal,
            tenantId: decoded.tenantId,
            capability: ApprovalCapabilities.delegationRevoke,
          })
        }

        if (row.revokedAt !== null) {
          return yield* Effect.fail(
            new DelegationAlreadyRevoked({
              tenantId: decoded.tenantId,
              delegationId: decoded.delegationId,
            }),
          )
        }

        const revoked = yield* database.query(
          (db) =>
            db
              .update(approvalDelegations)
              .set({ revokedAt: new Date(), revokedBy: decoded.principal.userAccountId })
              .where(eq(approvalDelegations.id, row.id))
              .returning(),
          "approvals.delegation.revoke",
        )

        return toDelegation(revoked[0]!)
      }),
      "approvals.delegation.revoke.atomic",
    )
  })

  const listDelegations = Effect.fn("ApprovalService.listDelegations")(function* (
    input: Schema.Codec.Encoded<typeof ListDelegationsInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(ListDelegationsInput)(input)
    const me = decoded.principal.userAccountId

    if (decoded.scope === "all") {
      yield* authorization.authorize({
        principal: decoded.principal,
        tenantId: decoded.tenantId,
        capability: ApprovalCapabilities.requestRead,
      })
    }

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(approvalDelegations)
          .where(
            and(
              eq(approvalDelegations.tenantId, decoded.tenantId),
              decoded.scope === "all"
                ? undefined
                : or(eq(approvalDelegations.delegator, me), eq(approvalDelegations.delegate, me)),
            ),
          )
          .orderBy(desc(approvalDelegations.createdAt), desc(approvalDelegations.id))
          .limit(200),
      "approvals.delegation.list",
    )

    return rows.map(toDelegation)
  })

  return {
    ...policies,
    resolveApprovers,
    isRequired,
    submit,
    withdraw,
    closeForSubject,
    supersedeForSubject,
    askQuestion,
    answerQuestion: (input) => asRequest(questions.answer(input)),
    takeBackQuestion: (input) => asRequest(questions.takeBack(input)),
    questionsToAnswer,
    decide,
    takeBackDecision,
    useDecision: (input) =>
      Schema.decodeUnknownEffect(UseDecisionInput)(input).pipe(
        Effect.flatMap(({ tenantId, requestId }) =>
          useDecision(database, tenantId, requestId, ["approved"]),
        ),
      ),
    list,
    personDay,
    getForSubject,
    listWaiting,
    findSubjects,
    createDelegation,
    revokeDelegation,
    listDelegations,
  } satisfies ApprovalService
})

export const ApprovalsLive = Layer.effect(ApprovalService, makeApprovalService)
