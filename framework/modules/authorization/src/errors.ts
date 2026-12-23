import * as Schema from "effect/Schema"

import { Capability } from "./contract.ts"

export class AuthorizationDenied extends Schema.TaggedError<AuthorizationDenied>()(
  "AuthorizationDenied",
  {
    tenantId: Schema.String,
    capability: Capability,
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

export class RoleNameTaken extends Schema.TaggedError<RoleNameTaken>()("RoleNameTaken", {
  tenantId: Schema.String,
  name: Schema.String,
}) {}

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

/** The end date of a new grant is already past. */
export class RoleGrantExpired extends Schema.TaggedError<RoleGrantExpired>()("RoleGrantExpired", {
  tenantId: Schema.String,
  validTo: Schema.String,
}) {}

/** Nobody creates or widens a grant for themselves; another administrator does it (ADR-0170). */
export class SelfGrantForbidden extends Schema.TaggedError<SelfGrantForbidden>()(
  "SelfGrantForbidden",
  { tenantId: Schema.String, roleId: Schema.String },
) {}
