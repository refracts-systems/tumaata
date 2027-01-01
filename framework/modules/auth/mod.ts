export {
  ApplicationAdmission,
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
  StepUpProofRejected,
  StepUpRequired,
  TenantAlreadyExists,
  TenantTimeZoneUnknown,
} from "./src/errors.ts"

export { AuthLive, makeAuthTestLayer } from "./src/layers.ts"

export { makeAuthService } from "./src/service.ts"

export {
  type ProviderSignInRules,
  type SignInRulesChange,
  SignInRulesProvider,
  type SignInRulesProvider as SignInRulesProviderContract,
} from "./src/sign-in-rules.ts"

export {
  makeStepUpService,
  type SignInProof,
  SignInProofReader,
  type SignInProofReader as SignInProofReaderContract,
  StepUpLive,
  StepUpNotRequired,
  StepUpService,
} from "./src/step-up.ts"

export {
  importSigningKey,
  InvalidTokenFormat,
  isJsonObject,
  isSignedBy,
  isSigningKey,
  type PublicJwk,
  readUnverified,
  SigningAlgorithm,
  type UnverifiedToken,
} from "./src/signed-token.ts"
