import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, InstantString } from "../../../foundation/mod.ts"
import type {
  IdentityAuthorizationDenied,
  ManagedMemberNotFound,
  ManagerNotActiveMember,
  SelfManagerForbidden,
} from "./errors.ts"
import { IdentityPrincipal } from "./events.ts"

const Uuid = Schema.String.check(Schema.isUUID())

/** The manager a tenant membership names. It grants nothing (ADR-0174). */
export const MembershipManager = Schema.Struct({
  userAccountId: Uuid,
  managerId: Uuid,
  setBy: Schema.String,
  setAt: InstantString,
})

export type MembershipManager = Schema.Schema.Type<typeof MembershipManager>

/** Null removes the manager. */
export const SetManagerPayload = Schema.Struct({ managerId: Schema.NullOr(Uuid) })

export const SetManagerInput = Schema.Struct({
  principal: IdentityPrincipal,
  tenantId: Uuid,
  userAccountId: Uuid,
  ...SetManagerPayload.fields,
})

export const ListManagersInput = Schema.Struct({ principal: IdentityPrincipal, tenantId: Uuid })

type CommonFailure = IdentityAuthorizationDenied | DatabaseFailure | Schema.SchemaError

export interface MembershipManagerService {
  /** Names a member's manager, who must be another active member. Needs the manager-set capability. */
  readonly set: (
    input: Schema.Codec.Encoded<typeof SetManagerInput>,
  ) => Effect.Effect<
    MembershipManager | null,
    ManagedMemberNotFound | ManagerNotActiveMember | SelfManagerForbidden | CommonFailure
  >
  /** Every member who has a manager. Needs the directory-read capability. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListManagersInput>,
  ) => Effect.Effect<ReadonlyArray<MembershipManager>, CommonFailure>
  /** A member's manager now, or null. For services that already decided who may ask. */
  readonly managerOf: (member: {
    readonly tenantId: string
    readonly userAccountId: string
  }) => Effect.Effect<string | null, DatabaseFailure>
  /** The manager now of every member who has one, by member. For the same services as `managerOf`. */
  readonly managersIn: (
    tenantId: string,
  ) => Effect.Effect<ReadonlyMap<string, string>, DatabaseFailure>
}

export const MembershipManagerService = Context.Service<MembershipManagerService>(
  "tumaata/MembershipManagerService",
)

/**
 * What Identity asks Authorization, which depends on Identity and so cannot be imported here. The
 * composition root provides it.
 */
export interface IdentityMembershipAccess {
  readonly authorize: (input: {
    readonly principal: IdentityPrincipal
    readonly tenantId: string
    readonly capability: "identity.membership_manager.set" | "identity.directory.read"
  }) => Effect.Effect<void, CommonFailure>
  readonly isActiveMember: (member: {
    readonly tenantId: string
    readonly userAccountId: string
  }) => Effect.Effect<boolean, DatabaseFailure | Schema.SchemaError>
}

export const IdentityMembershipAccess = Context.Service<IdentityMembershipAccess>(
  "tumaata/IdentityMembershipAccess",
)
