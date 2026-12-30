import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, InstantString, TrimmedText, Uuid } from "../../../foundation/mod.ts"
import { type ExternalProviderUnavailable, Principal } from "../../auth/mod.ts"
import type { AuthorizationDenied, SignInRulesFixed, SignInRulesInvalid } from "./errors.ts"
import { RuleChangeNote } from "./rule-history-contract.ts"

export const SignInRulesScopeInput = Schema.Struct({ principal: Principal, tenantId: Uuid })

const chosen = <S extends Schema.Constraint>(schema: S) =>
  Schema.Array(schema).check(Schema.isMaxLength(100))

const SecondFactorRule = Schema.Struct({
  /** `some` asks the people of the teams and roles, and everybody outside the trusted networks. */
  requiredFor: Schema.Literals(["nobody", "some", "everyone"]),
  teamIds: chosen(Uuid),
  roleIds: chosen(Uuid),
  /** In the form `203.0.113.0/24`; empty when the network does not matter. */
  trustedNetworks: chosen(TrimmedText(50)),
})

/** Fewer locks people out for typing mistakes; more leaves room to guess. */
const Attempts = Schema.Int.check(Schema.isBetween({ minimum: 3, maximum: 100 }))

const FailedAttemptsRule = Schema.Struct({
  /** Failures in a row before the first pause. Every five more bring a longer one. */
  pauseAfter: Attempts,
  /** Failures in a row before the account stays locked until somebody opens it. */
  lockAfter: Attempts,
}).check(
  Schema.makeFilter(({ pauseAfter, lockAfter }) => lockAfter >= pauseAfter, {
    message: "the lock must not come before the first pause",
  }),
)

/** What holds until an administrator changes it (ADR-0244). */
export const defaultFailedAttempts = { pauseAfter: 10, lockAfter: 35 } as const

export const ChangeSignInRulesPayload = Schema.Struct({
  secondFactor: SecondFactorRule,
  /** Null never pauses or locks an account. */
  failedAttempts: Schema.NullOr(FailedAttemptsRule),
  ...RuleChangeNote,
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
      secondFactor: SecondFactorRule,
      failedAttempts: Schema.NullOr(FailedAttemptsRule),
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
  ) => Effect.Effect<SignInRules, SignInRulesFixed | SignInRulesInvalid | CommonFailure>
}

export const SignInRulesService = Context.Service<SignInRulesService>("tumaata/SignInRulesService")
