import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, InstantString, Uuid } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import type { AuthorizationDenied } from "./errors.ts"

export const SignInEventKind = Schema.Literals([
  "signed_in",
  "password_failed",
  "second_factor_failed",
  "locked",
  "unlocked",
])

export type SignInEventKind = Schema.Schema.Type<typeof SignInEventKind>

/** How long an event is kept: long enough to look into a break-in, and no longer. */
export const signInHistoryDays = 90

/** So many failures in ten minutes, over all accounts, are not typing mistakes. */
export const signInFailureSpike = { failures: 20, minutes: 10 } as const

const ScopeFields = { principal: Principal, tenantId: Uuid }

export const SignInHistoryScopeInput = Schema.Struct(ScopeFields)

export const ListSignInEventsInput = Schema.Struct({
  ...ScopeFields,
  userAccountId: Schema.optionalKey(Uuid),
  kind: Schema.optionalKey(SignInEventKind),
  /** The last event of the page before. */
  after: Schema.optionalKey(Uuid),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const SignInEvent = Schema.Struct({
  id: Schema.String,
  userAccountId: Schema.String,
  kind: SignInEventKind,
  occurredAt: InstantString,
})

export type SignInEvent = Schema.Schema.Type<typeof SignInEvent>

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** When the members of a tenant signed in or failed to, as the identity provider saw it (ADR-0242). */
export interface SignInHistoryService {
  /** The newest first. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListSignInEventsInput>,
  ) => Effect.Effect<ReadonlyArray<SignInEvent>, CommonFailure>
  /** Whether the failures of the day before an instant came as a spike. */
  readonly hasFailureSpike: (
    input: Schema.Codec.Encoded<typeof SignInHistoryScopeInput>,
    at: Date,
  ) => Effect.Effect<boolean, CommonFailure>
}

export const SignInHistoryService = Context.Service<SignInHistoryService>(
  "tumaata/SignInHistoryService",
)

export type SignInToRecord = {
  /** The provider's own name for the event; the same event is recorded once. */
  readonly eventId: string
  readonly userAccountId: string
  readonly kind: SignInEventKind
  readonly occurredAt: Date
}

/** Writes the history. It belongs to the process that reads the provider, and no request reaches it. */
export interface SignInRecorder {
  /** Keeps an event in each tenant the person is an active member of. */
  readonly record: (events: ReadonlyArray<SignInToRecord>) => Effect.Effect<void, DatabaseFailure>
  readonly newest: Effect.Effect<Date | null, DatabaseFailure>
  readonly removeOld: Effect.Effect<void, DatabaseFailure>
}

export const SignInRecorder = Context.Service<SignInRecorder>("tumaata/SignInRecorder")
