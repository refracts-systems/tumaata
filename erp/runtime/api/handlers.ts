import type { CapabilityType } from "../../../framework/modules/authorization/mod.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import { appendPreResponseHandler } from "effect/http/HttpEffect"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"

import { DatabaseFailure, omitUndefined, Uuid, uuidv7 } from "../../../framework/foundation/mod.ts"
import { ApprovalService } from "../../../framework/modules/approvals/mod.ts"
import {
  AuthService,
  ExternalProviderUnavailable,
  InvalidSessionToken,
  type Principal,
  StepUpProofRejected,
  StepUpRequired,
  StepUpService,
} from "../../../framework/modules/auth/mod.ts"
import {
  AuthorizationCapabilities,
  AuthorizationService,
  CapabilityDefinitions,
  applicationOf,
  ApplicationConsentRefused,
  ApplicationConsentService,
  ApplicationRates,
  ApplicationRefused,
  ApplicationService,
  ApplicationTooFast,
  RoleCannotBeLimited,
  DutyConflictOpen,
  DutyRuleService,
  EmergencyAccessService,
  CurrentAction,
  EmergencySignInService,
  SignInHistoryService,
  UpkeepService,
  RuleHistoryService,
  SecondFactorRequired,
  SecondFactorService,
  SignInLockService,
  SignInRulesService,
  AccessRequestService,
  MemberWorkService,
  AccessReviewService,
  RoleTemplateService,
  RoleService,
  TeamService,
} from "../../../framework/modules/authorization/mod.ts"
import {
  type ApiFailure,
  ApiSecondFactorRequired,
  ApiStepUpRequired,
  BaseApiErrorPolicy,
  ApiTooManyRequests,
  ForPeople,
  NeedsStepUp,
  apiErrorMapping,
  invalidRequest,
} from "../../../framework/modules/http/mod.ts"
import { ApplicationDeliveryService } from "../../../framework/modules/integrations/mod.ts"
import {
  IdentityCapabilities,
  type UserAccount,
  UserAccountNotFound,
  MembershipManagerService,
  UserAccountService,
} from "../../../framework/modules/identity/mod.ts"
import { FeaturesHttpHandlers } from "../../../framework/modules/features/mod.ts"
import { ListViewsHttpHandlers } from "../../../framework/modules/list-views/mod.ts"
import { IdentityProviderStatus } from "../authentication/oidc.ts"
import type { OidcAuthenticationConfiguration, OidcIssuerConfiguration } from "../config.ts"
import { ErpHttpHandlers } from "../modules.gen.ts"
import {
  ApiConflict,
  ApiForbidden,
  ApiServiceUnavailable,
  ApiUnauthorized,
  BearerAuth,
  CurrentPrincipal,
  CurrentRuntimeConfiguration,
  TumaataApi,
} from "./api.ts"
import { DocumentTemplateHandlers } from "./document-templates.ts"

// Transport policy for the framework routes composed here; each ERP module maps its own failures
// in its http.ts (ADR-0094).
const coreApiErrorPolicy = {
  ...BaseApiErrorPolicy,
  ApprovalAlreadyDecided: "conflict",
  ApprovalDraftNotFound: "not_found",
  ApprovalSimulationRequired: "conflict",
  ApprovalWithdrawalForbidden: "forbidden",
  ApprovalTakeBackForbidden: "forbidden",
  ApprovalDecisionUsed: "conflict",
  ApprovalQuestionForbidden: "forbidden",
  ApprovalQuestionNotFound: "not_found",
  ApprovalQuestionClosed: "conflict",
  ApprovalQuestionOpen: "conflict",
  ApproverNotDesignated: "conflict",
  ApproversAlreadyResolved: "conflict",
  ManagedMemberNotFound: "not_found",
  ManagerNotActiveMember: "conflict",
  SelfManagerForbidden: "conflict",
  ApprovalPolicyInvalid: "conflict",
  ApprovalRateMissing: "conflict",
  ApprovalPolicyNotFound: "conflict",
  DelegationAlreadyRevoked: "conflict",
  DelegationInvalid: "conflict",
  DelegationNotFound: "not_found",
  DistinctApproverRequired: "conflict",
  ApprovalRequestNotFound: "not_found",
  ApplicationAlreadyInstalled: "conflict",
  ApplicationConsentRefused: "conflict",
  ApplicationNotFound: "not_found",
  ApplicationRefused: "conflict",
  CapabilityAlreadyGranted: "conflict",
  RoleAlreadyGranted: "conflict",
  RoleCannotBeLimited: "conflict",
  GrantLegalEntityNotFound: "not_found",
  GrantWarehouseNotFound: "not_found",
  RoleGrantAlreadyRevoked: "conflict",
  GrantEndsInPast: "conflict",
  RoleGrantNotFound: "not_found",
  RoleInUse: "conflict",
  AccessRequestNotFound: "not_found",
  ApplicationDeliveryNotGivenUp: "not_found",
  AccessRequestRefused: "conflict",
  AccessReviewNotFound: "not_found",
  AccessReviewRefused: "conflict",
  RoleTemplateAdditionInvalid: "conflict",
  RoleTemplateNotFound: "not_found",
  DutyConflictOpen: "conflict",
  DutyExceptionNotFound: "not_found",
  DutyExceptionOwnerInvalid: "conflict",
  EmergencyReviewRefused: "conflict",
  EmergencyTooLong: "conflict",
  EmergencySignInNotFound: "not_found",
  EmergencySignInRefused: "conflict",
  ExternalProviderUnavailable: "service_unavailable",
  SignInLockNotFound: "not_found",
  SignInRulesFixed: "conflict",
  SignInRulesInvalid: "conflict",
  DutyRuleExists: "conflict",
  DutyRuleInvalid: "conflict",
  DutyRuleNotFound: "not_found",
  RoleNameTaken: "conflict",
  RoleNotFound: "not_found",
  SelfGrantForbidden: "conflict",
  SelfTeamMembershipForbidden: "conflict",
  TeamInUse: "conflict",
  TeamMemberAlreadyAdded: "conflict",
  TeamMemberNotFound: "not_found",
  TeamNameTaken: "conflict",
  TeamNotFound: "not_found",
  SelfApprovalForbidden: "conflict",
  ApprovalReasonRequired: "invalid_request",
  IdentityAuthorizationDenied: "forbidden",
  TenantTimeZoneUnknown: "service_unavailable",
  TenantMembershipAlreadyExists: "conflict",
  TenantMembershipNotActive: "conflict",
  TenantMembershipNotFound: "not_found",
  TenantMembershipUserAccountNotFound: "not_found",
  UserAccountAlreadyExists: "conflict",
  UserAccountNotFound: "not_found",
} as const

export type CoreApiFailure = ApiFailure<typeof coreApiErrorPolicy>

const coreApiMapping = apiErrorMapping(coreApiErrorPolicy)

export const toCoreApiError = (error: CoreApiFailure) =>
  error instanceof DutyConflictOpen
    ? // An administrator has to know which duties clash, and for whom, to give an exception (ADR-0199).
      new ApiConflict({ code: "DutyConflictOpen", dutyConflicts: error.conflicts })
    : error instanceof RoleCannotBeLimited
      ? // An administrator has to know which capabilities to move to a tenant-wide role (ADR-0187).
        new ApiConflict({ code: "RoleCannotBeLimited", capabilities: error.capabilities })
      : error instanceof ApplicationRefused
        ? // An administrator has to know which scopes to leave out (ADR-0311).
          new ApiConflict({
            code: error.reason,
            capabilities: error.capabilities,
            ...omitUndefined({ events: error.events, reports: error.reports }),
          })
        : error instanceof ApplicationConsentRefused
          ? new ApiConflict({ code: error.reason })
          : coreApiMapping.toApiError(error)

const coreApiEffect = <A, E extends CoreApiFailure, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError(toCoreApiError))

const toOidcAuthConfiguration = (issuer: OidcIssuerConfiguration) => ({
  profile: "oidc" as const,
  issuerUrl: issuer.issuerUrl,
  clientId: issuer.clientId,
  authorizationEndpoint: issuer.authorizationEndpoint,
  tokenEndpoint: issuer.tokenEndpoint,
  redirectUri: issuer.redirectUri,
  scopes: issuer.scopes,
})

/** The access token of a request that BearerAuth let through. */
const bearerToken = (headers: Readonly<Record<string, string | undefined>>) =>
  (headers["authorization"] ?? "").slice("Bearer ".length)

const AuthenticationHandlers = HttpApiBuilder.group(TumaataApi, "Authentication", (handlers) =>
  Effect.gen(function* () {
    const auth = yield* AuthService
    const userAccounts = yield* UserAccountService
    const authorization = yield* AuthorizationService
    const stepUps = yield* StepUpService
    const configuration = yield* CurrentRuntimeConfiguration
    const status = yield* Effect.serviceOption(IdentityProviderStatus)

    /** Where to sign in now: at the emergency issuer only while the normal one does not answer. */
    const signInIssuer = ({ emergency, ...normal }: OidcAuthenticationConfiguration) =>
      emergency === undefined || Option.isNone(status)
        ? Effect.succeed(normal)
        : Effect.map(status.value.available, (available) => (available ? normal : emergency))

    return handlers
      .handle("config", () => {
        const authentication = configuration.authentication

        if (authentication?.profile === "oidc") {
          return Effect.map(signInIssuer(authentication), toOidcAuthConfiguration)
        }

        if (authentication?.profile === "transitional-local") {
          return Effect.succeed({ profile: "transitional-local" as const, scopes: [] as const })
        }

        return Effect.fail(new ApiServiceUnavailable({ code: "service_unavailable" }))
      })
      .handle("devLogin", () => {
        const authentication = configuration.authentication

        if (authentication?.profile !== "transitional-local") {
          return Effect.fail(new ApiForbidden({ code: "forbidden" }))
        }

        const account =
          authentication.userAccountId === undefined &&
          authentication.userAccountEmail !== undefined
            ? Effect.map(userAccounts.list(), (accounts) =>
                accounts.find((candidate) => candidate.email === authentication.userAccountEmail),
              )
            : Effect.succeed(undefined)

        return Effect.gen(function* () {
          const resolved = yield* account
          const userAccountId = authentication.userAccountId ?? resolved?.id

          if (userAccountId === undefined) {
            return yield* Effect.fail(new ApiForbidden({ code: "forbidden" }))
          }

          return yield* auth.issueSession({ userAccountId, ttlSeconds: 3_600 })
        }).pipe(
          Effect.map(({ token, session }) => ({ token, expiresAt: session.expiresAt })),
          Effect.mapError((error) =>
            error instanceof ApiForbidden
              ? error
              : new ApiServiceUnavailable({ code: "service_unavailable" }),
          ),
        )
      })
      .handle("session", (request) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal
          const userAccount = yield* userAccounts.getById(principal.userAccountId)

          const accessible = yield* authorization.listAccessibleTenants({
            userAccountId: principal.userAccountId,
          })

          const memberships = accessible.filter(
            ({ tenantId }) => principal.tenantIds?.includes(tenantId) ?? true,
          )

          const requestedTenantId = request.headers["x-tenant-id"]

          const activeTenant =
            requestedTenantId === undefined
              ? (memberships[0] ?? null)
              : (memberships.find((membership) => membership.tenantId === requestedTenantId) ??
                null)

          if (requestedTenantId !== undefined && activeTenant === null) {
            return yield* Effect.fail(new ApiForbidden({ code: "forbidden" }))
          }

          const held =
            activeTenant === null
              ? { tenant: [], legalEntities: [], warehouses: [] }
              : yield* authorization.listEffectiveCapabilities({
                  userAccountId: principal.userAccountId,
                  tenantId: activeTenant.tenantId,
                })

          return {
            user: userAccount,
            memberships,
            activeTenant,
            capabilities: held.tenant,
            legalEntityCapabilities: held.legalEntities,
            warehouseCapabilities: held.warehouses,
          }
        }).pipe(
          Effect.mapError((error) =>
            error instanceof UserAccountNotFound
              ? new ApiUnauthorized({ code: "unauthorized" })
              : error instanceof ApiForbidden
                ? error
                : error instanceof DatabaseFailure
                  ? new ApiServiceUnavailable({ code: "service_unavailable" })
                  : invalidRequest(error),
          ),
        ),
      )
      .handle("stepUp", ({ payload }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal
          const { headers } = yield* HttpServerRequest.HttpServerRequest

          return yield* stepUps.prove({ principal, token: bearerToken(headers), ...payload })
        }).pipe(
          Effect.mapError((error) =>
            error instanceof DatabaseFailure || error instanceof ExternalProviderUnavailable
              ? new ApiServiceUnavailable({ code: "service_unavailable" })
              : new ApiConflict({
                  code:
                    error instanceof StepUpProofRejected ? `step_up_${error.reason}` : error._tag,
                }),
          ),
        ),
      )
      .handle("logout", () =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal
          yield* auth
            .revoke(principal.sessionId)
            .pipe(
              Effect.catch((error) =>
                error instanceof InvalidSessionToken
                  ? Effect.succeed(undefined)
                  : Effect.fail(error),
              ),
            )
        }).pipe(
          Effect.mapError((error) =>
            error instanceof DatabaseFailure
              ? new ApiServiceUnavailable({ code: "service_unavailable" })
              : new ApiUnauthorized({ code: "unauthorized" }),
          ),
        ),
      )
  }),
)

const decodeTenantHeader = Schema.decodeUnknownEffect(Uuid)

/** The tenant a request names, if any; a value that is no id is refused before anybody is let in. */
const tenantOf = (header: string | undefined) =>
  header === undefined ? Effect.succeed(undefined) : decodeTenantHeader(header)

/** Where somebody adds a second factor in the sign-in pages of ZITADEL. */
const secondFactorUrl = ({ issuerUrl, providerSessionId }: SecondFactorRequired) =>
  `${issuerUrl}/ui/v2/login/mfa/set?sessionId=${encodeURIComponent(providerSessionId)}&force=true&checkAfter=true`

/** How long an application waits, also in the header where a client looks for it (RFC 6585). */
const askToWait = ({ retryAfterSeconds }: ApplicationTooFast) =>
  appendPreResponseHandler((_request, response) =>
    Effect.succeed(
      HttpServerResponse.setHeader(response, "retry-after", String(retryAfterSeconds)),
    ),
  )

const toBearerError = Match.type<{ readonly _tag: string }>().pipe(
  Match.when(Match.instanceOf(ApiForbidden), (error) => error),
  Match.when(
    Match.instanceOf(SecondFactorRequired),
    (error) =>
      new ApiSecondFactorRequired({
        code: "second_factor_required",
        setUpUrl: secondFactorUrl(error),
      }),
  ),
  Match.when(
    Match.instanceOf(StepUpRequired),
    () => new ApiStepUpRequired({ code: "step_up_required" }),
  ),
  Match.when(
    Match.instanceOf(ApplicationTooFast),
    ({ retryAfterSeconds }) =>
      new ApiTooManyRequests({ code: "too_many_requests", retryAfterSeconds }),
  ),
  Match.when(
    Match.instanceOf(DatabaseFailure),
    () => new ApiServiceUnavailable({ code: "service_unavailable" }),
  ),
  Match.when(
    Match.instanceOf(ExternalProviderUnavailable),
    () => new ApiServiceUnavailable({ code: "service_unavailable" }),
  ),
  Match.orElse(() => new ApiUnauthorized({ code: "unauthorized" })),
)

/** What the record of emergency access says about this request (ADR-0245). */
const currentAction = Effect.map(HttpServerRequest.HttpServerRequest, ({ method, url }) => ({
  requestId: uuidv7(),
  method,
  path: new URL(url, "http://localhost").pathname,
}))

export const BearerAuthLive = Layer.effect(
  BearerAuth,
  Effect.gen(function* () {
    const auth = yield* AuthService
    const stepUps = yield* StepUpService
    const secondFactors = yield* SecondFactorService
    const rates = yield* ApplicationRates

    /** Counts a request of an application, and refuses what it cannot do for a person at all. */
    const limit = Effect.fnUntraced(function* (
      principal: Principal,
      tenantId: string | undefined,
      forPeople: boolean,
    ) {
      const applicationId = applicationOf(principal)

      if (applicationId === undefined || tenantId === undefined) return

      yield* rates
        .take({ tenantId, applicationId })
        .pipe(Effect.tapErrorTag("ApplicationTooFast", askToWait))

      if (principal.applicationId !== undefined && !forPeople) {
        return yield* Effect.fail(new ApiForbidden({ code: "forbidden" }))
      }
    })

    const admit = Effect.fnUntraced(function* (
      token: string,
      { needsStepUp, forPeople }: { readonly needsStepUp: boolean; readonly forPeople: boolean },
    ) {
      const { headers } = yield* HttpServerRequest.HttpServerRequest
      const tenantId = yield* tenantOf(headers["x-tenant-id"])
      const principal = yield* auth.authenticate(token, tenantId)
      yield* limit(principal, tenantId, forPeople)

      if (tenantId !== undefined) yield* secondFactors.require({ principal, tenantId })

      if (needsStepUp) yield* stepUps.require({ principal, token })

      return principal
    })

    return {
      bearer: (effect, { credential, endpoint }) =>
        effect.pipe(
          Effect.provideServiceEffect(
            CurrentPrincipal,
            admit(Redacted.value(credential), {
              needsStepUp: Context.get(endpoint.annotations, NeedsStepUp),
              forPeople: Context.get(endpoint.annotations, ForPeople),
            }).pipe(Effect.mapError(toBearerError)),
          ),
          Effect.provideServiceEffect(CurrentAction, currentAction),
        ),
    }
  }),
)

export const HealthHandlers = HttpApiBuilder.group(TumaataApi, "Health", (handlers) =>
  handlers.handle("health", () => Effect.succeed({ status: "ok" as const })),
)

const delegateLimit = 50

const toPerson = (account: UserAccount) => ({
  userAccountId: account.id,
  name: account.displayName ?? account.email,
  email: account.email,
})

export const UserAccountHandlers = HttpApiBuilder.group(TumaataApi, "UserAccounts", (handlers) =>
  Effect.gen(function* () {
    const authorization = yield* AuthorizationService
    const userAccounts = yield* UserAccountService

    return handlers
      .handle(
        "create",
        Effect.fn("Http.UserAccounts.create")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              const userAccount = yield* userAccounts.createForTenant({
                principal,
                tenantId: headers["x-tenant-id"],
                ...payload,
              })

              yield* authorization.addMember({
                userAccountId: userAccount.id,
                tenantId: headers["x-tenant-id"],
              })

              return userAccount
            }),
          )
        }),
      )
      .handle(
        "list",
        Effect.fn("Http.UserAccounts.list")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorization.authorize({
                principal,
                tenantId: headers["x-tenant-id"],
                capability: IdentityCapabilities.userAccountRead,
              })

              const members = yield* authorization.listMembers({
                tenantId: headers["x-tenant-id"],
                limit: 200,
              })

              return yield* userAccounts.getByIds(members.map((member) => member.userAccountId))
            }),
          )
        }),
      )
      .handle(
        "names",
        Effect.fn("Http.UserAccounts.names")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorization.authorize({
                principal,
                tenantId,
                capability: IdentityCapabilities.directoryRead,
              })

              // Suspended members keep their name: they still appear in past decisions.
              const members = yield* authorization.listMembers({
                tenantId,
                userAccountIds: payload.userAccountIds,
              })

              const accounts = yield* userAccounts.getByIds(
                members.map((member) => member.userAccountId),
              )

              return accounts.map(toPerson)
            }),
          )
        }),
      )
      .handle(
        "setDisplayName",
        Effect.fn("Http.UserAccounts.setDisplayName")(function* ({ payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(userAccounts.setDisplayName({ principal, ...payload }))
        }),
      )
      .handle(
        "get",
        Effect.fn("Http.UserAccounts.get")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorization.authorize({
                principal,
                tenantId: headers["x-tenant-id"],
                capability: IdentityCapabilities.userAccountRead,
              })
              yield* authorization.getMember({
                userAccountId: params.id,
                tenantId: headers["x-tenant-id"],
              })

              return yield* userAccounts.getById(params.id)
            }),
          )
        }),
      )
      .handle(
        "update",
        Effect.fn("Http.UserAccounts.update")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorization.authorize({
                principal,
                tenantId: headers["x-tenant-id"],
                capability: IdentityCapabilities.userAccountUpdate,
              })
              yield* authorization.getMember({
                userAccountId: params.id,
                tenantId: headers["x-tenant-id"],
              })

              return yield* userAccounts.update({ id: params.id, email: payload.email })
            }),
          )
        }),
      )
  }),
)

export const AuthorizationHandlers = HttpApiBuilder.group(TumaataApi, "Authorization", (handlers) =>
  Effect.gen(function* () {
    const authorization = yield* AuthorizationService

    const authorize = (
      principal: typeof CurrentPrincipal.Service,
      tenantId: string,
      capability: CapabilityType,
    ) => authorization.authorize({ principal, tenantId, capability })

    return handlers
      .handle(
        "addMember",
        Effect.fn("Http.Authorization.addMember")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorize(
                principal,
                headers["x-tenant-id"],
                AuthorizationCapabilities.tenantMembershipAdd,
              )

              return yield* authorization.addMember({
                userAccountId: payload.userAccountId,
                tenantId: headers["x-tenant-id"],
              })
            }),
          )
        }),
      )
      .handle(
        "listMembers",
        Effect.fn("Http.Authorization.listMembers")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorize(
                principal,
                headers["x-tenant-id"],
                AuthorizationCapabilities.tenantMembershipRead,
              )

              return yield* authorization.listMembers({
                tenantId: headers["x-tenant-id"],
                ...query,
              })
            }),
          )
        }),
      )
      .handle(
        "getMember",
        Effect.fn("Http.Authorization.getMember")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorize(
                principal,
                headers["x-tenant-id"],
                AuthorizationCapabilities.tenantMembershipRead,
              )

              return yield* authorization.getMember({
                userAccountId: params.userAccountId,
                tenantId: headers["x-tenant-id"],
              })
            }),
          )
        }),
      )
      .handle(
        "listDirectGrants",
        Effect.fn("Http.Authorization.listDirectGrants")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorize(
                principal,
                headers["x-tenant-id"],
                AuthorizationCapabilities.tenantMembershipRead,
              )
              yield* authorize(
                principal,
                headers["x-tenant-id"],
                AuthorizationCapabilities.capabilityGrant,
              )

              return yield* authorization.listDirectGrants({
                userAccountId: params.userAccountId,
                tenantId: headers["x-tenant-id"],
              })
            }),
          )
        }),
      )
      .handle(
        "listCapabilityDefinitions",
        Effect.fn("Http.Authorization.listCapabilityDefinitions")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorize(
                principal,
                headers["x-tenant-id"],
                AuthorizationCapabilities.capabilityGrant,
              )

              return CapabilityDefinitions
            }),
          )
        }),
      )
      .handle(
        "suspendMember",
        Effect.fn("Http.Authorization.suspendMember")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorize(
                principal,
                headers["x-tenant-id"],
                AuthorizationCapabilities.tenantMembershipSuspend,
              )

              return yield* authorization.suspendMember({
                userAccountId: params.userAccountId,
                tenantId: headers["x-tenant-id"],
              })
            }),
          )
        }),
      )
      .handle(
        "activateMember",
        Effect.fn("Http.Authorization.activateMember")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorize(
                principal,
                headers["x-tenant-id"],
                AuthorizationCapabilities.tenantMembershipActivate,
              )

              return yield* authorization.activateMember({
                userAccountId: params.userAccountId,
                tenantId: headers["x-tenant-id"],
              })
            }),
          )
        }),
      )
      .handle(
        "removeMember",
        Effect.fn("Http.Authorization.removeMember")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorize(
                principal,
                headers["x-tenant-id"],
                AuthorizationCapabilities.tenantMembershipRemove,
              )

              return yield* authorization.removeMember({
                userAccountId: params.userAccountId,
                tenantId: headers["x-tenant-id"],
              })
            }),
          )
        }),
      )
      .handle(
        "grant",
        Effect.fn("Http.Authorization.grant")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              yield* authorize(
                principal,
                headers["x-tenant-id"],
                AuthorizationCapabilities.capabilityGrant,
              )

              return yield* authorization.grant({
                userAccountId: payload.userAccountId,
                tenantId: headers["x-tenant-id"],
                capability: payload.capability,
                grantedBy: principal.userAccountId,
              })
            }),
          )
        }),
      )
  }),
)

export const DutyRuleHandlers = HttpApiBuilder.group(TumaataApi, "DutyRules", (handlers) =>
  Effect.gen(function* () {
    const duties = yield* DutyRuleService

    return handlers
      .handle(
        "listDutyRules",
        Effect.fn("Http.DutyRules.listDutyRules")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(duties.list({ principal, tenantId: headers["x-tenant-id"] }))
        }),
      )
      .handle(
        "createDutyRule",
        Effect.fn("Http.DutyRules.createDutyRule")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            duties.create({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "removeDutyRule",
        Effect.fn("Http.DutyRules.removeDutyRule")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            duties.remove({
              principal,
              tenantId: headers["x-tenant-id"],
              ruleId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "giveDutyException",
        Effect.fn("Http.DutyRules.giveDutyException")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            duties.giveException({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "endDutyException",
        Effect.fn("Http.DutyRules.endDutyException")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            duties.endException({
              principal,
              tenantId: headers["x-tenant-id"],
              exceptionId: params.id,
            }),
          )
        }),
      )
      .handle(
        "listDutyConflicts",
        Effect.fn("Http.DutyRules.listDutyConflicts")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            duties.conflicts({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
  }),
)

export const AccessReviewHandlers = HttpApiBuilder.group(TumaataApi, "AccessReviews", (handlers) =>
  Effect.gen(function* () {
    const service = yield* AccessReviewService

    return handlers
      .handle(
        "listAccessReviews",
        Effect.fn("Http.AccessReviews.listAccessReviews")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(service.list({ principal, tenantId: headers["x-tenant-id"] }))
        }),
      )
      .handle(
        "openAccessReview",
        Effect.fn("Http.AccessReviews.openAccessReview")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            service.open({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "listMyAccessReviewItems",
        Effect.fn("Http.AccessReviews.listMyAccessReviewItems")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(service.mine({ principal, tenantId: headers["x-tenant-id"] }))
        }),
      )
      .handle(
        "listAccessReviewItems",
        Effect.fn("Http.AccessReviews.listAccessReviewItems")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            service.items({ principal, tenantId: headers["x-tenant-id"], reviewId: params.id }),
          )
        }),
      )
      .handle(
        "closeAccessReview",
        Effect.fn("Http.AccessReviews.closeAccessReview")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            service.close({ principal, tenantId: headers["x-tenant-id"], reviewId: params.id }),
          )
        }),
      )
      .handle(
        "answerAccessReviewItem",
        Effect.fn("Http.AccessReviews.answerAccessReviewItem")(function* ({
          headers,
          params,
          payload,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            service.answer({
              principal,
              tenantId: headers["x-tenant-id"],
              itemId: params.id,
              ...payload,
            }),
          )
        }),
      )
  }),
)

export const RoleTemplateHandlers = HttpApiBuilder.group(TumaataApi, "RoleTemplates", (handlers) =>
  Effect.gen(function* () {
    const service = yield* RoleTemplateService

    return handlers
      .handle(
        "listRoleTemplates",
        Effect.fn("Http.RoleTemplates.listRoleTemplates")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            service.catalog({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "copyRoleTemplate",
        Effect.fn("Http.RoleTemplates.copyRoleTemplate")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            service.copy({
              principal,
              tenantId: headers["x-tenant-id"],
              template: params.key,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "compareRoleTemplate",
        Effect.fn("Http.RoleTemplates.compareRoleTemplate")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            service.difference({ principal, tenantId: headers["x-tenant-id"], roleId: params.id }),
          )
        }),
      )
      .handle(
        "acceptRoleTemplate",
        Effect.fn("Http.RoleTemplates.acceptRoleTemplate")(function* ({
          headers,
          params,
          payload,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            service.accept({
              principal,
              tenantId: headers["x-tenant-id"],
              roleId: params.id,
              ...payload,
            }),
          )
        }),
      )
  }),
)

export const MemberWorkHandlers = HttpApiBuilder.group(TumaataApi, "MemberWork", (handlers) =>
  Effect.gen(function* () {
    const work = yield* MemberWorkService

    return handlers.handle(
      "getMemberWork",
      Effect.fn("Http.MemberWork.getMemberWork")(function* ({ headers, params }) {
        const principal = yield* CurrentPrincipal

        return yield* coreApiEffect(
          work.read({
            principal,
            tenantId: headers["x-tenant-id"],
            userAccountId: params.userAccountId,
          }),
        )
      }),
    )
  }),
)

export const AccessRequestHandlers = HttpApiBuilder.group(
  TumaataApi,
  "AccessRequests",
  (handlers) =>
    Effect.gen(function* () {
      const requests = yield* AccessRequestService

      return handlers
        .handle(
          "listRolesToAskFor",
          Effect.fn("Http.AccessRequests.listRolesToAskFor")(function* ({ headers }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              requests.roles({ principal, tenantId: headers["x-tenant-id"] }),
            )
          }),
        )
        .handle(
          "listMyAccessRequests",
          Effect.fn("Http.AccessRequests.listMyAccessRequests")(function* ({ headers }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              requests.mine({ principal, tenantId: headers["x-tenant-id"] }),
            )
          }),
        )
        .handle(
          "listWaitingAccessRequests",
          Effect.fn("Http.AccessRequests.listWaitingAccessRequests")(function* ({ headers }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              requests.waiting({ principal, tenantId: headers["x-tenant-id"] }),
            )
          }),
        )
        .handle(
          "askAccess",
          Effect.fn("Http.AccessRequests.askAccess")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              requests.ask({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "withdrawAccessRequest",
          Effect.fn("Http.AccessRequests.withdrawAccessRequest")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              requests.withdraw({
                principal,
                tenantId: headers["x-tenant-id"],
                requestId: params.id,
              }),
            )
          }),
        )
        .handle(
          "grantAccessRequest",
          Effect.fn("Http.AccessRequests.grantAccessRequest")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              requests.grant({
                principal,
                tenantId: headers["x-tenant-id"],
                requestId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "declineAccessRequest",
          Effect.fn("Http.AccessRequests.declineAccessRequest")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              requests.decline({
                principal,
                tenantId: headers["x-tenant-id"],
                requestId: params.id,
                ...payload,
              }),
            )
          }),
        )
    }),
)

export const EmergencyAccessHandlers = HttpApiBuilder.group(
  TumaataApi,
  "EmergencyAccess",
  (handlers) =>
    Effect.gen(function* () {
      const emergencies = yield* EmergencyAccessService

      return handlers
        .handle(
          "listEmergencyAccess",
          Effect.fn("Http.EmergencyAccess.listEmergencyAccess")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal
            const { toReview, ...page } = query

            return yield* coreApiEffect(
              emergencies.list({
                principal,
                tenantId: headers["x-tenant-id"],
                toReview: toReview === "true",
                ...page,
              }),
            )
          }),
        )
        .handle(
          "giveEmergencyAccess",
          Effect.fn("Http.EmergencyAccess.giveEmergencyAccess")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.give({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "listEmergencyActions",
          Effect.fn("Http.EmergencyAccess.listEmergencyActions")(function* ({
            headers,
            params,
            query,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.actions({
                principal,
                tenantId: headers["x-tenant-id"],
                grantId: params.id,
                ...query,
              }),
            )
          }),
        )
        .handle(
          "reviewEmergencyAccess",
          Effect.fn("Http.EmergencyAccess.reviewEmergencyAccess")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.review({
                principal,
                tenantId: headers["x-tenant-id"],
                grantId: params.id,
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "getAccessPolicy",
          Effect.fn("Http.EmergencyAccess.getAccessPolicy")(function* ({ headers }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.policy({ principal, tenantId: headers["x-tenant-id"] }),
            )
          }),
        )
        .handle(
          "setAccessPolicy",
          Effect.fn("Http.EmergencyAccess.setAccessPolicy")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.setPolicy({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
    }),
)

export const SignInRulesHandlers = HttpApiBuilder.group(TumaataApi, "SignInRules", (handlers) =>
  Effect.gen(function* () {
    const signInRules = yield* SignInRulesService

    return handlers
      .handle(
        "getSignInRules",
        Effect.fn("Http.SignInRules.getSignInRules")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            signInRules.read({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "changeSignInRules",
        Effect.fn("Http.SignInRules.changeSignInRules")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            signInRules.change({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
  }),
)

export const SignInLockHandlers = HttpApiBuilder.group(TumaataApi, "SignInLocks", (handlers) =>
  Effect.gen(function* () {
    const locks = yield* SignInLockService

    return handlers
      .handle(
        "listSignInLocks",
        Effect.fn("Http.SignInLocks.listSignInLocks")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(locks.list({ principal, tenantId: headers["x-tenant-id"] }))
        }),
      )
      .handle(
        "openSignInLock",
        Effect.fn("Http.SignInLocks.openSignInLock")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            locks.open({ principal, tenantId: headers["x-tenant-id"], ...params }),
          )
        }),
      )
  }),
)

export const SignInHistoryHandlers = HttpApiBuilder.group(TumaataApi, "SignInHistory", (handlers) =>
  Effect.gen(function* () {
    const history = yield* SignInHistoryService

    return handlers.handle(
      "listSignIns",
      Effect.fn("Http.SignInHistory.listSignIns")(function* ({ headers, query }) {
        const principal = yield* CurrentPrincipal

        return yield* coreApiEffect(
          history.list({ principal, tenantId: headers["x-tenant-id"], ...query }),
        )
      }),
    )
  }),
)

export const RuleHistoryHandlers = HttpApiBuilder.group(TumaataApi, "RuleHistory", (handlers) =>
  Effect.gen(function* () {
    const history = yield* RuleHistoryService

    return handlers.handle(
      "listRuleChanges",
      Effect.fn("Http.RuleHistory.listRuleChanges")(function* ({ headers, query }) {
        const principal = yield* CurrentPrincipal

        return yield* coreApiEffect(
          history.list({ principal, tenantId: headers["x-tenant-id"], ...query }),
        )
      }),
    )
  }),
)

export const ApplicationHandlers = HttpApiBuilder.group(TumaataApi, "Applications", (handlers) =>
  Effect.gen(function* () {
    const applications = yield* ApplicationService
    const consents = yield* ApplicationConsentService
    const userAccounts = yield* UserAccountService
    const deliveries = yield* ApplicationDeliveryService
    const { applicationEventKeys = [] } = yield* CurrentRuntimeConfiguration

    return handlers
      .handle(
        "listApplications",
        Effect.fn("Http.Applications.listApplications")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            applications.list({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "installApplication",
        Effect.fn("Http.Applications.installApplication")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            applications.install({ ...payload, principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "changeApplication",
        Effect.fn("Http.Applications.changeApplication")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            applications.change({
              ...payload,
              principal,
              tenantId: headers["x-tenant-id"],
              applicationId: params.id,
            }),
          )
        }),
      )
      .handle("listEventKeys", () => Effect.succeed(applicationEventKeys))
      .handle(
        "listApplicationDeliveries",
        Effect.fn("Http.Applications.listApplicationDeliveries")(function* ({
          headers,
          params,
          query,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            deliveries.list({
              ...query,
              principal,
              tenantId: headers["x-tenant-id"],
              applicationId: params.id,
            }),
          )
        }),
      )
      .handle(
        "repeatApplicationDelivery",
        Effect.fn("Http.Applications.repeatApplicationDelivery")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            deliveries.repeat({
              principal,
              tenantId: headers["x-tenant-id"],
              deliveryId: params.id,
            }),
          )
        }),
      )
      .handle(
        "listApplicationChanges",
        Effect.fn("Http.Applications.listApplicationChanges")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            consents.changes({
              principal,
              tenantId: headers["x-tenant-id"],
              applicationId: params.id,
            }),
          )
        }),
      )
      .handle(
        "listApplicationPeople",
        Effect.fn("Http.Applications.listApplicationPeople")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            Effect.gen(function* () {
              const agreed = yield* consents.people({
                principal,
                tenantId: headers["x-tenant-id"],
              })

              const accounts = yield* userAccounts.getByIds(
                agreed.map(({ userAccountId }) => userAccountId),
              )

              const byId = new Map(accounts.map((account) => [account.id, toPerson(account)]))

              return agreed.flatMap((person) => {
                const account = byId.get(person.userAccountId)

                return account === undefined ? [] : [{ ...person, ...account }]
              })
            }),
          )
        }),
      )
      .handle(
        "listMyApplications",
        Effect.fn("Http.Applications.listMyApplications")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            consents.list({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "agreeToApplication",
        Effect.fn("Http.Applications.agreeToApplication")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            consents.agree({
              ...payload,
              principal,
              tenantId: headers["x-tenant-id"],
              applicationId: params.id,
            }),
          )
        }),
      )
      .handle(
        "endMyApplication",
        Effect.fn("Http.Applications.endMyApplication")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            consents.end({
              principal,
              tenantId: headers["x-tenant-id"],
              applicationId: params.id,
            }),
          )
        }),
      )
      .handle(
        "listMyApplicationChanges",
        Effect.fn("Http.Applications.listMyApplicationChanges")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            consents.changesForMe({
              principal,
              tenantId: headers["x-tenant-id"],
              applicationId: params.id,
            }),
          )
        }),
      )
      .handle(
        "removeApplication",
        Effect.fn("Http.Applications.removeApplication")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            applications.remove({
              ...payload,
              principal,
              tenantId: headers["x-tenant-id"],
              applicationId: params.id,
            }),
          )
        }),
      )
  }),
)

export const UpkeepHandlers = HttpApiBuilder.group(TumaataApi, "Upkeep", (handlers) =>
  Effect.gen(function* () {
    const upkeep = yield* UpkeepService

    return handlers.handle(
      "getUpkeep",
      Effect.fn("Http.Upkeep.getUpkeep")(function* ({ headers }) {
        const principal = yield* CurrentPrincipal

        return yield* coreApiEffect(upkeep.read({ principal, tenantId: headers["x-tenant-id"] }))
      }),
    )
  }),
)

export const EmergencySignInHandlers = HttpApiBuilder.group(
  TumaataApi,
  "EmergencySignIn",
  (handlers) =>
    Effect.gen(function* () {
      const emergencies = yield* EmergencySignInService

      return handlers
        .handle(
          "getEmergencySignInSetup",
          Effect.fn("Http.EmergencySignIn.getEmergencySignInSetup")(function* ({ headers }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.setup({ principal, tenantId: headers["x-tenant-id"] }),
            )
          }),
        )
        .handle(
          "designateEmergencyAccount",
          Effect.fn("Http.EmergencySignIn.designateEmergencyAccount")(function* ({
            headers,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.designate({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "endEmergencyAccount",
          Effect.fn("Http.EmergencySignIn.endEmergencyAccount")(function* ({ headers, params }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.end({ principal, tenantId: headers["x-tenant-id"], id: params.id }),
            )
          }),
        )
        .handle(
          "getOwnEmergencyAccount",
          Effect.fn("Http.EmergencySignIn.getOwnEmergencyAccount")(function* ({ headers }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.own({ principal, tenantId: headers["x-tenant-id"] }),
            )
          }),
        )
        .handle(
          "acceptEmergencyAccount",
          Effect.fn("Http.EmergencySignIn.acceptEmergencyAccount")(function* ({ headers }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.accept({ principal, tenantId: headers["x-tenant-id"] }),
            )
          }),
        )
        .handle(
          "openEmergencyWindow",
          Effect.fn("Http.EmergencySignIn.openEmergencyWindow")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.openWindow({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "closeEmergencyWindow",
          Effect.fn("Http.EmergencySignIn.closeEmergencyWindow")(function* ({ headers }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.closeWindow({ principal, tenantId: headers["x-tenant-id"] }),
            )
          }),
        )
        .handle(
          "listEmergencySignIns",
          Effect.fn("Http.EmergencySignIn.listEmergencySignIns")(function* ({ headers, query }) {
            const principal = yield* CurrentPrincipal
            const { toReview, ...page } = query

            return yield* coreApiEffect(
              emergencies.list({
                principal,
                tenantId: headers["x-tenant-id"],
                toReview: toReview === "true",
                ...page,
              }),
            )
          }),
        )
        .handle(
          "reviewEmergencySignIn",
          Effect.fn("Http.EmergencySignIn.reviewEmergencySignIn")(function* ({
            headers,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              emergencies.review({
                principal,
                tenantId: headers["x-tenant-id"],
                id: params.id,
                ...payload,
              }),
            )
          }),
        )
    }),
)

export const RoleHandlers = HttpApiBuilder.group(TumaataApi, "Roles", (handlers) =>
  Effect.gen(function* () {
    const roles = yield* RoleService

    return handlers
      .handle(
        "listRoles",
        Effect.fn("Http.Roles.listRoles")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            roles.list({
              principal,
              tenantId: headers["x-tenant-id"],
            }),
          )
        }),
      )
      .handle(
        "createRole",
        Effect.fn("Http.Roles.createRole")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            roles.create({
              principal,
              tenantId: headers["x-tenant-id"],
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "updateRole",
        Effect.fn("Http.Roles.updateRole")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            roles.update({
              principal,
              tenantId: headers["x-tenant-id"],
              roleId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "removeRole",
        Effect.fn("Http.Roles.removeRole")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            roles.remove({
              principal,
              tenantId: headers["x-tenant-id"],
              roleId: params.id,
            }),
          )
        }),
      )
      .handle(
        "grantRole",
        Effect.fn("Http.Roles.grantRole")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            roles.grant({
              principal,
              tenantId: headers["x-tenant-id"],
              roleId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listRoleGrants",
        Effect.fn("Http.Roles.listRoleGrants")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            roles.listGrants({
              principal,
              tenantId: headers["x-tenant-id"],
              ...query,
            }),
          )
        }),
      )
      .handle(
        "revokeRoleGrant",
        Effect.fn("Http.Roles.revokeRoleGrant")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            roles.revoke({
              principal,
              tenantId: headers["x-tenant-id"],
              grantId: params.id,
            }),
          )
        }),
      )
      .handle(
        "getMemberAccess",
        Effect.fn("Http.Roles.getMemberAccess")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            roles.memberAccess({
              principal,
              tenantId: headers["x-tenant-id"],
              userAccountId: params.userAccountId,
            }),
          )
        }),
      )
  }),
)

export const TeamHandlers = HttpApiBuilder.group(TumaataApi, "Teams", (handlers) =>
  Effect.gen(function* () {
    const teams = yield* TeamService

    return handlers
      .handle(
        "listTeams",
        Effect.fn("Http.Teams.listTeams")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            teams.list({
              principal,
              tenantId: headers["x-tenant-id"],
            }),
          )
        }),
      )
      .handle(
        "createTeam",
        Effect.fn("Http.Teams.createTeam")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            teams.create({
              principal,
              tenantId: headers["x-tenant-id"],
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "updateTeam",
        Effect.fn("Http.Teams.updateTeam")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            teams.update({
              principal,
              tenantId: headers["x-tenant-id"],
              teamId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "removeTeam",
        Effect.fn("Http.Teams.removeTeam")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            teams.remove({
              principal,
              tenantId: headers["x-tenant-id"],
              teamId: params.id,
            }),
          )
        }),
      )
      .handle(
        "listTeamMembers",
        Effect.fn("Http.Teams.listTeamMembers")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            teams.listMembers({
              principal,
              tenantId: headers["x-tenant-id"],
              teamId: params.id,
            }),
          )
        }),
      )
      .handle(
        "addTeamMember",
        Effect.fn("Http.Teams.addTeamMember")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            teams.addMember({
              principal,
              tenantId: headers["x-tenant-id"],
              teamId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "removeTeamMember",
        Effect.fn("Http.Teams.removeTeamMember")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            teams.removeMember({
              principal,
              tenantId: headers["x-tenant-id"],
              teamId: params.id,
              userAccountId: params.userAccountId,
            }),
          )
        }),
      )
  }),
)

export const MembershipManagerHandlers = HttpApiBuilder.group(
  TumaataApi,
  "MembershipManagers",
  (handlers) =>
    Effect.gen(function* () {
      const managers = yield* MembershipManagerService

      return handlers
        .handle(
          "listManagers",
          Effect.fn("Http.MembershipManagers.listManagers")(function* ({ headers }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              managers.list({ principal, tenantId: headers["x-tenant-id"] }),
            )
          }),
        )
        .handle(
          "setManager",
          Effect.fn("Http.MembershipManagers.setManager")(function* ({ headers, params, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* coreApiEffect(
              managers.set({
                principal,
                tenantId: headers["x-tenant-id"],
                userAccountId: params.userAccountId,
                managerId: payload.managerId,
              }),
            )
          }),
        )
    }),
)

const unknownTenantDay = { date: "1970-01-01", timeZone: "UTC" }

export const ApprovalHandlers = HttpApiBuilder.group(TumaataApi, "Approvals", (handlers) =>
  Effect.gen(function* () {
    const auth = yield* AuthService
    const approvals = yield* ApprovalService
    const authorization = yield* AuthorizationService
    const userAccounts = yield* UserAccountService

    return handlers
      .handle(
        "listApprovalPolicies",
        Effect.fn("Http.Approvals.listApprovalPolicies")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.listPolicies({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "configureApprovalPolicy",
        Effect.fn("Http.Approvals.configureApprovalPolicy")(function* ({
          headers,
          params,
          payload,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.configurePolicy({
              principal,
              tenantId: headers["x-tenant-id"],
              subjectType: params.subjectType,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "followGeneralApprovalPolicy",
        Effect.fn("Http.Approvals.followGeneralApprovalPolicy")(function* ({
          headers,
          params,
          payload,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.followGeneralPolicy({
              principal,
              tenantId: headers["x-tenant-id"],
              ...params,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "setApprovalExceptionTeam",
        Effect.fn("Http.Approvals.setApprovalExceptionTeam")(function* ({
          headers,
          params,
          payload,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.setExceptionTeam({
              principal,
              tenantId: headers["x-tenant-id"],
              subjectType: params.subjectType,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listApprovalResolvers",
        Effect.fn("Http.Approvals.listApprovalResolvers")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.listResolvers({ principal, tenantId: headers["x-tenant-id"] }),
          )
        }),
      )
      .handle(
        "simulateApprovalPolicy",
        Effect.fn("Http.Approvals.simulateApprovalPolicy")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.simulatePolicy({
              principal,
              tenantId: headers["x-tenant-id"],
              draftId: params.id,
            }),
          )
        }),
      )
      .handle(
        "activateApprovalPolicy",
        Effect.fn("Http.Approvals.activateApprovalPolicy")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.activatePolicy({
              principal,
              tenantId: headers["x-tenant-id"],
              draftId: params.id,
            }),
          )
        }),
      )
      .handle(
        "resolveApprovers",
        Effect.fn("Http.Approvals.resolveApprovers")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.resolveApprovers({
              principal,
              tenantId: headers["x-tenant-id"],
              requestId: params.id,
            }),
          )
        }),
      )
      .handle(
        "withdrawApprovalRequest",
        Effect.fn("Http.Approvals.withdrawApprovalRequest")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.withdraw({
              principal,
              tenantId: headers["x-tenant-id"],
              requestId: params.id,
            }),
          )
        }),
      )
      .handle(
        "takeBackApprovalDecision",
        Effect.fn("Http.Approvals.takeBackApprovalDecision")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.takeBackDecision({
              principal,
              tenantId: headers["x-tenant-id"],
              requestId: params.id,
            }),
          )
        }),
      )
      .handle(
        "askApprovalQuestion",
        Effect.fn("Http.Approvals.askApprovalQuestion")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.askQuestion({
              principal,
              tenantId: headers["x-tenant-id"],
              requestId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "listApprovalQuestionsToAnswer",
        Effect.fn("Http.Approvals.listApprovalQuestionsToAnswer")(function* ({ headers }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.questionsToAnswer({
              principal,
              tenantId: headers["x-tenant-id"],
            }),
          )
        }),
      )
      .handle(
        "answerApprovalQuestion",
        Effect.fn("Http.Approvals.answerApprovalQuestion")(function* ({
          headers,
          params,
          payload,
        }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.answerQuestion({
              principal,
              tenantId: headers["x-tenant-id"],
              questionId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "takeBackApprovalQuestion",
        Effect.fn("Http.Approvals.takeBackApprovalQuestion")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.takeBackQuestion({
              principal,
              tenantId: headers["x-tenant-id"],
              questionId: params.id,
            }),
          )
        }),
      )
      .handle(
        "getMyApprovalDay",
        Effect.fn("Http.Approvals.getMyApprovalDay")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]

          return yield* coreApiEffect(
            Effect.gen(function* () {
              // A tenant that does not exist has no members, so the service refuses the caller.
              const today = (yield* auth.currentTenantDay(tenantId)) ?? unknownTenantDay

              return yield* approvals.personDay({
                principal,
                tenantId,
                date: query.date ?? today.date,
                timeZone: today.timeZone,
              })
            }),
          )
        }),
      )
      .handle(
        "listApprovalRequests",
        Effect.fn("Http.Approvals.listApprovalRequests")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.list({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "decideApprovalRequest",
        Effect.fn("Http.Approvals.decideApprovalRequest")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.decide({
              principal,
              tenantId: headers["x-tenant-id"],
              requestId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "createApprovalDelegation",
        Effect.fn("Http.Approvals.createApprovalDelegation")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.createDelegation({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "revokeApprovalDelegation",
        Effect.fn("Http.Approvals.revokeApprovalDelegation")(function* ({ headers, params }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.revokeDelegation({
              principal,
              tenantId: headers["x-tenant-id"],
              delegationId: params.id,
            }),
          )
        }),
      )
      .handle(
        "listApprovalDelegates",
        Effect.fn("Http.Approvals.listApprovalDelegates")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal
          const tenantId = headers["x-tenant-id"]

          return yield* coreApiEffect(
            Effect.gen(function* () {
              // A delegation hands over what its maker holds, so only a holder sees the list.
              yield* authorization.authorize({
                principal,
                tenantId,
                capability: query.capability,
              })

              const accounts = yield* userAccounts.getByIds(
                yield* authorization.listActiveMemberIds(tenantId),
              )

              const search = query.search?.toLowerCase() ?? ""

              const people = accounts
                .flatMap((account) =>
                  account.status === "active" &&
                  account.id !== principal.userAccountId &&
                  (account.email.includes(search) ||
                    account.displayName?.toLowerCase().includes(search) === true)
                    ? [toPerson(account)]
                    : [],
                )
                .toSorted((left, right) => left.name.localeCompare(right.name))

              return { people: people.slice(0, delegateLimit), more: people.length > delegateLimit }
            }),
          )
        }),
      )
      .handle(
        "listApprovalDelegations",
        Effect.fn("Http.Approvals.listApprovalDelegations")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* coreApiEffect(
            approvals.listDelegations({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
  }),
)

export const ApiHandlers = Layer.mergeAll(
  AuthenticationHandlers,
  HealthHandlers,
  UserAccountHandlers,
  AuthorizationHandlers,
  RoleHandlers,
  DutyRuleHandlers,
  EmergencyAccessHandlers,
  EmergencySignInHandlers,
  SignInRulesHandlers,
  SignInLockHandlers,
  SignInHistoryHandlers,
  UpkeepHandlers,
  RuleHistoryHandlers,
  ApplicationHandlers,
  AccessReviewHandlers,
  AccessRequestHandlers,
  MemberWorkHandlers,
  RoleTemplateHandlers,
  TeamHandlers,
  MembershipManagerHandlers,
  ApprovalHandlers,
  DocumentTemplateHandlers,
  FeaturesHttpHandlers,
  ListViewsHttpHandlers,
  ...ErpHttpHandlers,
)
