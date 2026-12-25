import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  InstantString,
  TrimmedText,
  Uuid,
} from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import type {
  AccessRequestNotFound,
  AccessRequestRefused,
  AuthorizationDenied,
  DutyConflictOpen,
  GrantEndsInPast,
  GrantLegalEntityNotFound,
  GrantWarehouseNotFound,
  RoleAlreadyGranted,
  RoleCannotBeLimited,
  RoleNotFound,
  SelfGrantForbidden,
  TeamNotFound,
  TenantMembershipNotActive,
  TenantMembershipNotFound,
} from "./errors.ts"

const ScopedInput = { principal: Principal, tenantId: Uuid }

/** What became of a request. A withdrawal is by the person who asked; the other two are not. */
const AccessRequestOutcome = Schema.Struct({
  answer: Schema.Literals(["granted", "declined", "withdrawn"]),
  note: Schema.NullOr(Schema.String),
  by: Uuid,
  at: InstantString,
  /** The grant it led to. */
  grantId: Schema.NullOr(Uuid),
})

/** One person asking for one role in one place (ADR-0223). It gives nothing by itself. */
export const AccessRequest = Schema.Struct({
  id: Uuid,
  roleId: Uuid,
  roleName: Schema.String,
  userAccountId: Uuid,
  /** The legal entity it is for; null for the whole tenant. */
  legalEntityId: Schema.NullOr(Uuid),
  /** The one warehouse of that entity it is for; null for all of it. */
  warehouseId: Schema.NullOr(Uuid),
  /** The last day (UTC) they need it, when they named one. */
  validTo: Schema.NullOr(CalendarDate),
  reason: Schema.String,
  askedAt: InstantString,
  /** Null while it waits. */
  outcome: Schema.NullOr(AccessRequestOutcome),
})

export type AccessRequest = Schema.Schema.Type<typeof AccessRequest>

/** A request as the person who answers it sees it. */
export const AccessRequestToAnswer = Schema.Struct({
  ...AccessRequest.fields,
  /** The manager of the person who asked, to call when the reason says too little. */
  managerId: Schema.NullOr(Uuid),
})

export type AccessRequestToAnswer = Schema.Schema.Type<typeof AccessRequestToAnswer>

/** A role a person can ask for: its name, not what it can do. */
export const RoleToAskFor = Schema.Struct({ id: Uuid, name: Schema.String })

export type RoleToAskFor = Schema.Schema.Type<typeof RoleToAskFor>

export const AskAccessPayload = Schema.Struct({
  roleId: Uuid,
  /** At most one of the two; without one it is for the whole tenant. */
  legalEntityId: Schema.optionalKey(Uuid),
  warehouseId: Schema.optionalKey(Uuid),
  validTo: Schema.optionalKey(CalendarDate),
  reason: TrimmedText(500),
})

export const GrantAccessRequestPayload = Schema.Struct({
  /** An earlier last day than was asked for, or one where none was. */
  validTo: Schema.optionalKey(CalendarDate),
  note: Schema.optionalKey(TrimmedText(1000)),
})

export const DeclineAccessRequestPayload = Schema.Struct({ note: TrimmedText(1000) })

export const AccessRequestScopeInput = Schema.Struct(ScopedInput)

export const AskAccessInput = Schema.Struct({ ...ScopedInput, ...AskAccessPayload.fields })

export const AccessRequestInput = Schema.Struct({ ...ScopedInput, requestId: Uuid })

export const GrantAccessRequestInput = Schema.Struct({
  ...AccessRequestInput.fields,
  ...GrantAccessRequestPayload.fields,
})

export const DeclineAccessRequestInput = Schema.Struct({
  ...AccessRequestInput.fields,
  ...DeclineAccessRequestPayload.fields,
})

type MemberFailure =
  | DatabaseFailure
  | Schema.SchemaError
  | TenantMembershipNotActive
  | TenantMembershipNotFound

type AnswerFailure =
  | AccessRequestNotFound
  | AccessRequestRefused
  | AuthorizationDenied
  | DatabaseFailure
  | Schema.SchemaError

type PlaceFailure =
  | GrantEndsInPast
  | GrantLegalEntityNotFound
  | GrantWarehouseNotFound
  | RoleAlreadyGranted
  | RoleCannotBeLimited
  | RoleNotFound

/**
 * Lets a person ask for a role, and whoever may give it answer. The answer writes an ordinary grant,
 * with every rule that a grant has.
 */
export interface AccessRequestService {
  /** The roles there are. Any active member may read their names, as with `ask`, `mine`, and `withdraw`. */
  readonly roles: (
    input: Schema.Codec.Encoded<typeof AccessRequestScopeInput>,
  ) => Effect.Effect<ReadonlyArray<RoleToAskFor>, MemberFailure>
  /** Asks for oneself, never for somebody else. */
  readonly ask: (
    input: Schema.Codec.Encoded<typeof AskAccessInput>,
  ) => Effect.Effect<AccessRequest, AccessRequestRefused | PlaceFailure | MemberFailure>
  /** What the caller asked for, the newest first. */
  readonly mine: (
    input: Schema.Codec.Encoded<typeof AccessRequestScopeInput>,
  ) => Effect.Effect<ReadonlyArray<AccessRequest>, MemberFailure>
  readonly withdraw: (
    input: Schema.Codec.Encoded<typeof AccessRequestInput>,
  ) => Effect.Effect<AccessRequest, AccessRequestNotFound | AccessRequestRefused | MemberFailure>
  /** What waits for an answer, the oldest first. Needs the capability to grant a role, like the answers. */
  readonly waiting: (
    input: Schema.Codec.Encoded<typeof AccessRequestScopeInput>,
  ) => Effect.Effect<
    ReadonlyArray<AccessRequestToAnswer>,
    AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  /** Gives the role as asked, or for a shorter time. */
  readonly grant: (
    input: Schema.Codec.Encoded<typeof GrantAccessRequestInput>,
  ) => Effect.Effect<
    AccessRequest,
    | AnswerFailure
    | DutyConflictOpen
    | PlaceFailure
    | SelfGrantForbidden
    | TeamNotFound
    | TenantMembershipNotActive
    | TenantMembershipNotFound
  >
  readonly decline: (
    input: Schema.Codec.Encoded<typeof DeclineAccessRequestInput>,
  ) => Effect.Effect<AccessRequest, AnswerFailure>
}

export const AccessRequestService = Context.Service<AccessRequestService>(
  "tumaata/AccessRequestService",
)
