import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, InstantString, TrimmedText, Uuid } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import type {
  AuthorizationDenied,
  EmergencySignInNotFound,
  EmergencySignInRefused,
  EmergencyTooLong,
  TenantMembershipNotActive,
  TenantMembershipNotFound,
} from "./errors.ts"

export const EmergencySignInScopeInput = Schema.Struct({ principal: Principal, tenantId: Uuid })

const ScopedInput = EmergencySignInScopeInput.fields

/** Fewer than this, and one lost key locks the tenant out (ADR-0169 decision 8). */
export const minimumEmergencyAccounts = 2

/** A person whom the tenant lets in through the emergency issuer. */
export const EmergencyAccount = Schema.Struct({
  id: Uuid,
  userAccountId: Uuid,
  /** The account at the emergency issuer. */
  subject: Schema.String,
  reason: Schema.String,
  designatedBy: Schema.String,
  designatedAt: InstantString,
  /** Null until the person confirmed that the subject is theirs; it opens nothing before that. */
  acceptedAt: Schema.NullOr(InstantString),
})

export type EmergencyAccount = Schema.Schema.Type<typeof EmergencyAccount>

export const EmergencyWindow = Schema.Struct({
  id: Uuid,
  reason: Schema.String,
  openedBy: Schema.String,
  openedAt: InstantString,
  endsAt: InstantString,
})

export type EmergencyWindow = Schema.Schema.Type<typeof EmergencyWindow>

export const EmergencySignInSetup = Schema.Struct({
  /** Whether this deployment trusts an emergency issuer at all. */
  configured: Schema.Boolean,
  accounts: Schema.Array(EmergencyAccount),
  /** Whether enough accounts are accepted that losing one does not lock the tenant out. */
  enough: Schema.Boolean,
  window: Schema.NullOr(EmergencyWindow),
})

export type EmergencySignInSetup = Schema.Schema.Type<typeof EmergencySignInSetup>

export const EmergencySignIn = Schema.Struct({
  id: Uuid,
  userAccountId: Uuid,
  /** Why it was let in: the normal provider did not answer, or an administrator opened a window. */
  because: Schema.Literals(["provider_unavailable", "window"]),
  signedInAt: InstantString,
  /** Null until someone else looked back at it. */
  review: Schema.NullOr(
    Schema.Struct({
      justified: Schema.Boolean,
      note: Schema.String,
      reviewedBy: Schema.String,
      reviewedAt: InstantString,
    }),
  ),
})

export type EmergencySignIn = Schema.Schema.Type<typeof EmergencySignIn>

export const DesignateEmergencyAccountPayload = Schema.Struct({
  userAccountId: Uuid,
  subject: TrimmedText(1024),
  reason: TrimmedText(500),
})

export const DesignateEmergencyAccountInput = Schema.Struct({
  ...ScopedInput,
  ...DesignateEmergencyAccountPayload.fields,
})

export const EndEmergencyAccountInput = Schema.Struct({ ...ScopedInput, id: Uuid })

export const OpenEmergencyWindowPayload = Schema.Struct({
  hours: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 72 })),
  reason: TrimmedText(500),
})

export const OpenEmergencyWindowInput = Schema.Struct({
  ...ScopedInput,
  ...OpenEmergencyWindowPayload.fields,
})

export const ListEmergencySignInsInput = Schema.Struct({
  ...ScopedInput,
  /** Only those that nobody looked back at. */
  toReview: Schema.optionalKey(Schema.Boolean),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const ReviewEmergencySignInPayload = Schema.Struct({
  justified: Schema.Boolean,
  note: TrimmedText(1000),
})

export const ReviewEmergencySignInInput = Schema.Struct({
  ...ScopedInput,
  id: Uuid,
  ...ReviewEmergencySignInPayload.fields,
})

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

type MemberFailure = TenantMembershipNotActive | TenantMembershipNotFound

type ScopeInput = Schema.Codec.Encoded<typeof EmergencySignInScopeInput>

/**
 * Who may sign in through the emergency issuer, when, and the look back at each time (ADR-0239). It is
 * only a way to sign in: the person has the grants they always have. Emergency access, a short grant
 * of a role, is another thing (ADR-0199).
 */
export interface EmergencySignInService {
  readonly setup: (input: ScopeInput) => Effect.Effect<EmergencySignInSetup, CommonFailure>
  readonly designate: (
    input: Schema.Codec.Encoded<typeof DesignateEmergencyAccountInput>,
  ) => Effect.Effect<EmergencyAccount, EmergencySignInRefused | MemberFailure | CommonFailure>
  /** The caller's own designation, so that they can compare the subject before they accept it. */
  readonly own: (
    input: ScopeInput,
  ) => Effect.Effect<EmergencyAccount | null, MemberFailure | CommonFailure>
  /** The person confirms, signed in the normal way, that the subject is theirs. */
  readonly accept: (
    input: ScopeInput,
  ) => Effect.Effect<
    EmergencyAccount,
    EmergencySignInNotFound | EmergencySignInRefused | MemberFailure | CommonFailure
  >
  readonly end: (
    input: Schema.Codec.Encoded<typeof EndEmergencyAccountInput>,
  ) => Effect.Effect<void, EmergencySignInNotFound | CommonFailure>
  readonly openWindow: (
    input: Schema.Codec.Encoded<typeof OpenEmergencyWindowInput>,
  ) => Effect.Effect<EmergencyWindow, EmergencySignInRefused | EmergencyTooLong | CommonFailure>
  /** Closing when none is open changes nothing. */
  readonly closeWindow: (input: ScopeInput) => Effect.Effect<void, CommonFailure>
  /** The newest first. Needs the review capability. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListEmergencySignInsInput>,
  ) => Effect.Effect<ReadonlyArray<EmergencySignIn>, CommonFailure>
  readonly review: (
    input: Schema.Codec.Encoded<typeof ReviewEmergencySignInInput>,
  ) => Effect.Effect<
    EmergencySignIn,
    EmergencySignInNotFound | EmergencySignInRefused | CommonFailure
  >
}

export const EmergencySignInService = Context.Service<EmergencySignInService>(
  "tumaata/EmergencySignInService",
)
