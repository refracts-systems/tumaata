export { IdentityCapabilities } from "./src/capabilities.ts"

export {
  IdentityCreateUserAccountAction,
  IdentityTypedActionCatalog,
  IdentityTypedEventCatalog,
} from "./src/catalog.ts"

export {
  IdentityAccountAuthorizer,
  IdentityEventPublisher,
  IdentityPrincipal,
  UserAccountCreatedEvent,
  UserAccountCreatedEventPayload,
} from "./src/events.ts"

export {
  BindExternalSubjectInput,
  CreateUserAccountForTenantInput,
  CreateUserAccountInput,
  DisplayName,
  ExternalSubject,
  SetDisplayNameInput,
  SetDisplayNamePayload,
  UpdateUserAccountInput,
  UserAccount,
  UserAccountAuthenticationState,
  UserAccountService,
  UserAccountStatus,
} from "./src/contract.ts"

export type { UserAccountService as UserAccountServiceContract } from "./src/contract.ts"

export {
  ExternalSubjectAlreadyBound,
  ExternalSubjectNotFound,
  IdentityAuthorizationDenied,
  ManagedMemberNotFound,
  ManagerNotActiveMember,
  SelfManagerForbidden,
  UserAccountAlreadyExists,
  UserAccountNotFound,
} from "./src/errors.ts"

export {
  IdentityEventPublisherLive,
  IdentityLive,
  makeUserAccountService,
  makeUserAccountTestLayer,
} from "./src/layers.ts"

export {
  IdentityMembershipAccess,
  ListManagersInput,
  MembershipManager,
  MembershipManagerService,
  SetManagerInput,
  SetManagerPayload,
} from "./src/manager-contract.ts"

export { makeMembershipManagerService, MembershipManagersLive } from "./src/manager-service.ts"

export { IdentityObjects } from "./src/objects.ts"
