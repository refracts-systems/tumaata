import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

const NonBlankString = Schema.String.check(Schema.isPattern(/\S/), Schema.isTrimmed())

/** Provider-neutral identity facts produced after external assertion validation. */
export const ExternalIdentity = Schema.Struct({
  issuer: NonBlankString,
  subject: NonBlankString,
  issuedAt: Schema.Int.check(Schema.isGreaterThan(0)),
  /** The provider's name for this sign-in, when its tokens carry one (ADR-0244). */
  signInId: Schema.optionalKey(NonBlankString),
  /** Set when the emergency issuer signed it, with whether the normal provider answers now (ADR-0239). */
  emergency: Schema.optionalKey(Schema.Struct({ providerAvailable: Schema.Boolean })),
})

export type ExternalIdentity = Schema.Schema.Type<typeof ExternalIdentity>

export interface IdentityProvider {
  readonly authenticate: (
    assertion: string,
  ) => Effect.Effect<
    ExternalIdentity,
    | import("./errors.ts").InvalidExternalAssertion
    | import("./errors.ts").ExternalProviderUnavailable
  >
}

export const IdentityProvider = Context.Service<IdentityProvider>("tumaata/IdentityProvider")

/** The one issuer this deployment trusts for emergency sign-in; absent when none is configured. */
export const EmergencyIssuer = Context.Service<{ readonly issuer: string }>(
  "tumaata/EmergencyIssuer",
)

export interface EmergencyAdmission {
  /**
   * Lets a designated emergency account in and records that it signed in, or refuses the token. With
   * a tenant only that tenant decides; without one, every tenant that lets the person in now.
   */
  readonly admit: (assertion: {
    readonly issuer: string
    readonly subject: string
    readonly tokenHash: string
    readonly providerAvailable: boolean
    readonly tenantId?: string | undefined
  }) => Effect.Effect<
    { readonly userAccountId: string; readonly tenantIds: ReadonlyArray<string> },
    import("./errors.ts").InvalidSessionToken | import("../../../foundation/mod.ts").DatabaseFailure
  >
}

/** Who may sign in through the emergency issuer is an access decision, so Authorization answers it. */
export const EmergencyAdmission = Context.Service<EmergencyAdmission>("tumaata/EmergencyAdmission")

export interface ApplicationAdmission {
  /**
   * Lets an installed application in, or refuses its token. Undefined when the token is not one of an
   * application, so that somebody else reads it.
   */
  readonly admit: (token: string) =>
    | Effect.Effect<
        {
          readonly applicationId: string
          readonly tenantId: string
          /** The person it acts for, who agreed to that (ADR-0316), and when it signed this. */
          readonly person?: { readonly userAccountId: string; readonly issuedAt: number }
        },
        | import("./errors.ts").InvalidSessionToken
        | import("../../../foundation/mod.ts").DatabaseFailure
      >
    | undefined
}

/** Which applications a tenant installed is an access decision, so Authorization answers it (ADR-0311). */
export const ApplicationAdmission = Context.Service<ApplicationAdmission>(
  "tumaata/ApplicationAdmission",
)
