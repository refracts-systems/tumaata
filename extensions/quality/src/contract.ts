import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  type InventoryReferenceNotFound,
  type LotOnHold,
  type StockConditionChangeConflict,
  type StockConditionReasonUnknown,
  StockIdentity,
  StockSource,
  type StockUnavailable,
  type TrackedIdentityInvalid,
  type TrackedIdentityRequired,
  type TrackedIdentityUnavailable,
} from "../../../erp/modules/inventory/mod.ts"
import {
  CalendarDate,
  type DatabaseFailure,
  InstantString,
  NonNegativeQuantity,
  PositiveQuantity,
  TrimmedText,
  Uuid,
} from "../../../framework/foundation/mod.ts"
import type {
  ApprovalLegalEntityMismatch,
  ApprovalRateMissing,
  ApprovalSubject,
} from "../../../framework/modules/approvals/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  RuleChangeNote,
} from "../../../framework/modules/authorization/mod.ts"
import { Characteristics, Finding, InspectionResult } from "./characteristics.ts"
import { InspectionLevel, SamplingPlan, SupplierLevels } from "./sampling.ts"
import type {
  InspectionCategoryUnknown,
  InspectionDecisionInvalid,
  InspectionInvalidState,
  InspectionNotFound,
  InspectionReleaseRequired,
  InspectionSupplierRefused,
  SecondReleaseNotConfigured,
} from "./errors.ts"

/** What an inspection states to the policy of the second function (ADR-0195). It has no amount. */
export const InspectionReleaseSubject = {
  subjectType: "quality.inspection_release",
  measures: [
    /** Whether the item asks for a second function. */
    { name: "second_release", kind: "choice", choices: ["yes", "no"] },
    /** Whether goods are accepted although a characteristic or the sample failed. */
    { name: "failed_results", kind: "choice", choices: ["yes", "no"] },
    { name: "accepted_quantity", kind: "quantity", choices: [] },
  ],
} as const satisfies ApprovalSubject

const ScopedInput = { principal: Principal, tenantId: Uuid }
const Reason = TrimmedText(500)

export const InspectionStatus = Schema.Literals(["open", "proposed", "decided"])

export const PartOutcome = Schema.Literals(["accept", "reject", "return"])

const RuleFields = {
  /** Goods from a receipt wait for an inspection. */
  onReceipt: Schema.Boolean,
  /** Accepted goods are released by a second function, which the approval policy names. */
  secondRelease: Schema.Boolean,
  characteristics: Characteristics,
}

const StoredRuleFields = {
  ...RuleFields,
  /** How many units to check; null leaves it to the inspector. */
  sampling: Schema.NullOr(SamplingPlan),
  /** How a supplier's record changes that; null treats every supplier alike. */
  supplierLevels: Schema.NullOr(SupplierLevels),
  updatedBy: Schema.String,
  updatedAt: InstantString,
}

/** What a rule asks of an item, whether it is the item's own or that of its category. */
export const RuleTerms = Schema.Struct(StoredRuleFields)

export type RuleTerms = Schema.Schema.Type<typeof RuleTerms>

export const InspectionRule = Schema.Struct({ itemId: Uuid, ...StoredRuleFields })

export type InspectionRule = Schema.Schema.Type<typeof InspectionRule>

const Category = TrimmedText(256)

/** What the items of a category ask when they have no rule of their own (ADR-0219). */
export const CategoryInspectionRule = Schema.Struct({ category: Category, ...StoredRuleFields })

export type CategoryInspectionRule = Schema.Schema.Type<typeof CategoryInspectionRule>

/** The rule that applies to an item now, and whether it is its own or that of its category. */
export const AppliedInspectionRule = Schema.Struct({
  itemId: Uuid,
  category: Schema.NullOr(Schema.String),
  from: Schema.Literals(["item", "category", "none"]),
  rule: Schema.NullOr(RuleTerms),
})

export type AppliedInspectionRule = Schema.Schema.Type<typeof AppliedInspectionRule>

const AskedRuleFields = {
  ...RuleFields,
  /** The whole rule is set at once, so what is left out no longer applies. */
  sampling: Schema.optionalKey(StoredRuleFields.sampling),
  supplierLevels: Schema.optionalKey(StoredRuleFields.supplierLevels),
}

export const SetInspectionRuleInput = Schema.Struct({
  ...ScopedInput,
  itemId: Uuid,
  ...AskedRuleFields,
  ...RuleChangeNote,
})

export const SetCategoryRuleInput = Schema.Struct({
  ...ScopedInput,
  category: Category,
  ...AskedRuleFields,
  ...RuleChangeNote,
})

export const ItemRuleInput = Schema.Struct({ ...ScopedInput, itemId: Uuid })

export const ClearItemRuleInput = Schema.Struct({
  ...ScopedInput,
  itemId: Uuid,
  ...RuleChangeNote,
})

export const ClearCategoryRuleInput = Schema.Struct({
  ...ScopedInput,
  category: Category,
  ...RuleChangeNote,
})

export const ListInspectionRulesInput = Schema.Struct(ScopedInput)

export const OpenInspectionInput = Schema.Struct({
  ...ScopedInput,
  /** The id of the inspection; repeating the same request returns the one it opened. */
  inspectionId: Uuid,
  warehouseId: Uuid,
  itemId: Uuid,
  quantity: PositiveQuantity,
  /** Where the units come from: usable stock, or blocked stock that is looked at again. */
  from: Schema.Literals(["available", "blocked"]),
  identity: Schema.optionalKey(StockIdentity),
  /** Whose goods these are, so that the outcome counts in the supplier's record. */
  supplierPartyId: Schema.optionalKey(Uuid),
  reason: Reason,
})

const Part = Schema.Struct({
  outcome: PartOutcome,
  quantity: PositiveQuantity,
  identity: Schema.optionalKey(StockIdentity),
  reason: Schema.optionalKey(Reason),
  /** One of the tenant's stock condition reasons. */
  reasonCode: Schema.optionalKey(Schema.String),
}).check(
  Schema.makeFilter(({ outcome, reason }) => outcome === "accept" || reason !== undefined, {
    expected: "a reason for goods that are not accepted",
  }),
)

export const DecideInspectionInput = Schema.Struct({
  ...ScopedInput,
  inspectionId: Uuid,
  /** How many units were looked at. */
  checkedQuantity: PositiveQuantity,
  /** How many of them were defective; required when the inspection asks for a sample. */
  defectiveQuantity: Schema.optionalKey(NonNegativeQuantity),
  findings: Schema.Array(Finding).check(Schema.isMaxLength(50)),
  /** Every unit of the inspection, in one part each. */
  parts: Schema.Array(Part).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
  /** Required when goods are accepted although a characteristic or the sample failed. */
  note: Schema.optionalKey(Reason),
  /** The last day the accepted lots may leave without the next test (ADR-0226). */
  retestOn: Schema.optionalKey(CalendarDate),
})

export const InspectionInput = Schema.Struct({ ...ScopedInput, inspectionId: Uuid })

export const ListInspectionsInput = Schema.Struct({
  ...ScopedInput,
  status: Schema.optionalKey(InspectionStatus),
  itemId: Schema.optionalKey(Uuid),
  warehouseId: Schema.optionalKey(Uuid),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const InspectionDecision = Schema.Struct({
  /** Also the subject of the approval of the second function. */
  id: Uuid,
  checkedQuantity: PositiveQuantity,
  defectiveQuantity: Schema.NullOr(NonNegativeQuantity),
  /** Whether the goods were as they should be; a supplier's record is made of these. */
  passed: Schema.Boolean,
  results: Schema.Array(InspectionResult),
  note: Schema.NullOr(Schema.String),
  /** The last day the accepted lots may leave without the next test, when the decision names one. */
  retestOn: Schema.NullOr(CalendarDate),
  parts: Schema.Array(
    Schema.Struct({
      outcome: PartOutcome,
      quantity: PositiveQuantity,
      identity: Schema.NullOr(StockIdentity),
      reason: Schema.NullOr(Schema.String),
      reasonCode: Schema.NullOr(Schema.String),
    }),
  ),
  decidedBy: Schema.String,
  decidedAt: InstantString,
  /** When the stock followed this decision, or null while it waits or when it was refused. */
  appliedAt: Schema.NullOr(InstantString),
  appliedBy: Schema.NullOr(Schema.String),
})

export type InspectionDecision = Schema.Schema.Type<typeof InspectionDecision>

export const Inspection = Schema.Struct({
  id: Uuid,
  legalEntityId: Uuid,
  warehouseId: Uuid,
  itemId: Uuid,
  number: Schema.String,
  quantity: PositiveQuantity,
  identity: Schema.NullOr(StockIdentity),
  status: InspectionStatus,
  /** The document that brought the goods; null when a person asked. */
  source: Schema.NullOr(StockSource),
  reason: Schema.String,
  supplierPartyId: Schema.NullOr(Uuid),
  level: InspectionLevel,
  /** The least number of units to check, and the defects among them that still pass. */
  sampleSize: Schema.NullOr(PositiveQuantity),
  acceptUpTo: Schema.NullOr(NonNegativeQuantity),
  /** The rule as it was when the goods came. */
  secondRelease: Schema.Boolean,
  characteristics: Characteristics,
  openedBy: Schema.String,
  openedAt: InstantString,
  /** The newest first; the earlier ones were refused by the second function. */
  decisions: Schema.Array(InspectionDecision),
})

export type Inspection = Schema.Schema.Type<typeof Inspection>

export const ListSupplierLevelsInput = Schema.Struct({
  ...ScopedInput,
  itemId: Schema.optionalKey(Uuid),
  supplierPartyId: Schema.optionalKey(Uuid),
}).check(
  Schema.makeFilter(
    ({ itemId, supplierPartyId }) => itemId !== undefined || supplierPartyId !== undefined,
    { expected: "an item or a supplier" },
  ),
)

/** The record of one supplier for one item, and the level the next arrival starts from. */
export const SupplierQuality = Schema.Struct({
  itemId: Uuid,
  supplierPartyId: Uuid,
  level: InspectionLevel,
  inspected: Schema.Int,
  passed: Schema.Int,
  /** Arrivals that were not inspected, because the level was relaxed. */
  skipped: Schema.Int,
  lastDecidedAt: InstantString,
})

export type SupplierQuality = Schema.Schema.Type<typeof SupplierQuality>

type Failure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type StockFailure =
  | InventoryReferenceNotFound
  | LotOnHold
  | StockConditionChangeConflict
  | StockConditionReasonUnknown
  | StockUnavailable
  | TrackedIdentityInvalid
  | TrackedIdentityRequired
  | TrackedIdentityUnavailable

/** Inspections of stock (ADR-0197): the document that decides whether goods may be used. */
export interface QualityService {
  readonly listRules: (
    input: Schema.Codec.Encoded<typeof ListInspectionRulesInput>,
  ) => Effect.Effect<ReadonlyArray<InspectionRule>, Failure>
  /** Says what an item asks from now on. Open inspections keep the rule they started with. */
  readonly setRule: (
    input: Schema.Codec.Encoded<typeof SetInspectionRuleInput>,
  ) => Effect.Effect<InspectionRule, Failure>
  /** The rule an item follows now, and where it comes from. */
  readonly getRule: (
    input: Schema.Codec.Encoded<typeof ItemRuleInput>,
  ) => Effect.Effect<AppliedInspectionRule, Failure>
  /** Takes away an item's own rule, so that it follows its category; gives the rule it follows then. */
  readonly clearRule: (
    input: Schema.Codec.Encoded<typeof ClearItemRuleInput>,
  ) => Effect.Effect<AppliedInspectionRule, Failure>
  readonly listCategoryRules: (
    input: Schema.Codec.Encoded<typeof ListInspectionRulesInput>,
  ) => Effect.Effect<ReadonlyArray<CategoryInspectionRule>, Failure>
  readonly setCategoryRule: (
    input: Schema.Codec.Encoded<typeof SetCategoryRuleInput>,
  ) => Effect.Effect<CategoryInspectionRule, InspectionCategoryUnknown | Failure>
  readonly clearCategoryRule: (
    input: Schema.Codec.Encoded<typeof ClearCategoryRuleInput>,
  ) => Effect.Effect<void, Failure>
  /** Inspections in the warehouses the caller reaches, the oldest that still wait first. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListInspectionsInput>,
  ) => Effect.Effect<ReadonlyArray<Inspection>, Failure>
  /** How each supplier of an item did, from the decisions themselves (ADR-0203). */
  readonly listSupplierLevels: (
    input: Schema.Codec.Encoded<typeof ListSupplierLevelsInput>,
  ) => Effect.Effect<ReadonlyArray<SupplierQuality>, Failure>
  readonly get: (
    input: Schema.Codec.Encoded<typeof InspectionInput>,
  ) => Effect.Effect<Inspection, InspectionNotFound | Failure>
  /** Puts stock on hand in inspection because a person asks for it. */
  readonly open: (
    input: Schema.Codec.Encoded<typeof OpenInspectionInput>,
  ) => Effect.Effect<
    Inspection,
    InspectionInvalidState | InspectionSupplierRefused | StockFailure | Failure
  >
  /**
   * Records what was found and decides about every unit. The stock follows at once, unless the
   * second function has to release it; then the decision waits as a proposal.
   */
  readonly decide: (
    input: Schema.Codec.Encoded<typeof DecideInspectionInput>,
  ) => Effect.Effect<
    Inspection,
    | ApprovalLegalEntityMismatch
    | ApprovalRateMissing
    | InspectionDecisionInvalid
    | InspectionInvalidState
    | InspectionNotFound
    | SecondReleaseNotConfigured
    | StockFailure
    | Failure
  >
  /** Carries out a proposal that the second function released. */
  readonly complete: (
    input: Schema.Codec.Encoded<typeof InspectionInput>,
  ) => Effect.Effect<
    Inspection,
    InspectionInvalidState | InspectionNotFound | InspectionReleaseRequired | StockFailure | Failure
  >
}

export const QualityService = Context.Service<QualityService>("tumaata/QualityService")
