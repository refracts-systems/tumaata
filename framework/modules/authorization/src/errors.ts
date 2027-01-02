import * as Schema from "effect/Schema"

import { Capability } from "./contract.ts"

export class AuthorizationDenied extends Schema.TaggedError<AuthorizationDenied>()(
  "AuthorizationDenied",
  {
    tenantId: Schema.String,
    capability: Capability,
    /** An application did what it may do in one day, and may go on tomorrow (ADR-0316). */
    dailyLimit: Schema.optionalKey(Schema.Literal(true)),
  },
) {}

export class CapabilityAlreadyGranted extends Schema.TaggedError<CapabilityAlreadyGranted>()(
  "CapabilityAlreadyGranted",
  {
    userAccountId: Schema.String,
    tenantId: Schema.String,
    capability: Capability,
  },
) {}

export class TenantMembershipAlreadyExists extends Schema.TaggedError<TenantMembershipAlreadyExists>()(
  "TenantMembershipAlreadyExists",
  {
    userAccountId: Schema.String,
    tenantId: Schema.String,
  },
) {}

export class TenantMembershipNotFound extends Schema.TaggedError<TenantMembershipNotFound>()(
  "TenantMembershipNotFound",
  {
    userAccountId: Schema.String,
    tenantId: Schema.String,
  },
) {}

export class TenantMembershipNotActive extends Schema.TaggedError<TenantMembershipNotActive>()(
  "TenantMembershipNotActive",
  {
    userAccountId: Schema.String,
    tenantId: Schema.String,
  },
) {}

export class TenantMembershipUserAccountNotFound extends Schema.TaggedError<TenantMembershipUserAccountNotFound>()(
  "TenantMembershipUserAccountNotFound",
  {
    userAccountId: Schema.String,
  },
) {}

export class RoleNotFound extends Schema.TaggedError<RoleNotFound>()("RoleNotFound", {
  tenantId: Schema.String,
  roleId: Schema.String,
}) {}

/** The pair already has a rule; the order of the two does not matter. */
export class DutyRuleExists extends Schema.TaggedError<DutyRuleExists>()("DutyRuleExists", {
  tenantId: Schema.String,
  first: Schema.String,
  second: Schema.String,
}) {}

/** A rule names two different capabilities. */
export class DutyRuleInvalid extends Schema.TaggedError<DutyRuleInvalid>()("DutyRuleInvalid", {
  tenantId: Schema.String,
  capability: Schema.String,
}) {}

export class DutyRuleNotFound extends Schema.TaggedError<DutyRuleNotFound>()("DutyRuleNotFound", {
  tenantId: Schema.String,
  ruleId: Schema.String,
}) {}

/**
 * The change would give someone two duties that a rule keeps apart, and no exception covers it
 * (ADR-0199). Nothing was changed. A legal entity of null is the whole tenant.
 */
export class DutyConflictOpen extends Schema.TaggedError<DutyConflictOpen>()("DutyConflictOpen", {
  tenantId: Schema.String,
  conflicts: Schema.Array(
    Schema.Struct({
      ruleId: Schema.String,
      risk: Schema.String,
      userAccountId: Schema.String,
      legalEntityId: Schema.NullOr(Schema.String),
      warehouseId: Schema.NullOr(Schema.String),
    }),
  ),
}) {}

export class DutyExceptionNotFound extends Schema.TaggedError<DutyExceptionNotFound>()(
  "DutyExceptionNotFound",
  { tenantId: Schema.String, exceptionId: Schema.String },
) {}

/** The person who gets an exception does not give it or own it, while another member could. */
export class DutyExceptionOwnerInvalid extends Schema.TaggedError<DutyExceptionOwnerInvalid>()(
  "DutyExceptionOwnerInvalid",
  { tenantId: Schema.String, userAccountId: Schema.String },
) {}

/** Emergency access lasts at most the hours the tenant allows. */
export class EmergencyTooLong extends Schema.TaggedError<EmergencyTooLong>()("EmergencyTooLong", {
  tenantId: Schema.String,
  allowedHours: Schema.Int,
}) {}

/** Emergency access is reviewed once, after it ended, by someone other than the person who had it. */
export class EmergencyReviewRefused extends Schema.TaggedError<EmergencyReviewRefused>()(
  "EmergencyReviewRefused",
  {
    tenantId: Schema.String,
    grantId: Schema.String,
    reason: Schema.Literals(["still_in_force", "own_access", "already_reviewed"]),
  },
) {}

export class EmergencySignInNotFound extends Schema.TaggedError<EmergencySignInNotFound>()(
  "EmergencySignInNotFound",
  { tenantId: Schema.String, id: Schema.String },
) {}

/** A change to emergency sign-in, or a look back at one, that cannot be made as it stands (ADR-0239). */
export class EmergencySignInRefused extends Schema.TaggedError<EmergencySignInRefused>()(
  "EmergencySignInRefused",
  {
    tenantId: Schema.String,
    reason: Schema.Literals([
      "not_configured",
      "emergency_session",
      "own_account",
      "already_designated",
      "already_accepted",
      "window_open",
      "own_sign_in",
      "already_reviewed",
    ]),
  },
) {}

/** The sign-in rules cannot be changed here, or not in this way (ADR-0241). */
export class SignInRulesFixed extends Schema.TaggedError<SignInRulesFixed>()("SignInRulesFixed", {
  tenantId: Schema.String,
  reason: Schema.Literals(["own_provider", "shared_with_other_tenants", "emergency_session"]),
}) {}

/** The rules name something that does not exist or decides nothing (ADR-0244). */
export class SignInRulesInvalid extends Schema.TaggedError<SignInRulesInvalid>()(
  "SignInRulesInvalid",
  {
    tenantId: Schema.String,
    reason: Schema.Literals([
      "team_not_found",
      "role_not_found",
      "network_invalid",
      "nobody_chosen",
      "sign_ins_not_copied",
    ]),
  },
) {}

/** This person signed in without a second factor, and the tenant asks one of them (ADR-0244). */
export class SecondFactorRequired extends Schema.TaggedError<SecondFactorRequired>()(
  "SecondFactorRequired",
  {
    tenantId: Schema.String,
    issuerUrl: Schema.String,
    providerSessionId: Schema.String,
  },
) {}

/** The account is not locked, or it is not one of this tenant (ADR-0244). */
export class SignInLockNotFound extends Schema.TaggedError<SignInLockNotFound>()(
  "SignInLockNotFound",
  { tenantId: Schema.String, userAccountId: Schema.String },
) {}

/** A tenant looks at its access in one review at a time (ADR-0199). */
export class AccessReviewRefused extends Schema.TaggedError<AccessReviewRefused>()(
  "AccessReviewRefused",
  {
    tenantId: Schema.String,
    reason: Schema.Literals([
      "already_open",
      "closed",
      "due_in_past",
      "own_access",
      "already_answered",
      "waits_for_manager",
      "nobody_to_ask",
      "last_administrator",
    ]),
  },
) {}

export class AccessReviewNotFound extends Schema.TaggedError<AccessReviewNotFound>()(
  "AccessReviewNotFound",
  { tenantId: Schema.String, id: Schema.String },
) {}

export class RoleTemplateNotFound extends Schema.TaggedError<RoleTemplateNotFound>()(
  "RoleTemplateNotFound",
  { tenantId: Schema.String, template: Schema.String },
) {}

/** Only what the new version of the template adds can be accepted from it (ADR-0199). */
export class RoleTemplateAdditionInvalid extends Schema.TaggedError<RoleTemplateAdditionInvalid>()(
  "RoleTemplateAdditionInvalid",
  { tenantId: Schema.String, roleId: Schema.String, capabilities: Schema.Array(Schema.String) },
) {}

export class GrantWarehouseNotFound extends Schema.TaggedError<GrantWarehouseNotFound>()(
  "GrantWarehouseNotFound",
  { tenantId: Schema.String, warehouseId: Schema.String },
) {}

export class RoleNameTaken extends Schema.TaggedError<RoleNameTaken>()("RoleNameTaken", {
  tenantId: Schema.String,
  name: Schema.String,
}) {}

/** The role holds capabilities that only a tenant-wide grant can give (ADR-0187). */
export class RoleCannotBeLimited extends Schema.TaggedError<RoleCannotBeLimited>()(
  "RoleCannotBeLimited",
  { tenantId: Schema.String, roleId: Schema.String, capabilities: Schema.Array(Capability) },
) {}

export class GrantLegalEntityNotFound extends Schema.TaggedError<GrantLegalEntityNotFound>()(
  "GrantLegalEntityNotFound",
  { tenantId: Schema.String, legalEntityId: Schema.String },
) {}

/** The role is still given to someone; revoke those grants first. */
export class RoleInUse extends Schema.TaggedError<RoleInUse>()("RoleInUse", {
  tenantId: Schema.String,
  roleId: Schema.String,
}) {}

export class RoleAlreadyGranted extends Schema.TaggedError<RoleAlreadyGranted>()(
  "RoleAlreadyGranted",
  { tenantId: Schema.String, roleId: Schema.String, grantId: Schema.String },
) {}

export class RoleGrantNotFound extends Schema.TaggedError<RoleGrantNotFound>()(
  "RoleGrantNotFound",
  { tenantId: Schema.String, grantId: Schema.String },
) {}

export class RoleGrantAlreadyRevoked extends Schema.TaggedError<RoleGrantAlreadyRevoked>()(
  "RoleGrantAlreadyRevoked",
  { tenantId: Schema.String, grantId: Schema.String },
) {}

/** The last day of a new grant or team membership is already past. */
export class GrantEndsInPast extends Schema.TaggedError<GrantEndsInPast>()("GrantEndsInPast", {
  tenantId: Schema.String,
  validTo: Schema.String,
}) {}

/**
 * Nobody creates or widens a grant for themselves; another administrator does it (ADR-0170). Only a
 * sole administrator may give themselves a direct grant (ADR-0185), which names no role.
 */
export class SelfGrantForbidden extends Schema.TaggedError<SelfGrantForbidden>()(
  "SelfGrantForbidden",
  { tenantId: Schema.String, roleId: Schema.optionalKey(Schema.String) },
) {}

export class TeamNotFound extends Schema.TaggedError<TeamNotFound>()("TeamNotFound", {
  tenantId: Schema.String,
  teamId: Schema.String,
}) {}

export class TeamNameTaken extends Schema.TaggedError<TeamNameTaken>()("TeamNameTaken", {
  tenantId: Schema.String,
  name: Schema.String,
}) {}

/** The team still receives a role; revoke its grants first. */
export class TeamInUse extends Schema.TaggedError<TeamInUse>()("TeamInUse", {
  tenantId: Schema.String,
  teamId: Schema.String,
}) {}

export class TeamMemberAlreadyAdded extends Schema.TaggedError<TeamMemberAlreadyAdded>()(
  "TeamMemberAlreadyAdded",
  { tenantId: Schema.String, teamId: Schema.String, userAccountId: Schema.String },
) {}

export class TeamMemberNotFound extends Schema.TaggedError<TeamMemberNotFound>()(
  "TeamMemberNotFound",
  { tenantId: Schema.String, teamId: Schema.String, userAccountId: Schema.String },
) {}

/** Nobody adds themselves to a team; another administrator does it (ADR-0171). */
export class SelfTeamMembershipForbidden extends Schema.TaggedError<SelfTeamMembershipForbidden>()(
  "SelfTeamMembershipForbidden",
  { tenantId: Schema.String, teamId: Schema.String },
) {}

export class AccessRequestNotFound extends Schema.TaggedError<AccessRequestNotFound>()(
  "AccessRequestNotFound",
  { tenantId: Schema.String, requestId: Schema.String },
) {}

/** A request that cannot be made or answered as it stands (ADR-0223). */
export class AccessRequestRefused extends Schema.TaggedError<AccessRequestRefused>()(
  "AccessRequestRefused",
  {
    tenantId: Schema.String,
    reason: Schema.Literals([
      "already_waiting",
      "already_answered",
      "own_request",
      "longer_than_asked",
      "hours_or_last_day",
    ]),
  },
) {}

/** The tenant has no such application, or removed it. */
export class ApplicationNotFound extends Schema.TaggedError<ApplicationNotFound>()(
  "ApplicationNotFound",
  { tenantId: Schema.String, applicationId: Schema.String },
) {}

export class ApplicationAlreadyInstalled extends Schema.TaggedError<ApplicationAlreadyInstalled>()(
  "ApplicationAlreadyInstalled",
  { tenantId: Schema.String, name: Schema.String },
) {}

/** The approval cannot hold as it is, and these capabilities say where (ADR-0311). */
export class ApplicationRefused extends Schema.TaggedError<ApplicationRefused>()(
  "ApplicationRefused",
  {
    tenantId: Schema.String,
    reason: Schema.Literals([
      /** The name of a module of tumaata. */
      "ApplicationNameReserved",
      /** No application can have these. */
      "ApplicationScopeNotOffered",
      /** Approved, but the manifest does not ask for them as optional. */
      "ApplicationScopeNotAsked",
      /** They hold for the whole tenant only. */
      "ApplicationScopeCannotBeLimited",
      /** It listens, and this deployment sends nothing (ADR-0312). */
      "ApplicationEventsNotSent",
      /** No application is told of these events. */
      "ApplicationEventNotOffered",
      /** It listens to events about what it does not ask to read. */
      "ApplicationEventNeedsScope",
      /** It reports about a thing, or for a flow, that tumaata does not know. */
      "ApplicationReportNotOffered",
      /** It reports without asking to record that, or to read what it is about. */
      "ApplicationReportNeedsScope",
      /** A limit on what was not approved (ADR-0316). */
      "ApplicationLimitNeedsScope",
      /** A number for each day on a capability that only reads: nothing counts those. */
      "ApplicationLimitCountsChanges",
      /** A limit that has ended already. */
      "ApplicationLimitInPast",
    ]),
    capabilities: Schema.Array(Capability),
    events: Schema.optionalKey(Schema.Array(Schema.String)),
    /** The things and flows of its reports that are refused. */
    reports: Schema.optionalKey(Schema.Array(Schema.String)),
  },
) {}

/** A person cannot agree like this to an application that acts for them (ADR-0316). */
export class ApplicationConsentRefused extends Schema.TaggedError<ApplicationConsentRefused>()(
  "ApplicationConsentRefused",
  {
    tenantId: Schema.String,
    reason: Schema.Literals([
      /** Only an active member agrees, in a normal sign-in of their own. */
      "ApplicationConsentNotAPerson",
      /** It asks for something else than what the person saw. */
      "ApplicationConsentScopesChanged",
    ]),
  },
) {}

/** The application sends more requests than one may (ADR-0316). */
export class ApplicationTooFast extends Schema.TaggedError<ApplicationTooFast>()(
  "ApplicationTooFast",
  { retryAfterSeconds: Schema.Int },
) {}
