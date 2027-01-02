import * as Context from "effect/Context"
import * as HttpApi from "effect/http-api/HttpApi"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as OpenApi from "effect/http-api/OpenApi"
import * as Schema from "effect/Schema"

import { CalendarDate } from "../../../framework/foundation/mod.ts"
import {
  ApprovalPolicy,
  ApprovalRequest,
  ApprovalStatus,
  DecisionReason,
  CreateDelegationInput,
  Delegation,
  PersonDay,
  QuestionText,
  PolicyStepInput,
  PolicyTableInput,
  SubjectType,
  PolicySimulation,
} from "../../../framework/modules/approvals/mod.ts"
import {
  AddTeamMemberPayload,
  AgreedPerson,
  AgreeToApplicationPayload,
  Application,
  ApplicationChange,
  ApplicationForPeople,
  ApproveApplicationPayload,
  RemoveApplicationPayload,
  Capability,
  CapabilityCatalog,
  AcceptRoleTemplatePayload,
  AccessPolicy,
  AccessRequest,
  AccessRequestToAnswer,
  MemberWork,
  AskAccessPayload,
  DeclineAccessRequestPayload,
  GrantAccessRequestPayload,
  RoleToAskFor,
  AccessReview,
  AccessReviewItem,
  AccessReviews,
  AnswerAccessReviewPayload,
  CopyRoleTemplatePayload,
  OpenAccessReviewPayload,
  RoleTemplateCatalog,
  RoleTemplateDifference,
  CreateDutyRulePayload,
  CreateRolePayload,
  DutyConflict,
  DutyException,
  DutyRule,
  ChangeSignInRulesPayload,
  DesignateEmergencyAccountPayload,
  EmergencyAccess,
  EmergencyAction,
  EmergencyAccount,
  EmergencySignIn,
  EmergencySignInSetup,
  EmergencyWindow,
  GiveDutyExceptionPayload,
  GiveEmergencyAccessPayload,
  OpenEmergencyWindowPayload,
  ReviewEmergencyAccessPayload,
  ReviewEmergencySignInPayload,
  ListSignInEventsInput,
  Upkeep,
  RemoveDutyRulePayload,
  RuleChange,
  RuleChangeNote,
  RuleHistoryQuery,
  SetAccessPolicyPayload,
  SignInEvent,
  SignInLock,
  SignInRules,
  CreateTeamPayload,
  DirectCapabilityGrant,
  GrantRolePayload,
  LegalEntityCapabilities,
  WarehouseCapabilities,
  MemberAccess,
  Role,
  RoleGrant,
  Team,
  TeamMember,
  TenantMembership,
  TenantMembershipStatus,
  UpdateRolePayload,
  UpdateTeamPayload,
} from "../../../framework/modules/authorization/mod.ts"
import {
  ApiErrors as errors,
  ApiForbidden,
  ApiServiceUnavailable,
  BearerAuth,
  NeedsStepUp,
  BoundedArray,
  everyProblem,
  Email,
  NonEmptyString,
  TumaataApiId,
  ShortString,
  TenantHeaders as tenantHeaders,
  Uuid,
} from "../../../framework/modules/http/mod.ts"
import {
  ApplicationDelivery,
  ApplicationDeliveryStatus,
  WebhookPublicKey,
} from "../../../framework/modules/integrations/mod.ts"
import {
  SetDisplayNamePayload,
  UserAccount,
  MembershipManager,
  SetManagerPayload,
} from "../../../framework/modules/identity/mod.ts"
import type { TumaataRuntimeConfiguration } from "../config.ts"
import { FeaturesHttpGroup } from "../../../framework/modules/features/mod.ts"
import { ListViewsHttpGroup } from "../../../framework/modules/list-views/mod.ts"
import { ErpHttpGroups } from "../modules.gen.ts"
import { DocumentTemplatesGroup } from "./document-templates.ts"

export {
  ApiConflict,
  ApiForbidden,
  ApiInvalidRequest,
  ApiNotFound,
  ApiServiceUnavailable,
  ApiUnauthorized,
  BearerAuth,
  CurrentPrincipal,
} from "../../../framework/modules/http/mod.ts"

export class CurrentRuntimeConfiguration extends Context.Service<
  CurrentRuntimeConfiguration,
  TumaataRuntimeConfiguration
>()("tumaata/Http/CurrentRuntimeConfiguration") {}

const BoundedAuthArray = <S extends Schema.Constraint>(schema: S) =>
  Schema.Array(schema).check(Schema.isMaxLength(32))

const authSessionHeaders = { "x-tenant-id": Schema.optionalKey(Uuid) }
const CreatedUserAccount = UserAccount.pipe(HttpApiSchema.status(201))
const CreatedTenantMembership = TenantMembership.pipe(HttpApiSchema.status(201))
export const AuthProfile = Schema.Literals(["transitional-local", "oidc"])

const LocalAuthConfiguration = Schema.Struct({
  profile: Schema.Literal("transitional-local"),
  scopes: BoundedAuthArray(ShortString),
})

const OidcAuthConfiguration = Schema.Struct({
  profile: Schema.Literal("oidc"),
  issuerUrl: NonEmptyString,
  clientId: NonEmptyString,
  authorizationEndpoint: NonEmptyString,
  tokenEndpoint: NonEmptyString,
  redirectUri: NonEmptyString,
  scopes: BoundedAuthArray(ShortString),
})

export const AuthConfiguration = Schema.Union([LocalAuthConfiguration, OidcAuthConfiguration])
const AuthToken = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(4_096))

export const AuthLoginResult = Schema.Struct({
  token: AuthToken,
  expiresAt: NonEmptyString,
})

export const AuthSession = Schema.Struct({
  user: UserAccount,
  memberships: BoundedArray(TenantMembership),
  activeTenant: Schema.NullOr(TenantMembership),
  /** What the person may do in the whole active tenant. */
  capabilities: BoundedArray(Capability),
  /** What they may do in one legal entity only (ADR-0187). */
  legalEntityCapabilities: BoundedArray(LegalEntityCapabilities),
  /** What they may do in one warehouse only (ADR-0199). */
  warehouseCapabilities: BoundedArray(WarehouseCapabilities),
})

const Authentication = HttpApiGroup.make("Authentication").add(
  HttpApiEndpoint.get("config", "/auth/config", {
    success: AuthConfiguration,
    error: [ApiServiceUnavailable],
  }),
  HttpApiEndpoint.post("devLogin", "/auth/dev/login", {
    success: AuthLoginResult,
    error: [ApiForbidden, ApiServiceUnavailable],
  }),
  HttpApiEndpoint.get("session", "/auth/session", {
    headers: authSessionHeaders,
    success: AuthSession,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("stepUp", "/auth/step-up", {
    payload: Schema.Struct({
      /** The ID token of the sign-in that also gave the access token of this request. */
      idToken: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(16_384)),
    }),
    success: Schema.Struct({ validUntil: Schema.String }),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("logout", "/auth/logout", {
    error: errors,
  }).middleware(BearerAuth),
)

const Health = HttpApiGroup.make("Health").add(
  HttpApiEndpoint.get("health", "/health", {
    success: Schema.Struct({ status: Schema.Literal("ok") }),
  }),
)

/**
 * A member of the tenant as a screen names them: their display name, or else their e-mail. The
 * e-mail always comes along, because two people may choose the same name.
 */
export const Person = Schema.Struct({
  userAccountId: Uuid,
  name: Schema.String,
  email: Schema.String,
})

const UserAccounts = HttpApiGroup.make("UserAccounts").add(
  HttpApiEndpoint.post("create", "/user-accounts", {
    headers: tenantHeaders,
    payload: Schema.Struct({ email: Email }),
    success: CreatedUserAccount,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("list", "/user-accounts", {
    headers: tenantHeaders,
    success: Schema.Array(UserAccount),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("names", "/user-accounts/names", {
    headers: tenantHeaders,
    payload: Schema.Struct({
      userAccountIds: Schema.Array(Uuid).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    }),
    success: Schema.Array(Person),
    error: errors,
  }).middleware(BearerAuth),
  // One's own name needs no capability and no tenant: the account may be in several.
  HttpApiEndpoint.put("setDisplayName", "/user-accounts/me/display-name", {
    payload: SetDisplayNamePayload,
    success: UserAccount,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("get", "/user-accounts/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: UserAccount,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.patch("update", "/user-accounts/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ email: Email }),
    success: UserAccount,
    error: errors,
  }).middleware(BearerAuth),
)

const Authorization = HttpApiGroup.make("Authorization").add(
  HttpApiEndpoint.post("addMember", "/tenant-memberships", {
    headers: tenantHeaders,
    payload: Schema.Struct({ userAccountId: Uuid }),
    success: CreatedTenantMembership,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listMembers", "/tenant-memberships", {
    headers: tenantHeaders,
    query: {
      search: Schema.optionalKey(
        Schema.Trim.pipe(
          Schema.check(Schema.isPattern(/\S/)),
          Schema.check(Schema.isMaxLength(256)),
        ),
      ),
      status: Schema.optionalKey(TenantMembershipStatus),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(TenantMembership),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getMember", "/tenant-memberships/:userAccountId", {
    params: { userAccountId: Uuid },
    headers: tenantHeaders,
    success: TenantMembership,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listDirectGrants", "/tenant-memberships/:userAccountId/capabilities", {
    params: { userAccountId: Uuid },
    headers: tenantHeaders,
    success: Schema.Array(DirectCapabilityGrant),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listCapabilityDefinitions", "/capability-definitions", {
    headers: tenantHeaders,
    success: CapabilityCatalog,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("suspendMember", "/tenant-memberships/:userAccountId/suspend", {
    params: { userAccountId: Uuid },
    headers: tenantHeaders,
    success: TenantMembership,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("activateMember", "/tenant-memberships/:userAccountId/activate", {
    params: { userAccountId: Uuid },
    headers: tenantHeaders,
    success: TenantMembership,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.delete("removeMember", "/tenant-memberships/:userAccountId", {
    params: { userAccountId: Uuid },
    headers: tenantHeaders,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("grant", "/capabilities", {
    headers: tenantHeaders,
    payload: Schema.Struct({ userAccountId: Uuid, capability: Capability }),
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
)

const CreatedRole = Role.pipe(HttpApiSchema.status(201))
const CreatedRoleGrant = RoleGrant.pipe(HttpApiSchema.status(201))

const MemberWorkGroup = HttpApiGroup.make("MemberWork").add(
  HttpApiEndpoint.get("getMemberWork", "/tenant-memberships/:userAccountId/work", {
    params: { userAccountId: Uuid },
    headers: tenantHeaders,
    success: MemberWork,
    error: errors,
  }).middleware(BearerAuth),
)

const Roles = HttpApiGroup.make("Roles").add(
  HttpApiEndpoint.get("listRoles", "/roles", {
    headers: tenantHeaders,
    success: Schema.Array(Role),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createRole", "/roles", {
    headers: tenantHeaders,
    payload: CreateRolePayload,
    success: CreatedRole,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.patch("updateRole", "/roles/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: UpdateRolePayload,
    success: Role,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.delete("removeRole", "/roles/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("grantRole", "/roles/:id/grants", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: GrantRolePayload,
    success: CreatedRoleGrant,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.get("listRoleGrants", "/role-grants", {
    headers: tenantHeaders,
    query: {
      roleId: Schema.optionalKey(Uuid),
      userAccountId: Schema.optionalKey(Uuid),
      teamId: Schema.optionalKey(Uuid),
      after: Schema.optionalKey(Uuid),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(RoleGrant),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("revokeRoleGrant", "/role-grants/:id/revoke", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: RoleGrant,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.get("getMemberAccess", "/tenant-memberships/:userAccountId/access", {
    params: { userAccountId: Uuid },
    headers: tenantHeaders,
    success: MemberAccess,
    error: errors,
  }).middleware(BearerAuth),
)

const CreatedDutyRule = DutyRule.pipe(HttpApiSchema.status(201))

const CreatedDutyException = DutyException.pipe(HttpApiSchema.status(201))
const CreatedEmergencyAccount = EmergencyAccount.pipe(HttpApiSchema.status(201))
const OpenedEmergencyWindow = EmergencyWindow.pipe(HttpApiSchema.status(201))
const CreatedEmergencyAccess = EmergencyAccess.pipe(HttpApiSchema.status(201))

const DutyRules = HttpApiGroup.make("DutyRules").add(
  HttpApiEndpoint.get("listDutyRules", "/duty-rules", {
    headers: tenantHeaders,
    success: Schema.Array(DutyRule),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createDutyRule", "/duty-rules", {
    headers: tenantHeaders,
    payload: CreateDutyRulePayload,
    success: CreatedDutyRule,
    error: errors,
  }).middleware(BearerAuth),
  // A POST, because it says why (ADR-0277).
  HttpApiEndpoint.post("removeDutyRule", "/duty-rules/:id/removal", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: RemoveDutyRulePayload,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("giveDutyException", "/duty-exceptions", {
    headers: tenantHeaders,
    payload: GiveDutyExceptionPayload,
    success: CreatedDutyException,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.post("endDutyException", "/duty-exceptions/:id/end", {
    params: { id: Uuid },
    headers: tenantHeaders,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listDutyConflicts", "/duty-conflicts", {
    headers: tenantHeaders,
    success: Schema.Array(DutyConflict),
    error: errors,
  }).middleware(BearerAuth),
)

const CreatedAccessReview = AccessReview.pipe(HttpApiSchema.status(201))
const CopiedRole = Role.pipe(HttpApiSchema.status(201))

const AccessReviewsGroup = HttpApiGroup.make("AccessReviews").add(
  HttpApiEndpoint.get("listAccessReviews", "/access-reviews", {
    headers: tenantHeaders,
    success: AccessReviews,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("openAccessReview", "/access-reviews", {
    headers: tenantHeaders,
    payload: OpenAccessReviewPayload,
    success: CreatedAccessReview,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listMyAccessReviewItems", "/access-reviews/mine", {
    headers: tenantHeaders,
    success: Schema.Array(AccessReviewItem),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listAccessReviewItems", "/access-reviews/:id/items", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: Schema.Array(AccessReviewItem),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("closeAccessReview", "/access-reviews/:id/close", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: AccessReview,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("answerAccessReviewItem", "/access-review-items/:id/answers", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: AnswerAccessReviewPayload,
    success: AccessReviewItem,
    error: errors,
  }).middleware(BearerAuth),
)

const CreatedAccessRequest = AccessRequest.pipe(HttpApiSchema.status(201))

const AccessRequestsGroup = HttpApiGroup.make("AccessRequests").add(
  HttpApiEndpoint.get("listRolesToAskFor", "/access-requests/roles", {
    headers: tenantHeaders,
    success: Schema.Array(RoleToAskFor),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listMyAccessRequests", "/access-requests/mine", {
    headers: tenantHeaders,
    success: Schema.Array(AccessRequest),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listWaitingAccessRequests", "/access-requests", {
    headers: tenantHeaders,
    success: Schema.Array(AccessRequestToAnswer),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("askAccess", "/access-requests", {
    headers: tenantHeaders,
    payload: AskAccessPayload,
    success: CreatedAccessRequest,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("withdrawAccessRequest", "/access-requests/:id/withdraw", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: AccessRequest,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("grantAccessRequest", "/access-requests/:id/grant", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: GrantAccessRequestPayload,
    success: AccessRequest,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.post("declineAccessRequest", "/access-requests/:id/decline", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: DeclineAccessRequestPayload,
    success: AccessRequest,
    error: errors,
  }).middleware(BearerAuth),
)

const RoleTemplatesGroup = HttpApiGroup.make("RoleTemplates").add(
  HttpApiEndpoint.get("listRoleTemplates", "/role-templates", {
    headers: tenantHeaders,
    success: RoleTemplateCatalog,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("copyRoleTemplate", "/role-templates/:key/copies", {
    params: { key: Schema.String },
    headers: tenantHeaders,
    payload: CopyRoleTemplatePayload,
    success: CopiedRole,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("compareRoleTemplate", "/roles/:id/template", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: RoleTemplateDifference,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("acceptRoleTemplate", "/roles/:id/template/accept", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: AcceptRoleTemplatePayload,
    success: Role,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
)

const EmergencyAccessGroup = HttpApiGroup.make("EmergencyAccess").add(
  HttpApiEndpoint.get("listEmergencyAccess", "/emergency-access", {
    headers: tenantHeaders,
    query: {
      toReview: Schema.optionalKey(Schema.Literals(["true", "false"])),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(EmergencyAccess),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("giveEmergencyAccess", "/emergency-access", {
    headers: tenantHeaders,
    payload: GiveEmergencyAccessPayload,
    success: CreatedEmergencyAccess,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.get("listEmergencyActions", "/emergency-access/:id/actions", {
    params: { id: Uuid },
    headers: tenantHeaders,
    query: { after: Schema.optionalKey(Uuid) },
    success: Schema.Array(EmergencyAction),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("reviewEmergencyAccess", "/emergency-access/:id/review", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: ReviewEmergencyAccessPayload,
    success: EmergencyAccess,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getAccessPolicy", "/access-policy", {
    headers: tenantHeaders,
    success: AccessPolicy,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setAccessPolicy", "/access-policy", {
    headers: tenantHeaders,
    payload: SetAccessPolicyPayload,
    success: AccessPolicy,
    error: errors,
  }).middleware(BearerAuth),
)

const EmergencySignInGroup = HttpApiGroup.make("EmergencySignIn").add(
  HttpApiEndpoint.get("getEmergencySignInSetup", "/emergency-sign-in/setup", {
    headers: tenantHeaders,
    success: EmergencySignInSetup,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("designateEmergencyAccount", "/emergency-sign-in/accounts", {
    headers: tenantHeaders,
    payload: DesignateEmergencyAccountPayload,
    success: CreatedEmergencyAccount,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.post("endEmergencyAccount", "/emergency-sign-in/accounts/:id/end", {
    params: { id: Uuid },
    headers: tenantHeaders,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.get("getOwnEmergencyAccount", "/emergency-sign-in/own-account", {
    headers: tenantHeaders,
    success: Schema.NullOr(EmergencyAccount),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("acceptEmergencyAccount", "/emergency-sign-in/own-account/accept", {
    headers: tenantHeaders,
    success: EmergencyAccount,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.post("openEmergencyWindow", "/emergency-sign-in/window", {
    headers: tenantHeaders,
    payload: OpenEmergencyWindowPayload,
    success: OpenedEmergencyWindow,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.post("closeEmergencyWindow", "/emergency-sign-in/window/close", {
    headers: tenantHeaders,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listEmergencySignIns", "/emergency-sign-ins", {
    headers: tenantHeaders,
    query: {
      toReview: Schema.optionalKey(Schema.Literals(["true", "false"])),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(EmergencySignIn),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("reviewEmergencySignIn", "/emergency-sign-ins/:id/review", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: ReviewEmergencySignInPayload,
    success: EmergencySignIn,
    error: errors,
  }).middleware(BearerAuth),
)

const SignInRulesGroup = HttpApiGroup.make("SignInRules").add(
  HttpApiEndpoint.get("getSignInRules", "/sign-in-rules", {
    headers: tenantHeaders,
    success: SignInRules,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("changeSignInRules", "/sign-in-rules", {
    headers: tenantHeaders,
    payload: ChangeSignInRulesPayload,
    success: SignInRules,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
)

const SignInLocksGroup = HttpApiGroup.make("SignInLocks").add(
  HttpApiEndpoint.get("listSignInLocks", "/sign-in-locks", {
    headers: tenantHeaders,
    success: Schema.Array(SignInLock),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("openSignInLock", "/sign-in-locks/:userAccountId/open", {
    params: { userAccountId: Uuid },
    headers: tenantHeaders,
    success: Schema.Void,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
)

const SignInHistoryGroup = HttpApiGroup.make("SignInHistory").add(
  HttpApiEndpoint.get("listSignIns", "/sign-ins", {
    headers: tenantHeaders,
    query: {
      userAccountId: ListSignInEventsInput.fields.userAccountId,
      kind: ListSignInEventsInput.fields.kind,
      after: ListSignInEventsInput.fields.after,
    },
    success: Schema.Array(SignInEvent),
    error: errors,
  }).middleware(BearerAuth),
)

const RuleHistoryGroup = HttpApiGroup.make("RuleHistory").add(
  HttpApiEndpoint.get("listRuleChanges", "/rule-changes", {
    headers: tenantHeaders,
    query: RuleHistoryQuery,
    success: Schema.Array(RuleChange),
    error: errors,
  }).middleware(BearerAuth),
)

const InstalledApplication = Application.pipe(HttpApiSchema.status(201))

/** For whom an application may act, as it finds them beside its own users. */
const ApplicationPerson = Schema.Struct({
  ...AgreedPerson.fields,
  name: Schema.String,
  email: Schema.String,
})

const ApplicationsGroup = HttpApiGroup.make("Applications").add(
  HttpApiEndpoint.get("listApplications", "/applications", {
    headers: tenantHeaders,
    success: Schema.Array(Application),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("installApplication", "/applications", {
    headers: tenantHeaders,
    payload: ApproveApplicationPayload,
    success: InstalledApplication,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.put("changeApplication", "/applications/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: ApproveApplicationPayload,
    success: Application,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  // Open to everybody: an application checks with these that an event is from this deployment (ADR-0312).
  HttpApiEndpoint.get("listEventKeys", "/applications/event-keys", {
    success: Schema.Array(WebhookPublicKey),
  }),
  HttpApiEndpoint.get("listApplicationDeliveries", "/applications/:id/deliveries", {
    params: { id: Uuid },
    headers: tenantHeaders,
    query: { status: Schema.optionalKey(ApplicationDeliveryStatus) },
    success: Schema.Array(ApplicationDelivery),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("repeatApplicationDelivery", "/applications/deliveries/:id/again", {
    params: { id: Uuid },
    headers: tenantHeaders,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listApplicationChanges", "/applications/:id/changes", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: Schema.Array(ApplicationChange),
    error: errors,
  }).middleware(BearerAuth),
  // For the application itself, in its own name (ADR-0316).
  HttpApiEndpoint.get("listApplicationPeople", "/application-people", {
    headers: tenantHeaders,
    success: Schema.Array(ApplicationPerson),
    error: errors,
  }).middleware(BearerAuth),
  // For each person: which applications act for them (ADR-0316).
  HttpApiEndpoint.get("listMyApplications", "/my-applications", {
    headers: tenantHeaders,
    success: Schema.Array(ApplicationForPeople),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("agreeToApplication", "/my-applications/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: AgreeToApplicationPayload,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.delete("endMyApplication", "/my-applications/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listMyApplicationChanges", "/my-applications/:id/changes", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: Schema.Array(ApplicationChange),
    error: errors,
  }).middleware(BearerAuth),
  // A POST, because it says why (ADR-0277). It takes rights away, so it waits for no second factor.
  HttpApiEndpoint.post("removeApplication", "/applications/:id/removal", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: RemoveApplicationPayload,
    error: errors,
  }).middleware(BearerAuth),
)

const UpkeepGroup = HttpApiGroup.make("Upkeep").add(
  HttpApiEndpoint.get("getUpkeep", "/upkeep", {
    headers: tenantHeaders,
    success: Upkeep,
    error: errors,
  }).middleware(BearerAuth),
)

const MembershipManagers = HttpApiGroup.make("MembershipManagers").add(
  HttpApiEndpoint.get("listManagers", "/membership-managers", {
    headers: tenantHeaders,
    success: Schema.Array(MembershipManager),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setManager", "/tenant-memberships/:userAccountId/manager", {
    params: { userAccountId: Uuid },
    headers: tenantHeaders,
    payload: SetManagerPayload,
    success: Schema.NullOr(MembershipManager),
    error: errors,
  }).middleware(BearerAuth),
)

const CreatedTeam = Team.pipe(HttpApiSchema.status(201))
const CreatedTeamMember = TeamMember.pipe(HttpApiSchema.status(201))

const Teams = HttpApiGroup.make("Teams").add(
  HttpApiEndpoint.get("listTeams", "/teams", {
    headers: tenantHeaders,
    success: Schema.Array(Team),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createTeam", "/teams", {
    headers: tenantHeaders,
    payload: CreateTeamPayload,
    success: CreatedTeam,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.patch("updateTeam", "/teams/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: UpdateTeamPayload,
    success: Team,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.delete("removeTeam", "/teams/:id", {
    params: { id: Uuid },
    headers: tenantHeaders,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listTeamMembers", "/teams/:id/members", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: Schema.Array(TeamMember),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("addTeamMember", "/teams/:id/members", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: AddTeamMemberPayload,
    success: CreatedTeamMember,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
  HttpApiEndpoint.delete("removeTeamMember", "/teams/:id/members/:userAccountId", {
    params: { id: Uuid, userAccountId: Uuid },
    headers: tenantHeaders,
    error: errors,
  })
    .middleware(BearerAuth)
    .annotate(NeedsStepUp, true),
)

const {
  principal: _principal,
  tenantId: _tenantId,
  ...delegationPayloadFields
} = CreateDelegationInput.fields

const Approvals = HttpApiGroup.make("Approvals").add(
  HttpApiEndpoint.get("listApprovalPolicies", "/approvals/policies", {
    headers: tenantHeaders,
    success: Schema.Array(ApprovalPolicy),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("configureApprovalPolicy", "/approvals/policies/:subjectType", {
    params: { subjectType: SubjectType },
    headers: tenantHeaders,
    payload: Schema.Struct({
      steps: Schema.Array(PolicyStepInput).check(Schema.isMinLength(1), Schema.isMaxLength(10)),
      ...PolicyTableInput,
      ...RuleChangeNote,
    }),
    success: ApprovalPolicy,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post(
    "followGeneralApprovalPolicy",
    "/approvals/policies/:subjectType/legal-entities/:legalEntityId/follow-general",
    {
      params: { subjectType: SubjectType, legalEntityId: Uuid },
      headers: tenantHeaders,
      payload: Schema.Struct(RuleChangeNote),
      success: ApprovalPolicy,
      error: errors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.get("listApprovalResolvers", "/approvals/resolvers", {
    headers: tenantHeaders,
    success: Schema.Array(Schema.String),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put(
    "setApprovalExceptionTeam",
    "/approvals/policies/:subjectType/exception-team",
    {
      params: { subjectType: SubjectType },
      headers: tenantHeaders,
      payload: Schema.Struct({ teamId: Schema.NullOr(Uuid), ...RuleChangeNote }),
      success: ApprovalPolicy,
      error: errors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.post("simulateApprovalPolicy", "/approvals/policy-drafts/:id/simulation", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: PolicySimulation,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("activateApprovalPolicy", "/approvals/policy-drafts/:id/activation", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: ApprovalPolicy,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("resolveApprovers", "/approvals/requests/:id/approvers", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: ApprovalRequest,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("withdrawApprovalRequest", "/approvals/requests/:id/withdraw", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: ApprovalRequest,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("takeBackApprovalDecision", "/approvals/requests/:id/decision/withdraw", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: ApprovalRequest,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("askApprovalQuestion", "/approvals/requests/:id/questions", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ question: QuestionText }),
    success: ApprovalRequest,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listApprovalQuestionsToAnswer", "/approvals/questions-to-answer", {
    headers: tenantHeaders,
    success: Schema.Array(ApprovalRequest),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("answerApprovalQuestion", "/approvals/questions/:id/answer", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({ answer: QuestionText }),
    success: ApprovalRequest,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("takeBackApprovalQuestion", "/approvals/questions/:id/withdraw", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: ApprovalRequest,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getMyApprovalDay", "/approvals/my-day", {
    headers: tenantHeaders,
    /** Today in the tenant's time zone when left out. What waits is always what waits now. */
    query: { date: Schema.optionalKey(CalendarDate) },
    success: PersonDay,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listApprovalRequests", "/approvals/requests", {
    headers: tenantHeaders,
    query: {
      status: Schema.optionalKey(ApprovalStatus),
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
    },
    success: Schema.Array(ApprovalRequest),
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("decideApprovalRequest", "/approvals/requests/:id/decision", {
    params: { id: Uuid },
    headers: tenantHeaders,
    payload: Schema.Struct({
      decision: Schema.Literals(["approve", "reject"]),
      reason: Schema.optionalKey(DecisionReason),
    }),
    success: ApprovalRequest,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createApprovalDelegation", "/approvals/delegations", {
    headers: tenantHeaders,
    payload: Schema.Struct(delegationPayloadFields),
    success: Delegation,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("revokeApprovalDelegation", "/approvals/delegations/:id/revoke", {
    params: { id: Uuid },
    headers: tenantHeaders,
    success: Delegation,
    error: errors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listApprovalDelegations", "/approvals/delegations", {
    headers: tenantHeaders,
    query: { scope: Schema.optionalKey(Schema.Literals(["mine", "all"])) },
    success: Schema.Array(Delegation),
    error: errors,
  }).middleware(BearerAuth),
  // Whom the caller may hand a capability they hold: every other active member, by name.
  HttpApiEndpoint.get("listApprovalDelegates", "/approvals/delegates", {
    headers: tenantHeaders,
    query: {
      capability: Capability,
      search: Schema.optionalKey(Schema.Trim.check(Schema.isMaxLength(256))),
    },
    success: Schema.Struct({
      people: Schema.Array(Person),
      /** Whether more people match than the 50 returned; narrow the search to see them. */
      more: Schema.Boolean,
    }),
    error: errors,
  }).middleware(BearerAuth),
)

export const TumaataApi = HttpApi.make(TumaataApiId)
  .add(
    Authentication,
    Health,
    UserAccounts,
    Authorization,
    MemberWorkGroup,
    Roles,
    DutyRules,
    EmergencyAccessGroup,
    EmergencySignInGroup,
    SignInRulesGroup,
    SignInLocksGroup,
    SignInHistoryGroup,
    UpkeepGroup,
    RuleHistoryGroup,
    ApplicationsGroup,
    AccessReviewsGroup,
    AccessRequestsGroup,
    RoleTemplatesGroup,
    Teams,
    MembershipManagers,
    Approvals,
    DocumentTemplatesGroup,
    FeaturesHttpGroup,
    ListViewsHttpGroup,
    ...ErpHttpGroups,
  )
  .annotate(HttpApi.PayloadParseOptions, everyProblem)
  .annotate(OpenApi.Title, "tumaata API")
  .annotate(OpenApi.Version, "0.1.0")
  .annotate(OpenApi.Description, "Typed modular-monolith ERP API")
