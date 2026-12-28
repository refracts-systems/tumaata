import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, InstantString, Uuid } from "../../../foundation/mod.ts"
import { type ExternalProviderUnavailable, Principal } from "../../auth/mod.ts"
import type { AuthorizationDenied, SignInRulesFixed } from "./errors.ts"

export const SignInRulesScopeInput = Schema.Struct({ principal: Principal, tenantId: Uuid })

/** Fewer locks people out for typing mistakes; more leaves room to guess. */
const MaxFailedAttempts = Schema.Int.check(Schema.isBetween({ minimum: 3, maximum: 100 }))

export const ChangeSignInRulesPayload = Schema.Struct({
  secondFactorRequired: Schema.Boolean,
  /** Null never locks an account. */
  maxFailedAttempts: Schema.NullOr(MaxFailedAttempts),
})

export const ChangeSignInRulesInput = Schema.Struct({
  ...SignInRulesScopeInput.fields,
  ...ChangeSignInRulesPayload.fields,
})

export const SignInRules = Schema.Struct({
  /**
   * Why this tenant cannot change them here: they are kept in the customer's own provider, or people of
   * another tenant sign in by the same rules. Null when it can.
   */
  fixedBecause: Schema.NullOr(Schema.Literals(["own_provider", "shared_with_other_tenants"])),
  /** Null when they are kept in the customer's own provider. */
  rules: Schema.NullOr(
    Schema.Struct({
      secondFactorRequired: Schema.Boolean,
      maxFailedAttempts: Schema.NullOr(Schema.Int),
      sessionHours: Schema.Finite,
    }),
  ),
  /** The last change made here; one made in the provider itself is not known. */
  lastChange: Schema.NullOr(Schema.Struct({ changedBy: Schema.String, changedAt: InstantString })),
})

export type SignInRules = Schema.Schema.Type<typeof SignInRules>

type CommonFailure =
  | AuthorizationDenied
  | DatabaseFailure
  | ExternalProviderUnavailable
  | Schema.SchemaError

/** The rules by which people sign in, kept by the identity provider (ADR-0241). */
export interface SignInRulesService {
  readonly read: (
    input: Schema.Codec.Encoded<typeof SignInRulesScopeInput>,
  ) => Effect.Effect<SignInRules, CommonFailure>
  readonly change: (
    input: Schema.Codec.Encoded<typeof ChangeSignInRulesInput>,
  ) => Effect.Effect<SignInRules, SignInRulesFixed | CommonFailure>
}

export const SignInRulesService = Context.Service<SignInRulesService>("tumaata/SignInRulesService")
