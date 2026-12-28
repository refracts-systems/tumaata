import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"

import type { ExternalProviderUnavailable } from "./errors.ts"

/** The sign-in rules that the identity provider keeps for everybody who signs in through it. */
export type ProviderSignInRules = {
  readonly secondFactorRequired: boolean
  /** Wrong passwords or codes in a row before the provider locks the account; null when it never does. */
  readonly maxFailedAttempts: number | null
  /** Hours before a password has to be typed again. */
  readonly sessionHours: number
}

export type SignInRulesChange = Omit<ProviderSignInRules, "sessionHours">

export interface SignInRulesProvider {
  readonly read: Effect.Effect<ProviderSignInRules, ExternalProviderUnavailable>
  readonly change: (rules: SignInRulesChange) => Effect.Effect<void, ExternalProviderUnavailable>
}

/** Absent when the customer keeps these rules in their own provider (ADR-0241). */
export const SignInRulesProvider = Context.Service<SignInRulesProvider>(
  "tumaata/SignInRulesProvider",
)
