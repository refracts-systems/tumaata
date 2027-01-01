import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  InstantString,
} from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import { type AuthorizationDenied, RuleChangeNote } from "../../authorization/mod.ts"
import { ApprovalMeasure, MeasureTest, MeasureValues } from "./measures.ts"
import type {
  ApprovalAlreadyDecided,
  ApprovalDecisionUsed,
  ApprovalTakeBackForbidden,
  ApprovalDraftNotFound,
  ApprovalReasonRequired,
  ApprovalSimulationRequired,
  ApprovalWithdrawalForbidden,
  ApprovalQuestionClosed,
  ApprovalQuestionForbidden,
  ApprovalQuestionNotFound,
  ApprovalQuestionOpen,
  ApproverNotDesignated,
  ApproversAlreadyResolved,
  ApprovalPolicyInvalid,
  ApprovalPolicyNotFound,
  ApprovalRequestNotFound,
  DelegationAlreadyRevoked,
  ApprovalLegalEntityMismatch,
  ApprovalRateMissing,
  DelegationInvalid,
  DelegationNotFound,
  DistinctApproverRequired,
  SelfApprovalForbidden,
} from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())

/** A dotted subject type owned by the caller, such as `procurement.purchase_order`. */
export const SubjectType = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_.]*$/))
const ScopedInput = { principal: Principal, tenantId: Uuid }

const Currency = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/))

export const ApprovalStatus = Schema.Literals(["pending", "approved", "rejected", "withdrawn"])

const CapabilityId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,2}$/),
)

/** Whether one person decides a step, or everyone its resolver names must agree (ADR-0195). */
export const ApprovalAgreement = Schema.Literals(["one", "all"])

/** The working days a step has when its policy names none (ADR-0129). */
export const defaultStepDays = 2

/** How long a step may wait, in working days of the document's legal entity (ADR-0218). */
const StepDays = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 }))

/**
 * One step of a policy (ADR-0128): requests it covers need a holder of the capability in the
 * document's legal entity. It covers amounts above `above` and up to `upTo`, or any amount when
 * `above` is null, for which every one of `tests` holds (ADR-0195). A step that names an entity itself
 * is refused, so `scopeLegalEntityId` is always null.
 */
export const ApprovalPolicyStep = Schema.Struct({
  stepNumber: Schema.Int,
  /**
   * What `above` and `upTo` are in; null for a step without limits. Also null where no currency was known
   * when they were set, and then they are in the base currency of the document's legal entity (ADR-0302).
   */
  currency: Schema.NullOr(Currency).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  above: Schema.NullOr(FinancialMajorAmount),
  upTo: Schema.NullOr(FinancialMajorAmount),
  // A draft stored before ADR-0195 has none.
  tests: Schema.Array(MeasureTest).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  approverCapability: Schema.String,
  scopeLegalEntityId: Schema.NullOr(Uuid),
  /** Narrows who may decide the step to the resolver's answer; null leaves every holder. */
  resolver: Schema.NullOr(Schema.String),
  // A draft stored before this choice existed has none.
  agreement: ApprovalAgreement.pipe(Schema.withDecodingDefaultKey(Effect.succeed("one" as const))),
  withinDays: StepDays.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultStepDays))),
})

export type ApprovalPolicyStep = Schema.Schema.Type<typeof ApprovalPolicyStep>

/** What one step of a draft would have done with the requests that reach it. */
export const SimulatedStep = Schema.Struct({
  stepNumber: Schema.Int,
  requests: Schema.Int,
  /** How many of them nobody could have decided. */
  withoutApprover: Schema.Int,
  /** How many each member could have decided, most first. */
  approvers: Schema.Array(Schema.Struct({ userAccountId: Schema.String, requests: Schema.Int })),
})

export type SimulatedStep = Schema.Schema.Type<typeof SimulatedStep>

/** A draft replayed against the tenant's own requests of the last 90 days. */
export const PolicySimulation = Schema.Struct({
  id: Uuid,
  draftId: Uuid,
  requests: Schema.Int,
  steps: Schema.Array(SimulatedStep),
  simulatedBy: Schema.String,
  simulatedAt: InstantString,
})

export type PolicySimulation = Schema.Schema.Type<typeof PolicySimulation>

/** A version with a resolver that is not used yet; `simulation` is its latest. */
export const ApprovalPolicyDraft = Schema.Struct({
  id: Uuid,
  steps: Schema.Array(ApprovalPolicyStep),
  /** Kept with the change when it is activated; null for a draft older than ADR-0277. */
  reason: Schema.NullOr(Schema.String),
  reference: Schema.NullOr(Schema.String),
  createdBy: Schema.String,
  createdAt: InstantString,
  simulation: Schema.NullOr(PolicySimulation),
})

export type ApprovalPolicyDraft = Schema.Schema.Type<typeof ApprovalPolicyDraft>

/** The own table of one legal entity, which counts for its documents instead of the general one (ADR-0302). */
export const EntityApprovalPolicy = Schema.Struct({
  legalEntityId: Uuid,
  /** Empty while only a draft exists; the entity follows the general table until that is activated. */
  steps: Schema.Array(ApprovalPolicyStep),
  draft: Schema.NullOr(ApprovalPolicyDraft),
})

export type EntityApprovalPolicy = Schema.Schema.Type<typeof EntityApprovalPolicy>

/** `steps` are in use, for every legal entity without an own table; `draft` changes nothing until it is activated. */
export const ApprovalPolicy = Schema.Struct({
  tenantId: Uuid,
  subjectType: SubjectType,
  /** What a step may test beside the amount. */
  measures: Schema.Array(ApprovalMeasure),
  steps: Schema.Array(ApprovalPolicyStep),
  draft: Schema.NullOr(ApprovalPolicyDraft),
  entityPolicies: Schema.Array(EntityApprovalPolicy),
  /** The team that is also told when nobody can decide a step. */
  exceptionTeamId: Schema.NullOr(Uuid),
})

export type ApprovalPolicy = Schema.Schema.Type<typeof ApprovalPolicy>

/** A person who could decide a step for someone who holds its capability, and until when. */
export const ApprovalDelegate = Schema.Struct({
  delegationId: Uuid,
  delegator: Schema.String,
  delegate: Schema.String,
  validTo: CalendarDate,
})

/** One person's agreement, given by themselves or by their delegate. */
export const StepAgreement = Schema.Struct({
  member: Schema.String,
  decidedBy: Schema.String,
  decidedAt: InstantString,
  reason: Schema.NullOr(Schema.String),
})

/**
 * A step of a request and why it is shown: the capability and scope that decide it, who decided it
 * (and for whom), and the delegations in force that let someone else decide it. `delegates` is
 * advice for display; deciding checks authority again.
 */
export const ApprovalRequestStep = Schema.Struct({
  stepNumber: Schema.Int,
  approverCapability: Schema.String,
  scopeLegalEntityId: Schema.NullOr(Uuid),
  /** `withdrawn` when the request was withdrawn before this step was decided. */
  status: ApprovalStatus,
  decidedBy: Schema.NullOr(Schema.String),
  onBehalfOf: Schema.NullOr(Schema.String),
  decidedAt: Schema.NullOr(InstantString),
  /** What the person who decided wrote with the decision, or null. */
  decisionReason: Schema.NullOr(Schema.String),
  withinDays: Schema.Int,
  /** Until when it may wait; null until the steps before it are approved. It keeps this once decided. */
  dueAt: Schema.NullOr(InstantString),
  delegates: Schema.Array(ApprovalDelegate),
  /** The resolver that narrowed the step, and whom it named; both null when every holder decides. */
  resolver: Schema.NullOr(Schema.String),
  approvers: Schema.NullOr(Schema.Array(Schema.String)),
  /**
   * The step waits, but nobody the resolver named can decide it, or one of those who must agree
   * cannot: "no approver resolved".
   */
  noApprover: Schema.Boolean,
  agreement: ApprovalAgreement,
  /** Who agreed so far where everyone must; a rejection is in `decidedBy` alone. */
  agreements: Schema.Array(StepAgreement),
  /** Who still has to agree, or null when one decision is enough. */
  awaiting: Schema.NullOr(Schema.Array(Schema.String)),
})

export type ApprovalRequestStep = Schema.Schema.Type<typeof ApprovalRequestStep>

/** A decision that its approver took back before anything used it (ADR-0276). */
export const TakenBackDecision = Schema.Struct({
  stepNumber: Schema.Int,
  decision: Schema.Literals(["approved", "rejected"]),
  decidedBy: Schema.String,
  onBehalfOf: Schema.NullOr(Schema.String),
  decidedAt: InstantString,
  decisionReason: Schema.NullOr(Schema.String),
  takenBackAt: InstantString,
})

export type TakenBackDecision = Schema.Schema.Type<typeof TakenBackDecision>

/** What somebody who can decide a step asked the requester, and how it ended (ADR-0257). */
export const ApprovalQuestion = Schema.Struct({
  id: Uuid,
  stepNumber: Schema.Int,
  askedBy: Schema.String,
  askedAt: InstantString,
  question: Schema.String,
  /** By the requester; null while it is open and when it ended without one. */
  answer: Schema.NullOr(Schema.String),
  answeredAt: Schema.NullOr(InstantString),
  closedAs: Schema.NullOr(Schema.Literals(["taken_back", "decided", "withdrawn", "reopened"])),
  closedAt: Schema.NullOr(InstantString),
})

export type ApprovalQuestion = Schema.Schema.Type<typeof ApprovalQuestion>

export const ApprovalRequest = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  subjectType: SubjectType,
  subjectId: Uuid,
  /** The entity of the document, where an approver must hold the capability; null for none. */
  legalEntityId: Schema.NullOr(Uuid),
  /** In the currency of the limits, which decided its steps. */
  amount: FinancialMajorAmount,
  /** Of `amount`; null where neither the document nor its legal entity named one. */
  currency: Schema.NullOr(Currency),
  /** What the document says when that is another currency, and the rate it was submitted with (ADR-0302). */
  converted: Schema.NullOr(
    Schema.Struct({
      amount: FinancialMajorAmount,
      currency: Currency,
      rate: Schema.String,
      rateDate: CalendarDate,
    }),
  ),
  /** The other measures as they were submitted; the approval stands for exactly these. */
  measures: MeasureValues,
  reason: Schema.String,
  status: ApprovalStatus,
  requestedBy: Schema.String,
  /** Who else took part, as the owner named them; like the requester, they decide nothing. */
  contributors: Schema.Array(Schema.String),
  decidedBy: Schema.NullOr(Schema.String),
  decidedAt: Schema.NullOr(InstantString),
  /** When the requester took it back, or null. */
  withdrawnAt: Schema.NullOr(InstantString),
  /** When the document first used the decision, after which nobody takes it back; null until then. */
  actedOnAt: Schema.NullOr(InstantString),
  steps: Schema.Array(ApprovalRequestStep),
  /** The oldest first; at most one is open, and only while the request is pending. */
  questions: Schema.Array(ApprovalQuestion),
  /** The oldest first; they no longer count, and the step was decided again or waits. */
  takenBack: Schema.Array(TakenBackDecision),
})

export type ApprovalRequest = Schema.Schema.Type<typeof ApprovalRequest>

/** The request that counts for a subject: never one that was withdrawn. */
export type SubjectApproval = ApprovalRequest & {
  readonly status: "pending" | "approved" | "rejected"
}

/** A subject type whose owner asks for approval, and what it states beside the amount. */
export type ApprovalSubject = {
  readonly subjectType: string
  readonly measures: ReadonlyArray<ApprovalMeasure>
}

/**
 * The subject types whose owners ask for approval. The composition root provides them, because this
 * module does not know its callers. Without them any well-formed type and measure is accepted.
 */
export const ApprovalSubjects = Context.Reference<ReadonlyArray<ApprovalSubject> | null>(
  "tumaata/ApprovalSubjects",
  { defaultValue: () => null },
)

/**
 * Answers, for one request, which members may decide a step (ADR-0174). It narrows and never grants:
 * a member it names still needs the step's capability. The composition root provides the list.
 */
export type ApprovalResolver = {
  readonly name: string
  readonly resolve: (request: {
    readonly tenantId: string
    readonly requestedBy: string
  }) => Effect.Effect<ReadonlyArray<string>, DatabaseFailure>
}

export const ApprovalResolvers = Context.Reference<ReadonlyArray<ApprovalResolver>>(
  "tumaata/ApprovalResolvers",
  { defaultValue: () => [] },
)

/**
 * When a step is due that began to wait at `from`. The composition root answers with the working hours of
 * the legal entity, or of nobody in particular for null; without it every day counts.
 */
export type ApprovalDeadlines = {
  readonly dueAfter: (step: {
    readonly tenantId: string
    readonly legalEntityId: string | null
    readonly from: Date
    readonly workingDays: number
  }) => Effect.Effect<Date, DatabaseFailure | Schema.SchemaError>
}

export const ApprovalDeadlines = Context.Reference<ApprovalDeadlines>("tumaata/ApprovalDeadlines", {
  defaultValue: () => ({
    dueAfter: ({ from, workingDays }) =>
      Effect.succeed(new Date(from.getTime() + workingDays * 86_400_000)),
  }),
})

/** A registered resolver by its name, or `team:<id>` for the active members of a team. */
const ResolverName = Schema.String.check(
  Schema.isPattern(/^(?:[a-z][a-z0-9_]*|team:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/),
)

export const PolicyStepInput = Schema.Struct({
  /** Left out, the step covers every amount. */
  above: Schema.optionalKey(FinancialMajorAmount),
  upTo: Schema.optionalKey(FinancialMajorAmount),
  tests: Schema.optionalKey(Schema.Array(MeasureTest).check(Schema.isMaxLength(10))),
  approverCapability: CapabilityId,
  scopeLegalEntityId: Schema.optionalKey(Uuid),
  resolver: Schema.optionalKey(ResolverName),
  /** `all` needs a resolver, because every holder of a capability is not a fixed list. */
  agreement: Schema.optionalKey(ApprovalAgreement),
  /** The working days it may wait before the people who can decide it are told; two when left out. */
  withinDays: Schema.optionalKey(StepDays),
})

/** Which table a change is about, and what its limits are in (ADR-0302). */
export const PolicyTableInput = {
  /** The entity that gets its own table; left out, the general one changes. */
  legalEntityId: Schema.optionalKey(Uuid),
  /**
   * Left out, it is the base currency of the entity, or for the general table the one that all entities
   * share. Entities with different ones need it stated.
   */
  currency: Schema.optionalKey(Currency),
}

/**
 * The steps of a policy, in order; or the older single `threshold` and `approverCapability`, which
 * is one step above the threshold. Exactly one of the two forms is given.
 */
export const ConfigurePolicyInput = Schema.Struct({
  ...ScopedInput,
  ...RuleChangeNote,
  subjectType: SubjectType,
  ...PolicyTableInput,
  steps: Schema.optionalKey(Schema.Array(PolicyStepInput).check(Schema.isMaxLength(10))),
  threshold: Schema.optionalKey(FinancialMajorAmount),
  approverCapability: Schema.optionalKey(CapabilityId),
}).check(
  Schema.makeFilter(
    (input) =>
      input.steps === undefined
        ? input.threshold !== undefined && input.approverCapability !== undefined
        : input.threshold === undefined && input.approverCapability === undefined,
    { expected: "either steps, or a threshold with an approver capability" },
  ),
)

export const ListPoliciesInput = Schema.Struct(ScopedInput)

/** Names the team that also receives a policy's exceptions, or none with null. */
export const SetExceptionTeamInput = Schema.Struct({
  ...ScopedInput,
  ...RuleChangeNote,
  subjectType: SubjectType,
  teamId: Schema.NullOr(Uuid),
})

/** Takes the own table of an entity away, with its draft, so that it follows the general one again. */
export const FollowGeneralPolicyInput = Schema.Struct({
  ...ScopedInput,
  ...RuleChangeNote,
  subjectType: SubjectType,
  legalEntityId: Uuid,
})

export const PolicyDraftInput = Schema.Struct({ ...ScopedInput, draftId: Uuid })

export const ResolveApproversInput = Schema.Struct({ ...ScopedInput, requestId: Uuid })

export const WithdrawApprovalInput = Schema.Struct({ ...ScopedInput, requestId: Uuid })

export const TakeBackDecisionInput = Schema.Struct({ ...ScopedInput, requestId: Uuid })

export const UseDecisionInput = Schema.Struct({ ...ScopedInput, requestId: Uuid })

export const Delegation = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  delegator: Schema.String,
  delegate: Schema.String,
  capability: Schema.String,
  validFrom: CalendarDate,
  validTo: CalendarDate,
  reason: Schema.String,
  createdAt: InstantString,
  revokedAt: Schema.NullOr(InstantString),
  revokedBy: Schema.NullOr(Schema.String),
})

export type Delegation = Schema.Schema.Type<typeof Delegation>

/** The caller hands one capability they hold to another user for a range of days (UTC, inclusive). */
export const CreateDelegationInput = Schema.Struct({
  ...ScopedInput,
  delegate: Schema.String.check(Schema.isPattern(/\S/)),
  capability: CapabilityId,
  validFrom: CalendarDate,
  validTo: CalendarDate,
  reason: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
})

export const RevokeDelegationInput = Schema.Struct({ ...ScopedInput, delegationId: Uuid })

export const ListDelegationsInput = Schema.Struct({
  ...ScopedInput,
  /** `mine` lists those the caller gave or received; `all` needs the request-read capability. */
  scope: Schema.optionalKey(Schema.Literals(["mine", "all"])),
})

/** What an owner says about its document. The currency is asked for, so that no owner forgets it. */
const StatedAmount = {
  amount: FinancialMajorAmount,
  /** Null only for a document that is always in the base currency of its legal entity, or has no amount. */
  currency: Schema.NullOr(Currency),
  measures: Schema.optionalKey(MeasureValues),
}

export const SubmitApprovalInput = Schema.Struct({
  ...ScopedInput,
  subjectType: SubjectType,
  subjectId: Uuid,
  /** The stored entity of the document; null when it has none, which needs a tenant-wide approver. */
  legalEntityId: Schema.NullOr(Uuid),
  ...StatedAmount,
  /** People who worked on the document beside the requester, such as who made it. */
  contributors: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(50))),
  reason: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
})

export const DecisionReason = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(500))

export const DecideApprovalInput = Schema.Struct({
  ...ScopedInput,
  requestId: Uuid,
  decision: Schema.Literals(["approve", "reject"]),
  reason: Schema.optionalKey(DecisionReason),
})

export const QuestionText = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(1000))

export const AskApprovalQuestionInput = Schema.Struct({
  ...ScopedInput,
  requestId: Uuid,
  question: QuestionText,
})

export const TakeBackApprovalQuestionInput = Schema.Struct({ ...ScopedInput, questionId: Uuid })

export const AnswerApprovalQuestionInput = Schema.Struct({
  ...TakeBackApprovalQuestionInput.fields,
  answer: QuestionText,
})

export const QuestionsToAnswerInput = Schema.Struct(ScopedInput)

export const ListApprovalsInput = Schema.Struct({
  ...ScopedInput,
  status: Schema.optionalKey(ApprovalStatus),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const WaitingInput = Schema.Struct({
  ...ScopedInput,
  /** Requests whose current step was due before this instant. */
  dueBefore: InstantString,
  /** Only the requests of this entity and, for a tenant-wide reader, those without one. */
  legalEntityId: Schema.optionalKey(Uuid),
})

/**
 * A pending request whose current step is late; `candidates` may decide it now. `reachesLastStep` when its amount is in the policy's
 * last step, `noApprover` when a resolver named nobody who can decide it.
 */
export const WaitingApproval = Schema.Struct({
  requestId: Uuid,
  subjectType: SubjectType,
  subjectId: Uuid,
  amount: FinancialMajorAmount,
  requestedAt: InstantString,
  requestedBy: Schema.String,
  /** Whether the step also waits for an answer of the requester (ADR-0257). */
  waitsForAnswer: Schema.Boolean,
  stepNumber: Schema.Int,
  dueAt: Schema.NullOr(InstantString),
  candidates: Schema.Array(Schema.String),
  reachesLastStep: Schema.Boolean,
  noApprover: Schema.Boolean,
  /** The active members of the policy's exception team; empty unless `noApprover`. */
  exceptionTeam: Schema.Array(Schema.String),
})

export type WaitingApproval = Schema.Schema.Type<typeof WaitingApproval>

export const PersonDayInput = Schema.Struct({
  ...ScopedInput,
  date: CalendarDate,
  /** The time zone the day is meant in, normally the tenant's. */
  timeZone: Schema.String,
})

/**
 * The caller's approvals of one day (ADR-0161): the steps they decided on that date, latest first,
 * and what waits for their decision now, oldest first. It is a view, and it closes nothing.
 */
export const PersonDay = Schema.Struct({
  date: CalendarDate,
  decided: Schema.Array(
    Schema.Struct({
      stepNumber: Schema.Int,
      request: ApprovalRequest,
      /** Whether nothing used the decision yet, so that the caller may take it back (ADR-0276). */
      canTakeBack: Schema.Boolean,
    }),
  ),
  /** Without those that wait for an answer to the caller's own question. */
  waiting: Schema.Array(ApprovalRequest),
  /** The requests the caller could decide, and asked a question about that is not answered yet. */
  waitingForAnswer: Schema.Array(ApprovalRequest),
  /** Whether more waits than the requests returned. */
  moreWaiting: Schema.Boolean,
})

export type PersonDay = Schema.Schema.Type<typeof PersonDay>

export const RequestSubjectsInput = Schema.Struct({
  ...ScopedInput,
  requestIds: Schema.Array(Uuid).check(Schema.isMaxLength(100)),
})

/** What a request is about. */
export const RequestSubject = Schema.Struct({
  requestId: Uuid,
  subjectType: SubjectType,
  subjectId: Uuid,
})

export type RequestSubject = Schema.Schema.Type<typeof RequestSubject>

export const SubjectInput = Schema.Struct({
  ...ScopedInput,
  subjectType: SubjectType,
  subjectId: Uuid,
})

export const RequirementInput = Schema.Struct({
  ...ScopedInput,
  subjectType: SubjectType,
  /** The stored entity of the document, whose own table counts when it has one. */
  legalEntityId: Schema.NullOr(Uuid),
  ...StatedAmount,
})

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type QuestionFailure =
  | ApprovalQuestionNotFound
  | ApprovalQuestionForbidden
  | ApprovalQuestionClosed
  | CommonFailure

/**
 * Threshold approvals with separation of duties (ADR-0103). Owners ask whether an amount needs
 * approval, submit a request for a subject, and check the decision before acting on it.
 */
export interface ApprovalService {
  /**
   * Steps without a resolver are used at once and replace an open draft. Steps with one become a new
   * draft, and the policy in use stays as it is.
   */
  readonly configurePolicy: (
    input: Schema.Codec.Encoded<typeof ConfigurePolicyInput>,
  ) => Effect.Effect<ApprovalPolicy, ApprovalPolicyInvalid | CommonFailure>
  /**
   * The policy of every subject type, by name; one without steps needs no approval. Needs the
   * policy-read capability.
   */
  readonly listPolicies: (
    input: Schema.Codec.Encoded<typeof ListPoliciesInput>,
  ) => Effect.Effect<ReadonlyArray<ApprovalPolicy>, CommonFailure>
  /** The names a step may use as its resolver, beside `team:<id>`. Needs the policy-read capability. */
  readonly listResolvers: (
    input: Schema.Codec.Encoded<typeof ListPoliciesInput>,
  ) => Effect.Effect<ReadonlyArray<string>, CommonFailure>
  /** Replays the open draft and keeps the result. Needs the policy-configure capability. */
  readonly simulatePolicy: (
    input: Schema.Codec.Encoded<typeof PolicyDraftInput>,
  ) => Effect.Effect<PolicySimulation, ApprovalDraftNotFound | ApprovalRateMissing | CommonFailure>
  /** Gives an entity the general table again. Needs the policy-configure capability. */
  readonly followGeneralPolicy: (
    input: Schema.Codec.Encoded<typeof FollowGeneralPolicyInput>,
  ) => Effect.Effect<ApprovalPolicy, CommonFailure>
  /** Takes effect at once: it changes who hears of an exception, never who decides. */
  readonly setExceptionTeam: (
    input: Schema.Codec.Encoded<typeof SetExceptionTeamInput>,
  ) => Effect.Effect<ApprovalPolicy, ApprovalPolicyInvalid | CommonFailure>
  /** Puts the open draft into use; refused until that draft was simulated. */
  readonly activatePolicy: (
    input: Schema.Codec.Encoded<typeof PolicyDraftInput>,
  ) => Effect.Effect<
    ApprovalPolicy,
    ApprovalDraftNotFound | ApprovalPolicyInvalid | ApprovalSimulationRequired | CommonFailure
  >
  /**
   * Asks the resolver again for the waiting steps that nobody can decide, after the cause is fixed.
   * Refused while someone can, so a request never moves to another approver. Where everyone must
   * agree, agreements already given stay, and they complete the step when nobody else is named. Needs the
   * policy-configure capability.
   */
  readonly resolveApprovers: (
    input: Schema.Codec.Encoded<typeof ResolveApproversInput>,
  ) => Effect.Effect<
    ApprovalRequest,
    | ApprovalRequestNotFound
    | ApprovalPolicyNotFound
    | ApprovalAlreadyDecided
    | ApproversAlreadyResolved
    | CommonFailure
  >
  /** True when a step of the policy covers the amount and the measures. */
  readonly isRequired: (
    input: Schema.Codec.Encoded<typeof RequirementInput>,
  ) => Effect.Effect<boolean, ApprovalRateMissing | CommonFailure>
  /** Submits a request, or returns the one that counts for the subject; a withdrawn one does not. */
  readonly submit: (
    input: Schema.Codec.Encoded<typeof SubmitApprovalInput>,
  ) => Effect.Effect<
    SubjectApproval,
    ApprovalLegalEntityMismatch | ApprovalRateMissing | CommonFailure
  >
  /**
   * Takes back a pending request, by the person who asked. Its steps and decisions stay as history,
   * and the subject's owner may submit again, from the first step and with the amount and approvers
   * of that moment.
   */
  readonly withdraw: (
    input: Schema.Codec.Encoded<typeof WithdrawApprovalInput>,
  ) => Effect.Effect<
    ApprovalRequest,
    ApprovalRequestNotFound | ApprovalAlreadyDecided | ApprovalWithdrawalForbidden | CommonFailure
  >
  readonly decide: (
    input: Schema.Codec.Encoded<typeof DecideApprovalInput>,
  ) => Effect.Effect<
    ApprovalRequest,
    | ApprovalRequestNotFound
    | ApprovalPolicyNotFound
    | ApprovalAlreadyDecided
    | DistinctApproverRequired
    | SelfApprovalForbidden
    | ApproverNotDesignated
    | ApprovalReasonRequired
    | ApprovalQuestionOpen
    | CommonFailure
  >
  /**
   * Takes back the caller's own decision, approval or rejection, and its step waits again. Refused once
   * the next step was decided or the owner of the document acted on it (`useDecision`).
   */
  readonly takeBackDecision: (
    input: Schema.Codec.Encoded<typeof TakeBackDecisionInput>,
  ) => Effect.Effect<
    ApprovalRequest,
    | ApprovalRequestNotFound
    | ApprovalPolicyNotFound
    | ApprovalDecisionUsed
    | ApprovalTakeBackForbidden
    | CommonFailure
  >
  /**
   * Says that the document goes on because of an approval. Its owner calls this in the transaction that
   * acts on it, after its own checks. False when the approval was taken back in the meantime: the
   * owner then refuses, as it does without one.
   */
  readonly useDecision: (
    input: Schema.Codec.Encoded<typeof UseDecisionInput>,
  ) => Effect.Effect<boolean, CommonFailure>
  /** Requests newest first, so approvers see what is waiting; needs the request-read capability. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListApprovalsInput>,
  ) => Effect.Effect<ReadonlyArray<ApprovalRequest>, CommonFailure>
  readonly getForSubject: (
    input: Schema.Codec.Encoded<typeof SubjectInput>,
  ) => Effect.Effect<SubjectApproval | null, CommonFailure>
  /**
   * Asks the requester for an explanation. Whoever can decide the current step can ask; the request stays
   * pending, and its deadline goes on. One question of a step is open at a time.
   */
  readonly askQuestion: (
    input: Schema.Codec.Encoded<typeof AskApprovalQuestionInput>,
  ) => Effect.Effect<
    ApprovalRequest,
    | ApprovalRequestNotFound
    | ApprovalPolicyNotFound
    | ApprovalAlreadyDecided
    | ApprovalQuestionOpen
    | ApproverNotDesignated
    | SelfApprovalForbidden
    | DistinctApproverRequired
    | CommonFailure
  >
  /** The requester answers; the request comes back to the person who asked. */
  readonly answerQuestion: (
    input: Schema.Codec.Encoded<typeof AnswerApprovalQuestionInput>,
  ) => Effect.Effect<ApprovalRequest, QuestionFailure>
  /** The person who asked takes the question back, to decide without the answer. */
  readonly takeBackQuestion: (
    input: Schema.Codec.Encoded<typeof TakeBackApprovalQuestionInput>,
  ) => Effect.Effect<ApprovalRequest, QuestionFailure>
  /** The caller's own requests with a question they have not answered, the longest waiting first. */
  readonly questionsToAnswer: (
    input: Schema.Codec.Encoded<typeof QuestionsToAnswerInput>,
  ) => Effect.Effect<ReadonlyArray<ApprovalRequest>, CommonFailure>
  /**
   * Closes a pending request because its question is gone. Only the module that owns the document may ask,
   * in the transaction that takes the question away; a decided request keeps its decision for good.
   */
  readonly closeForSubject: (
    input: Schema.Codec.Encoded<typeof SubjectInput>,
  ) => Effect.Effect<void, CommonFailure>
  /**
   * Makes what was asked and decided about a document stop counting because the document changed. Only the
   * module that owns the document may ask, in the transaction that changes it.
   */
  readonly supersedeForSubject: (
    input: Schema.Codec.Encoded<typeof SubjectInput>,
  ) => Effect.Effect<void, CommonFailure>
  /**
   * Pending requests submitted before an instant, and those nobody can decide whatever their age,
   * oldest first; needs the request-read capability.
   */
  readonly listWaiting: (
    input: Schema.Codec.Encoded<typeof WaitingInput>,
  ) => Effect.Effect<ReadonlyArray<WaitingApproval>, CommonFailure>
  /** What the caller decided on a day and what waits for them; needs the request-read capability. */
  readonly personDay: (
    input: Schema.Codec.Encoded<typeof PersonDayInput>,
  ) => Effect.Effect<PersonDay, CommonFailure>
  /** The subjects of up to 100 requests; an unknown one is left out. Needs the request-read capability. */
  readonly findSubjects: (
    input: Schema.Codec.Encoded<typeof RequestSubjectsInput>,
  ) => Effect.Effect<ReadonlyArray<RequestSubject>, CommonFailure>
  readonly createDelegation: (
    input: Schema.Codec.Encoded<typeof CreateDelegationInput>,
  ) => Effect.Effect<Delegation, DelegationInvalid | CommonFailure>
  readonly revokeDelegation: (
    input: Schema.Codec.Encoded<typeof RevokeDelegationInput>,
  ) => Effect.Effect<Delegation, DelegationNotFound | DelegationAlreadyRevoked | CommonFailure>
  readonly listDelegations: (
    input: Schema.Codec.Encoded<typeof ListDelegationsInput>,
  ) => Effect.Effect<ReadonlyArray<Delegation>, CommonFailure>
}

export const ApprovalService = Context.Service<ApprovalService>("tumaata/ApprovalService")
