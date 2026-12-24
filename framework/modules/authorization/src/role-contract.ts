import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { CalendarDate, type DatabaseFailure, InstantString } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import { Capability, TenantMembershipStatus } from "./contract.ts"
import type {
  AuthorizationDenied,
  DutyConflictOpen,
  GrantLegalEntityNotFound,
  GrantWarehouseNotFound,
  RoleAlreadyGranted,
  RoleCannotBeLimited,
  RoleGrantAlreadyRevoked,
  GrantEndsInPast,
  RoleGrantNotFound,
  RoleInUse,
  RoleNameTaken,
  RoleNotFound,
  SelfGrantForbidden,
  TeamNotFound,
  TenantMembershipNotActive,
  TenantMembershipNotFound,
} from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())
const Scoped = { principal: Principal, tenantId: Uuid }
const RoleName = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(80))
const Capabilities = Schema.Array(Capability).check(Schema.isMaxLength(500))

export const Role = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  name: Schema.String,
  description: Schema.String,
  capabilities: Schema.Array(Capability),
  /** The active members who have the role now. */
  holders: Schema.Int,
  /** The template it was copied from, and the version it was last compared with (ADR-0199). */
  template: Schema.NullOr(Schema.Struct({ key: Schema.String, version: Schema.Int })),
})

export type Role = Schema.Schema.Type<typeof Role>

export const GrantScope = Schema.Literals(["tenant", "legal_entity", "warehouse"])

export type GrantScope = Schema.Schema.Type<typeof GrantScope>

const NamedTeam = Schema.Struct({ id: Uuid, name: Schema.String })

export const RoleGrant = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  roleId: Uuid,
  roleName: Schema.String,
  /** Exactly one recipient: a member or a team. */
  userAccountId: Schema.NullOr(Uuid),
  team: Schema.NullOr(NamedTeam),
  scope: GrantScope,
  /** The one legal entity it covers; null for the whole tenant. */
  legalEntityId: Schema.NullOr(Uuid),
  /** The one warehouse of that entity it covers; null for all of it. */
  warehouseId: Schema.NullOr(Uuid),
  /** The last day it holds (UTC); null until it is revoked. */
  validTo: Schema.NullOr(CalendarDate),
  /** Emergency access ends by itself at this moment (ADR-0199); null for an ordinary grant. */
  endsAt: Schema.NullOr(InstantString),
  reason: Schema.String,
  grantedBy: Schema.String,
  grantedAt: InstantString,
  revokedAt: Schema.NullOr(InstantString),
  revokedBy: Schema.NullOr(Schema.String),
  /** Neither revoked nor past its end. */
  inForce: Schema.Boolean,
})

export type RoleGrant = Schema.Schema.Type<typeof RoleGrant>

/** A capability of a member and every grant it comes from; `role` is null for a direct grant. */
export const HeldCapability = Schema.Struct({
  capability: Capability,
  sources: Schema.Array(
    Schema.Struct({
      role: Schema.NullOr(Schema.Struct({ grantId: Uuid, roleId: Uuid, name: Schema.String })),
      /** The team the role came through, when it did. */
      team: Schema.NullOr(NamedTeam),
      /** The one legal entity this grant covers; null for the whole tenant. */
      legalEntityId: Schema.NullOr(Uuid),
      /** The one warehouse of that entity this grant covers; null for all of it. */
      warehouseId: Schema.NullOr(Uuid),
    }),
  ),
})

/** Why a member may do something. Nothing here holds while the membership is suspended. */
export const MemberAccess = Schema.Struct({
  userAccountId: Uuid,
  status: TenantMembershipStatus,
  capabilities: Schema.Array(HeldCapability),
})

export type MemberAccess = Schema.Schema.Type<typeof MemberAccess>

const roleFields = {
  name: RoleName,
  description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  capabilities: Capabilities,
}

export const CreateRolePayload = Schema.Struct(roleFields)

/** Fields left out stay as they are; `capabilities` replaces the whole set. */
export const UpdateRolePayload = Schema.Struct({
  name: Schema.optionalKey(roleFields.name),
  description: roleFields.description,
  capabilities: Schema.optionalKey(Capabilities),
})

const grantFields = {
  userAccountId: Schema.optionalKey(Uuid),
  teamId: Schema.optionalKey(Uuid),
  validTo: Schema.optionalKey(CalendarDate),
  reason: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  /** Covers only this legal entity. */
  legalEntityId: Schema.optionalKey(Uuid),
  /** Covers only this warehouse (ADR-0199); it says itself which legal entity it belongs to. */
  warehouseId: Schema.optionalKey(Uuid),
  /** May be left out; when given, it has to agree with the place named. */
  scope: Schema.optionalKey(GrantScope),
}

const oneRecipient = Schema.makeFilter(
  (input: { readonly userAccountId?: string; readonly teamId?: string }) =>
    (input.userAccountId === undefined) !== (input.teamId === undefined),
  { expected: "either a member or a team" },
)

type NamedPlace = { readonly legalEntityId?: string; readonly warehouseId?: string }

/** The scope of a grant for this place. */
const scopeOfPlace = ({ legalEntityId, warehouseId }: NamedPlace) =>
  warehouseId !== undefined ? "warehouse" : legalEntityId !== undefined ? "legal_entity" : "tenant"

const onePlace = Schema.makeFilter(
  (input: NamedPlace & { readonly scope?: GrantScope }) =>
    (input.legalEntityId === undefined || input.warehouseId === undefined) &&
    (input.scope === undefined || input.scope === scopeOfPlace(input)),
  { expected: "at most one of a legal entity and a warehouse, and a scope that agrees with it" },
)

export const GrantRolePayload = Schema.Struct(grantFields).check(oneRecipient, onePlace)

export const ListRolesInput = Schema.Struct(Scoped)

export const CreateRoleInput = Schema.Struct({ ...Scoped, ...CreateRolePayload.fields })

export const RoleInput = Schema.Struct({ ...Scoped, roleId: Uuid })

export const UpdateRoleInput = Schema.Struct({
  ...Scoped,
  roleId: Uuid,
  ...UpdateRolePayload.fields,
})

export const GrantRoleInput = Schema.Struct({
  ...Scoped,
  roleId: Uuid,
  ...grantFields,
}).check(oneRecipient, onePlace)

export const RevokeRoleGrantInput = Schema.Struct({ ...Scoped, grantId: Uuid })

const PageLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))

export const ListRoleGrantsInput = Schema.Struct({
  ...Scoped,
  roleId: Schema.optionalKey(Uuid),
  /** The grants of a member, with those of the teams they are in now. */
  userAccountId: Schema.optionalKey(Uuid),
  teamId: Schema.optionalKey(Uuid),
  /** The last grant already read; grants are listed oldest first. */
  after: Schema.optionalKey(Uuid),
  limit: Schema.optionalKey(PageLimit),
})

export const MemberAccessInput = Schema.Struct({ ...Scoped, userAccountId: Uuid })

/** Whether a legal entity exists in a tenant. The module that owns legal entities answers it. */
export interface GrantLegalEntities {
  readonly exists: (
    tenantId: string,
    legalEntityId: string,
  ) => Effect.Effect<boolean, DatabaseFailure>
}

export const GrantLegalEntities = Context.Service<GrantLegalEntities>("tumaata/GrantLegalEntities")

/** The legal entity a warehouse belongs to. The module that owns warehouses answers it (ADR-0199). */
export interface GrantWarehouses {
  readonly legalEntityOf: (
    tenantId: string,
    warehouseId: string,
  ) => Effect.Effect<string | null, DatabaseFailure>
}

export const GrantWarehouses = Context.Service<GrantWarehouses>("tumaata/GrantWarehouses")

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** Roles and who has them (ADR-0170). Every change is authorized here for its principal. */
export interface RoleService {
  /** By name. Needs the role-read capability, like every read here. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListRolesInput>,
  ) => Effect.Effect<ReadonlyArray<Role>, CommonFailure>
  readonly create: (
    input: Schema.Codec.Encoded<typeof CreateRoleInput>,
  ) => Effect.Effect<Role, RoleNameTaken | CommonFailure>
  /**
   * A capability added to a role that people have widens what they may do, so it needs the
   * role-assign capability too, and is refused when the caller is one of them. One that cannot be
   * limited is refused while the role is given for a single legal entity, and one that gives a holder
   * a pair of duties without an exception is refused too (ADR-0199).
   */
  readonly update: (
    input: Schema.Codec.Encoded<typeof UpdateRoleInput>,
  ) => Effect.Effect<
    Role,
    | RoleNotFound
    | RoleNameTaken
    | RoleCannotBeLimited
    | DutyConflictOpen
    | SelfGrantForbidden
    | CommonFailure
  >
  readonly remove: (
    input: Schema.Codec.Encoded<typeof RoleInput>,
  ) => Effect.Effect<void, RoleNotFound | RoleInUse | CommonFailure>
  readonly grant: (
    input: Schema.Codec.Encoded<typeof GrantRoleInput>,
  ) => Effect.Effect<
    RoleGrant,
    | RoleNotFound
    | RoleAlreadyGranted
    | RoleCannotBeLimited
    | DutyConflictOpen
    | GrantLegalEntityNotFound
    | GrantWarehouseNotFound
    | GrantEndsInPast
    | SelfGrantForbidden
    | TeamNotFound
    | TenantMembershipNotFound
    | TenantMembershipNotActive
    | CommonFailure
  >
  readonly revoke: (
    input: Schema.Codec.Encoded<typeof RevokeRoleGrantInput>,
  ) => Effect.Effect<RoleGrant, RoleGrantNotFound | RoleGrantAlreadyRevoked | CommonFailure>
  readonly listGrants: (
    input: Schema.Codec.Encoded<typeof ListRoleGrantsInput>,
  ) => Effect.Effect<ReadonlyArray<RoleGrant>, CommonFailure>
  readonly memberAccess: (
    input: Schema.Codec.Encoded<typeof MemberAccessInput>,
  ) => Effect.Effect<MemberAccess, TenantMembershipNotFound | CommonFailure>
}

export const RoleService = Context.Service<RoleService>("tumaata/RoleService")
