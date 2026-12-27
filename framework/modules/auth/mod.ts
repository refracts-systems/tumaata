export {
  AuthService,
  CreateTenantInput,
  EmergencyAdmission,
  EmergencyIssuer,
  ExternalIdentity,
  IdentityProvider,
  IssueSessionInput,
  Principal,
  Session,
  Tenant,
} from "./src/contract.ts"

export type {
  AuthService as AuthServiceContract,
  ExternalIdentity as ExternalIdentityType,
  IdentityProvider as IdentityProviderContract,
  IssuedSession,
  Principal as PrincipalType,
  Session as SessionType,
  Tenant as TenantType,
} from "./src/contract.ts"

export {
  ExternalProviderUnavailable,
  InvalidExternalAssertion,
  InvalidSessionToken,
  SessionUserAccountDisabled,
  SessionUserAccountNotFound,
  TenantAlreadyExists,
  TenantTimeZoneUnknown,
} from "./src/errors.ts"

export { AuthLive, makeAuthTestLayer } from "./src/layers.ts"

export { makeAuthService } from "./src/service.ts"
