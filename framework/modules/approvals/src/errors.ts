import * as Schema from "effect/Schema"

const Uuid = Schema.String.check(Schema.isUUID())

export class ApprovalRequestNotFound extends Schema.TaggedError<ApprovalRequestNotFound>()(
  "ApprovalRequestNotFound",
  { tenantId: Uuid, requestId: Uuid },
) {}

export class ApprovalPolicyNotFound extends Schema.TaggedError<ApprovalPolicyNotFound>()(
  "ApprovalPolicyNotFound",
  { tenantId: Uuid, subjectType: Schema.String },
) {}

export class ApprovalAlreadyDecided extends Schema.TaggedError<ApprovalAlreadyDecided>()(
  "ApprovalAlreadyDecided",
  { tenantId: Uuid, requestId: Uuid, status: Schema.String },
) {}

/** The subject already has a request for a document of another legal entity. */
export class ApprovalLegalEntityMismatch extends Schema.TaggedError<ApprovalLegalEntityMismatch>()(
  "ApprovalLegalEntityMismatch",
  { tenantId: Uuid, subjectType: Schema.String, subjectId: Uuid },
) {}

/**
 * An amount cannot be compared with a limit: no rate between the two currencies was entered, or
 * `toCurrency` is null because neither the limit nor the legal entity has a currency (ADR-0302).
 */
export class ApprovalRateMissing extends Schema.TaggedError<ApprovalRateMissing>()(
  "ApprovalRateMissing",
  { tenantId: Uuid, fromCurrency: Schema.String, toCurrency: Schema.NullOr(Schema.String) },
) {}

/** Separation of duties: nobody who asked for a request or took part in its document decides it. */
export class SelfApprovalForbidden extends Schema.TaggedError<SelfApprovalForbidden>()(
  "SelfApprovalForbidden",
  { tenantId: Uuid, requestId: Uuid },
) {}

/** A rejection says why (ADR-0195). */
export class ApprovalReasonRequired extends Schema.TaggedError<ApprovalReasonRequired>()(
  "ApprovalReasonRequired",
  { tenantId: Uuid, requestId: Uuid },
) {}

/** Only the person who asked withdraws a request, while they are an active member. */
export class ApprovalWithdrawalForbidden extends Schema.TaggedError<ApprovalWithdrawalForbidden>()(
  "ApprovalWithdrawalForbidden",
  { tenantId: Uuid, requestId: Uuid },
) {}

/** Only an active member takes back a decision, and only their own (ADR-0276). */
export class ApprovalTakeBackForbidden extends Schema.TaggedError<ApprovalTakeBackForbidden>()(
  "ApprovalTakeBackForbidden",
  { tenantId: Uuid, requestId: Uuid },
) {}

/** The next step was decided, the document used the decision, or the request was withdrawn. */
export class ApprovalDecisionUsed extends Schema.TaggedError<ApprovalDecisionUsed>()(
  "ApprovalDecisionUsed",
  { tenantId: Uuid, requestId: Uuid },
) {}

/** A step has one open question; the person who asked it takes it back before deciding without the answer. */
export class ApprovalQuestionOpen extends Schema.TaggedError<ApprovalQuestionOpen>()(
  "ApprovalQuestionOpen",
  { tenantId: Uuid, requestId: Uuid, askedBy: Schema.String },
) {}

export class ApprovalQuestionNotFound extends Schema.TaggedError<ApprovalQuestionNotFound>()(
  "ApprovalQuestionNotFound",
  { tenantId: Uuid, questionId: Uuid },
) {}

/** The question was answered or taken back, or the request was decided or withdrawn. */
export class ApprovalQuestionClosed extends Schema.TaggedError<ApprovalQuestionClosed>()(
  "ApprovalQuestionClosed",
  { tenantId: Uuid, questionId: Uuid },
) {}

/** Only the requester answers, and only the person who asked takes a question back. */
export class ApprovalQuestionForbidden extends Schema.TaggedError<ApprovalQuestionForbidden>()(
  "ApprovalQuestionForbidden",
  { tenantId: Uuid, questionId: Uuid },
) {}

/** A step names a legal entity, or the steps are not a valid policy. */
export class ApprovalPolicyInvalid extends Schema.TaggedError<ApprovalPolicyInvalid>()(
  "ApprovalPolicyInvalid",
  { tenantId: Uuid, reason: Schema.String },
) {}

/** One person may decide only one step of a request, directly or through a delegation. */
export class DistinctApproverRequired extends Schema.TaggedError<DistinctApproverRequired>()(
  "DistinctApproverRequired",
  { tenantId: Uuid, requestId: Uuid },
) {}

/** A delegation to oneself, or one whose dates run backwards. */
export class DelegationInvalid extends Schema.TaggedError<DelegationInvalid>()(
  "DelegationInvalid",
  { tenantId: Uuid, reason: Schema.String },
) {}

export class DelegationNotFound extends Schema.TaggedError<DelegationNotFound>()(
  "DelegationNotFound",
  { tenantId: Uuid, delegationId: Uuid },
) {}

export class DelegationAlreadyRevoked extends Schema.TaggedError<DelegationAlreadyRevoked>()(
  "DelegationAlreadyRevoked",
  { tenantId: Uuid, delegationId: Uuid },
) {}

/** The draft does not exist, was replaced, or is already in use. */
export class ApprovalDraftNotFound extends Schema.TaggedError<ApprovalDraftNotFound>()(
  "ApprovalDraftNotFound",
  { tenantId: Uuid, draftId: Uuid },
) {}

/** A policy with a resolver is simulated before it is used (ADR-0174). */
export class ApprovalSimulationRequired extends Schema.TaggedError<ApprovalSimulationRequired>()(
  "ApprovalSimulationRequired",
  { tenantId: Uuid, draftId: Uuid },
) {}

/** The caller holds the capability, but the step's resolver named someone else. */
export class ApproverNotDesignated extends Schema.TaggedError<ApproverNotDesignated>()(
  "ApproverNotDesignated",
  { tenantId: Uuid, requestId: Uuid },
) {}

/** Someone can decide the request, so its approvers stay as they were frozen. */
export class ApproversAlreadyResolved extends Schema.TaggedError<ApproversAlreadyResolved>()(
  "ApproversAlreadyResolved",
  { tenantId: Uuid, requestId: Uuid },
) {}
