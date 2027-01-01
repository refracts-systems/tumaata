import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { DatabaseFailure } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import { Capability as CapabilitySchema } from "./capabilities.ts"

export const Capability = CapabilitySchema

export type Capability = Schema.Schema.Type<typeof Capability>

export const TenantMembershipStatus = Schema.Literals(["active", "suspended"])

export type TenantMembershipStatus = Schema.Schema.Type<typeof TenantMembershipStatus>

export const TenantMembership = Schema.Struct({
  userAccountId: Schema.String,
  tenantId: Schema.String,
  status: TenantMembershipStatus,
})

export type TenantMembership = Schema.Schema.Type<typeof TenantMembership>

export const AuthorizationInput = Schema.Struct({
  principal: Principal,
  tenantId: Schema.String,
  capability: Capability,
  /** Where the action takes place. Without it, only a tenant-wide grant is accepted (ADR-0187). */
  legalEntityId: Schema.optionalKey(Schema.String),
  /** The warehouse of that legal entity it takes place in; a grant for it is then accepted (ADR-0199). */
  warehouseId: Schema.optionalKey(Schema.String),
})

export const LegalEntityReachInput = Schema.Struct({
  principal: Principal,
  tenantId: Schema.String,
  capability: Capability,
})

/** Where a person holds a capability: the whole tenant, or only these legal entities. */
export type LegalEntityReach = "tenant" | ReadonlyArray<string>

/**
 * Where a person holds a capability that can be limited to a warehouse: the whole tenant, or these
 * legal entities with all their warehouses, and these single warehouses.
 */
export type WarehouseReach =
  | "tenant"
  | {
      readonly legalEntityIds: ReadonlyArray<string>
      readonly warehouses: ReadonlyArray<{
        readonly warehouseId: string
        readonly legalEntityId: string
      }>
    }

export const GrantCapabilityInput = Schema.Struct({
  userAccountId: Schema.String,
  tenantId: Schema.String,
  capability: Capability,
  /**
   * The administrator who grants. Every request of a person names one, and it is then refused for
   * oneself while another administrator can do it (ADR-0185). Only trusted setup leaves it out.
   */
  grantedBy: Schema.optionalKey(Schema.String),
})

export const AddTenantMembershipInput = Schema.Struct({
  userAccountId: Schema.String,
  tenantId: Schema.String,
})

export const TenantMembershipInput = Schema.Struct({
  userAccountId: Schema.String,
  tenantId: Schema.String,
})

export const CapabilityHoldersInput = Schema.Struct({
  tenantId: Schema.String,
  capability: Capability,
  /** Also the holders for this legal entity; without it only a tenant-wide grant counts. */
  legalEntityId: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export const ListAccessibleTenantsInput = Schema.Struct({
  userAccountId: Schema.String,
})

export type ListAccessibleTenantsInput = Schema.Schema.Type<typeof ListAccessibleTenantsInput>

const TenantMembershipSearch = Schema.Trim.pipe(
  Schema.check(Schema.isPattern(/\S/)),
  Schema.check(Schema.isMaxLength(256)),
)

export const ListTenantMembershipsInput = Schema.Struct({
  tenantId: Schema.String,
  search: Schema.optionalKey(TenantMembershipSearch),
  status: Schema.optionalKey(TenantMembershipStatus),
  /** Only these accounts; one that is not a member of the tenant is left out. */
  userAccountIds: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(200))),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export type ListTenantMembershipsInput = Schema.Schema.Type<typeof ListTenantMembershipsInput>

export const DirectCapabilityGrant = Schema.Struct({
  userAccountId: Schema.String,
  tenantId: Schema.String,
  capability: Capability,
  scope: Schema.Literal("tenant"),
  /** Who granted it; the holder's own account when they were the only administrator (ADR-0185). */
  grantedBy: Schema.optionalKey(Schema.String),
})

export type DirectCapabilityGrant = Schema.Schema.Type<typeof DirectCapabilityGrant>

export const AuthorizationDecision = Schema.Struct({
  allowed: Schema.Literal(true),
  tenantId: Schema.String,
  capability: Capability,
  /**
   * Granted directly, through a role of the person, through a role of a team they are in, or to an
   * installed application.
   */
  grant: Schema.Literals(["membership", "role", "team", "application"]),
  /** The team the grant came through, when it did. */
  teamId: Schema.optionalKey(Schema.String),
  /** The emergency grant it came through, when no other grant allowed it (ADR-0199). */
  emergencyGrantId: Schema.optionalKey(Schema.String),
  /** The one legal entity the grant covers; left out when it covers the whole tenant. */
  legalEntityId: Schema.optionalKey(Schema.String),
  /** The one warehouse of that entity it covers; left out when it covers all of them. */
  warehouseId: Schema.optionalKey(Schema.String),
})

/** What a member may do in one legal entity only. */
export const LegalEntityCapabilities = Schema.Struct({
  legalEntityId: Schema.String,
  capabilities: Schema.Array(Capability),
})

/** What a member may do in one warehouse only. */
export const WarehouseCapabilities = Schema.Struct({
  warehouseId: Schema.String,
  legalEntityId: Schema.String,
  capabilities: Schema.Array(Capability),
})

export type EffectiveCapabilities = {
  /** In the whole tenant. */
  readonly tenant: ReadonlyArray<Capability>
  readonly legalEntities: ReadonlyArray<Schema.Schema.Type<typeof LegalEntityCapabilities>>
  readonly warehouses: ReadonlyArray<Schema.Schema.Type<typeof WarehouseCapabilities>>
}

export interface AuthorizationService {
  readonly authorize: (
    input: Schema.Codec.Encoded<typeof AuthorizationInput>,
  ) => Effect.Effect<
    Schema.Schema.Type<typeof AuthorizationDecision>,
    import("./errors.ts").AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  readonly addMember: (
    input: Schema.Codec.Encoded<typeof AddTenantMembershipInput>,
  ) => Effect.Effect<
    TenantMembership,
    | import("./errors.ts").TenantMembershipAlreadyExists
    | import("./errors.ts").TenantMembershipUserAccountNotFound
    | DatabaseFailure
    | Schema.SchemaError
  >
  readonly getMember: (
    input: Schema.Codec.Encoded<typeof TenantMembershipInput>,
  ) => Effect.Effect<
    TenantMembership,
    import("./errors.ts").TenantMembershipNotFound | DatabaseFailure | Schema.SchemaError
  >
  readonly listMembers: (
    input: Schema.Codec.Encoded<typeof ListTenantMembershipsInput>,
  ) => Effect.Effect<readonly TenantMembership[], DatabaseFailure | Schema.SchemaError>
  readonly listAccessibleTenants: (
    input: Schema.Codec.Encoded<typeof ListAccessibleTenantsInput>,
  ) => Effect.Effect<readonly TenantMembership[], DatabaseFailure | Schema.SchemaError>
  /** Every active member of a tenant, by user account id. */
  readonly listActiveMemberIds: (
    tenantId: string,
  ) => Effect.Effect<readonly string[], DatabaseFailure>
  /** The active members of a team now, or null when the tenant has no such team (ADR-0171). */
  readonly listTeamMemberIds: (team: {
    readonly tenantId: string
    readonly teamId: string
  }) => Effect.Effect<ReadonlyArray<string> | null, DatabaseFailure>
  /**
   * Where a person holds a capability, for a list that is filtered by legal entity or a record whose
   * legal entity is not known yet (ADR-0187). Someone who holds it nowhere is denied.
   */
  readonly legalEntityReach: (
    input: Schema.Codec.Encoded<typeof LegalEntityReachInput>,
  ) => Effect.Effect<
    LegalEntityReach,
    import("./errors.ts").AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  /** The same for a capability that a warehouse can limit (ADR-0199). */
  readonly warehouseReach: (
    input: Schema.Codec.Encoded<typeof LegalEntityReachInput>,
  ) => Effect.Effect<
    WarehouseReach,
    import("./errors.ts").AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  /** The active members who hold a capability, directly or through a role, in the whole tenant or in the entity named. */
  readonly listCapabilityHolders: (
    input: Schema.Codec.Encoded<typeof CapabilityHoldersInput>,
  ) => Effect.Effect<readonly string[], DatabaseFailure | Schema.SchemaError>
  /** What an active member may do: their direct grants, their roles, and those of their teams. A suspended one holds nothing. */
  readonly listEffectiveCapabilities: (
    input: Schema.Codec.Encoded<typeof TenantMembershipInput>,
  ) => Effect.Effect<EffectiveCapabilities, DatabaseFailure | Schema.SchemaError>
  readonly listDirectGrants: (
    input: Schema.Codec.Encoded<typeof TenantMembershipInput>,
  ) => Effect.Effect<
    readonly DirectCapabilityGrant[],
    import("./errors.ts").TenantMembershipNotFound | DatabaseFailure | Schema.SchemaError
  >
  readonly suspendMember: (
    input: Schema.Codec.Encoded<typeof TenantMembershipInput>,
  ) => Effect.Effect<
    TenantMembership,
    import("./errors.ts").TenantMembershipNotFound | DatabaseFailure | Schema.SchemaError
  >
  readonly activateMember: (
    input: Schema.Codec.Encoded<typeof TenantMembershipInput>,
  ) => Effect.Effect<
    TenantMembership,
    import("./errors.ts").TenantMembershipNotFound | DatabaseFailure | Schema.SchemaError
  >
  readonly removeMember: (
    input: Schema.Codec.Encoded<typeof TenantMembershipInput>,
  ) => Effect.Effect<
    void,
    import("./errors.ts").TenantMembershipNotFound | DatabaseFailure | Schema.SchemaError
  >
  readonly grant: (
    input: Schema.Codec.Encoded<typeof GrantCapabilityInput>,
  ) => Effect.Effect<
    void,
    | import("./errors.ts").CapabilityAlreadyGranted
    | import("./errors.ts").DutyConflictOpen
    | import("./errors.ts").SelfGrantForbidden
    | import("./errors.ts").TenantMembershipNotFound
    | import("./errors.ts").TenantMembershipNotActive
    | DatabaseFailure
    | Schema.SchemaError
  >
}

export const AuthorizationService = Context.Service<AuthorizationService>(
  "tumaata/AuthorizationService",
)
