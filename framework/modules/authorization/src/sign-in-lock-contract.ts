import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, InstantString, Uuid } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import type { AuthorizationDenied, SignInLockNotFound } from "./errors.ts"

export const SignInLocksScopeInput = Schema.Struct({ principal: Principal, tenantId: Uuid })

export const OpenSignInLockInput = Schema.Struct({
  ...SignInLocksScopeInput.fields,
  userAccountId: Uuid,
})

/** An account that cannot sign in now because of failed attempts, or because somebody locked it. */
export const SignInLock = Schema.Struct({
  userAccountId: Schema.String,
  lockedAt: InstantString,
  /** Null while it stays locked until somebody opens it. */
  opensAt: Schema.NullOr(InstantString),
  failedAttempts: Schema.Int,
  /** Whether somebody asked to open it a moment ago. */
  opening: Schema.Boolean,
})

export type SignInLock = Schema.Schema.Type<typeof SignInLock>

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** The accounts of a tenant that are locked, and opening them (ADR-0244). */
export interface SignInLockService {
  /** Those that need a person first. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof SignInLocksScopeInput>,
  ) => Effect.Effect<ReadonlyArray<SignInLock>, CommonFailure>
  /** Asks the process that holds the key to open it, which takes some seconds. */
  readonly open: (
    input: Schema.Codec.Encoded<typeof OpenSignInLockInput>,
  ) => Effect.Effect<void, SignInLockNotFound | CommonFailure>
}

export const SignInLockService = Context.Service<SignInLockService>("tumaata/SignInLockService")

/** What happened to an account of the identity provider. */
export type SignInAttempt = {
  readonly eventId: string
  readonly subject: string
  /** Undefined for somebody that tumaata does not know. */
  readonly userAccountId: string | undefined
  readonly kind: "signed_in" | "failed" | "locked" | "unlocked"
  /** `person` when neither the provider nor the guard did it. */
  readonly by: "provider" | "guard" | "person"
  readonly occurredAt: Date
}

/** How somebody signed in, under the name that their access token carries. */
export type SignInSession = {
  readonly id: string
  readonly providerSessionId: string
  readonly secondFactor: boolean
  readonly ipAddress: string | null
  readonly signedInAt: Date
}

/**
 * Counts failed attempts and says which accounts to lock and to open. It belongs to the process that
 * holds the key for that, and no request reaches it.
 */
export interface SignInGuard {
  readonly observe: (
    attempts: ReadonlyArray<SignInAttempt>,
    sessions: ReadonlyArray<SignInSession>,
  ) => Effect.Effect<void, DatabaseFailure>
  readonly due: (
    at: Date,
  ) => Effect.Effect<
    { readonly lock: ReadonlyArray<string>; readonly open: ReadonlyArray<string> },
    DatabaseFailure
  >
  /** Whether it knows how anybody signed in; an installation from before this rule does not. */
  readonly knowsSignIns: Effect.Effect<boolean, DatabaseFailure>
  /** The provider opened the account, or says that it was not locked. */
  readonly opened: (subject: string, at: Date) => Effect.Effect<void, DatabaseFailure>
}

export const SignInGuard = Context.Service<SignInGuard>("tumaata/SignInGuard")
