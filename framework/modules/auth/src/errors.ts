import * as Schema from "effect/Schema"

export class TenantAlreadyExists extends Schema.TaggedError<TenantAlreadyExists>()(
  "TenantAlreadyExists",
  {
    slug: Schema.String,
  },
) {}

/** The tenant's stored default time zone is not one this runtime knows. */
export class TenantTimeZoneUnknown extends Schema.TaggedError<TenantTimeZoneUnknown>()(
  "TenantTimeZoneUnknown",
  {
    tenantId: Schema.String,
    timezone: Schema.String,
  },
) {}

export class SessionUserAccountNotFound extends Schema.TaggedError<SessionUserAccountNotFound>()(
  "SessionUserAccountNotFound",
  {
    userAccountId: Schema.String,
  },
) {}

export class SessionUserAccountDisabled extends Schema.TaggedError<SessionUserAccountDisabled>()(
  "SessionUserAccountDisabled",
  {
    userAccountId: Schema.String,
  },
) {}

export class InvalidSessionToken extends Schema.TaggedError<InvalidSessionToken>()(
  "InvalidSessionToken",
  {},
) {}

export class InvalidExternalAssertion extends Schema.TaggedError<InvalidExternalAssertion>()(
  "InvalidExternalAssertion",
  {},
) {}

export class ExternalProviderUnavailable extends Schema.TaggedError<ExternalProviderUnavailable>()(
  "ExternalProviderUnavailable",
  {},
) {}

/** The action needs a sign-in of the last minutes with a second factor (ADR-0169 decision 9). */
export class StepUpRequired extends Schema.TaggedError<StepUpRequired>()("StepUpRequired", {}) {}

/** The sign-in that was shown does not open sensitive actions. */
export class StepUpProofRejected extends Schema.TaggedError<StepUpProofRejected>()(
  "StepUpProofRejected",
  {
    reason: Schema.Literals(["not_supported", "other_person", "single_factor", "not_fresh"]),
  },
) {}
