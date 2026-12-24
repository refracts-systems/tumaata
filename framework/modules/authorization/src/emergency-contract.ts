import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, InstantString, TrimmedText, Uuid } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import type {
  AuthorizationDenied,
  DutyConflictOpen,
  EmergencyReviewRefused,
  EmergencyTooLong,
  GrantLegalEntityNotFound,
  GrantWarehouseNotFound,
  RoleAlreadyGranted,
  RoleCannotBeLimited,
  RoleGrantNotFound,
  RoleNotFound,
  SelfGrantForbidden,
  TeamNotFound,
  TenantMembershipNotActive,
  TenantMembershipNotFound,
} from "./errors.ts"
import { RoleGrant } from "./role-contract.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }

export const defaultAccessPolicy = { emergencyHours: 4, reviewMonths: 3 }

const EmergencyHours = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 72 }))

/** A capability that only the emergency grant gave, and when it was used. */
export const EmergencyUse = Schema.Struct({
  capability: Schema.String,
  firstUsedAt: InstantString,
  lastUsedAt: InstantString,
})

export const EmergencyReview = Schema.Struct({
  justified: Schema.Boolean,
  note: Schema.String,
  reviewedBy: Schema.String,
  reviewedAt: InstantString,
})

/** A short role grant to one person, what it was used for, and the look back at it (ADR-0199). */
export const EmergencyAccess = Schema.Struct({
  grant: RoleGrant,
  uses: Schema.Array(EmergencyUse),
  /** Null until someone else reviewed it. */
  review: Schema.NullOr(EmergencyReview),
})

export type EmergencyAccess = Schema.Schema.Type<typeof EmergencyAccess>

/** What the tenant allows for access. */
export const AccessPolicy = Schema.Struct({
  /** The longest that emergency access lasts. */
  emergencyHours: EmergencyHours,
  /** The months from one access review to the next. */
  reviewMonths: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
})

export type AccessPolicy = Schema.Schema.Type<typeof AccessPolicy>

export const GiveEmergencyAccessPayload = Schema.Struct({
  roleId: Uuid,
  userAccountId: Uuid,
  /** At most one of the two; without one it covers the whole tenant. */
  legalEntityId: Schema.optionalKey(Uuid),
  warehouseId: Schema.optionalKey(Uuid),
  hours: EmergencyHours,
  reason: TrimmedText(500),
})

export const GiveEmergencyAccessInput = Schema.Struct({
  ...ScopedInput,
  ...GiveEmergencyAccessPayload.fields,
})

export const ReviewEmergencyAccessPayload = Schema.Struct({
  justified: Schema.Boolean,
  note: TrimmedText(1000),
})

export const ReviewEmergencyAccessInput = Schema.Struct({
  ...ScopedInput,
  grantId: Uuid,
  ...ReviewEmergencyAccessPayload.fields,
})

export const ListEmergencyAccessInput = Schema.Struct({
  ...ScopedInput,
  /** Only those that ended and nobody reviewed. */
  toReview: Schema.optionalKey(Schema.Boolean),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const AccessPolicyInput = Schema.Struct(ScopedInput)

export const SetAccessPolicyInput = Schema.Struct({ ...ScopedInput, ...AccessPolicy.fields })

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/**
 * Access for a few hours, given by one person to another, that ends by itself and is reviewed. It is
 * an ordinary role grant in every check, so it lifts no business rule and no duty rule.
 */
export interface EmergencyAccessService {
  readonly give: (
    input: Schema.Codec.Encoded<typeof GiveEmergencyAccessInput>,
  ) => Effect.Effect<
    EmergencyAccess,
    | DutyConflictOpen
    | EmergencyTooLong
    | GrantLegalEntityNotFound
    | GrantWarehouseNotFound
    | RoleAlreadyGranted
    | RoleCannotBeLimited
    | RoleNotFound
    | SelfGrantForbidden
    | TeamNotFound
    | TenantMembershipNotActive
    | TenantMembershipNotFound
    | CommonFailure
  >
  /** The newest first. Needs the review capability. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListEmergencyAccessInput>,
  ) => Effect.Effect<ReadonlyArray<EmergencyAccess>, CommonFailure>
  readonly review: (
    input: Schema.Codec.Encoded<typeof ReviewEmergencyAccessInput>,
  ) => Effect.Effect<EmergencyAccess, EmergencyReviewRefused | RoleGrantNotFound | CommonFailure>
  readonly policy: (
    input: Schema.Codec.Encoded<typeof AccessPolicyInput>,
  ) => Effect.Effect<AccessPolicy, CommonFailure>
  readonly setPolicy: (
    input: Schema.Codec.Encoded<typeof SetAccessPolicyInput>,
  ) => Effect.Effect<AccessPolicy, CommonFailure>
}

export const EmergencyAccessService = Context.Service<EmergencyAccessService>(
  "tumaata/EmergencyAccessService",
)
