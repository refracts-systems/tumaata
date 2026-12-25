import * as Schema from "effect/Schema"

const Uuid = Schema.String.check(Schema.isUUID())

export class InspectionNotFound extends Schema.TaggedError<InspectionNotFound>()(
  "InspectionNotFound",
  { tenantId: Uuid, inspectionId: Uuid },
) {}

/** The inspection waits for the second function, or was decided already. */
export class InspectionInvalidState extends Schema.TaggedError<InspectionInvalidState>()(
  "InspectionInvalidState",
  { tenantId: Uuid, inspectionId: Uuid, status: Schema.String },
) {}

/** The decision does not account for exactly the goods and the characteristics of the inspection. */
export class InspectionDecisionInvalid extends Schema.TaggedError<InspectionDecisionInvalid>()(
  "InspectionDecisionInvalid",
  { tenantId: Uuid, inspectionId: Uuid, problem: Schema.String },
) {}

/** The named supplier is not an active party of the legal entity. */
export class InspectionSupplierRefused extends Schema.TaggedError<InspectionSupplierRefused>()(
  "InspectionSupplierRefused",
  { tenantId: Uuid, supplierPartyId: Uuid },
) {}

/** No product has the category, so a rule for it would never apply. */
export class InspectionCategoryUnknown extends Schema.TaggedError<InspectionCategoryUnknown>()(
  "InspectionCategoryUnknown",
  { tenantId: Uuid, category: Schema.String },
) {}

/** The item asks for a second function, and no approval policy says who that is. */
export class SecondReleaseNotConfigured extends Schema.TaggedError<SecondReleaseNotConfigured>()(
  "SecondReleaseNotConfigured",
  { tenantId: Uuid, inspectionId: Uuid },
) {}

/** The second function has not released the goods; `status` is the state of its approval. */
export class InspectionReleaseRequired extends Schema.TaggedError<InspectionReleaseRequired>()(
  "InspectionReleaseRequired",
  { tenantId: Uuid, inspectionId: Uuid, status: Schema.String },
) {}

export class RecallNotFound extends Schema.TaggedError<RecallNotFound>()("RecallNotFound", {
  tenantId: Uuid,
  recallId: Uuid,
}) {}

/** The recall ended; nothing about it changes any more. */
export class RecallClosed extends Schema.TaggedError<RecallClosed>()("RecallClosed", {
  tenantId: Uuid,
  recallId: Uuid,
}) {}

/** The contact names somebody unknown, a lot that is not recalled, or an answer that says nothing. */
export class RecallContactRefused extends Schema.TaggedError<RecallContactRefused>()(
  "RecallContactRefused",
  {
    tenantId: Uuid,
    recallId: Uuid,
    reason: Schema.Literals(["unknown_party", "unknown_lot", "nothing_said", "not_an_answer"]),
  },
) {}

/** Something is still open, so ending the recall needs a note that says why. */
export class RecallStillOpen extends Schema.TaggedError<RecallStillOpen>()("RecallStillOpen", {
  tenantId: Uuid,
  recallId: Uuid,
}) {}
