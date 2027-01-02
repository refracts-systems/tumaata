import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { TimeZone } from "../../../foundation/mod.ts"

export {
  ApplicationAdmission,
  EmergencyAdmission,
  EmergencyIssuer,
  ExternalIdentity,
  IdentityProvider,
} from "./provider.ts"

export type {
  ExternalIdentity as ExternalIdentityType,
  IdentityProvider as IdentityProviderContract,
} from "./provider.ts"

const PositiveSeconds = Schema.Int.check(Schema.isGreaterThan(0))
const Uuid = Schema.String.check(Schema.isUUID())

export const CreateTenantInput = Schema.Struct({
  slug: Schema.String,
  timezone: Schema.optionalKey(TimeZone),
})

export const IssueSessionInput = Schema.Struct({
  userAccountId: Schema.String,
  ttlSeconds: PositiveSeconds,
})

export const Tenant = Schema.Struct({
  id: Uuid,
  slug: Schema.String,
  timezone: Schema.String,
})

export const Session = Schema.Struct({
  id: Schema.String,
  userAccountId: Schema.String,
  expiresAt: Schema.String,
})

export const Principal = Schema.Struct({
  /** Who acts: the account of a person, or the installation of an application (ADR-0311). */
  userAccountId: Schema.String,
  sessionId: Schema.String,
  authentication: Schema.optionalKey(
    Schema.Literals(["local", "external", "emergency", "application", "delegated"]),
  ),
  /** The application that acts for this person, with `delegated` (ADR-0316). */
  applicationId: Schema.optionalKey(Schema.String),
  externalIssuer: Schema.optionalKey(Schema.String),
  externalSubject: Schema.optionalKey(Schema.String),
  /** Which sign-in the token came from, to look up how the person signed in (ADR-0244). */
  signInId: Schema.optionalKey(Schema.String),
  /** The only tenants an emergency sign-in (ADR-0239) or an application reaches. */
  tenantIds: Schema.optionalKey(Schema.Array(Schema.String)),
})

export type Tenant = Schema.Schema.Type<typeof Tenant>

export type Session = Schema.Schema.Type<typeof Session>

export type Principal = Schema.Schema.Type<typeof Principal>

export interface IssuedSession {
  readonly token: string
  readonly session: Session
}

export interface AuthService {
  readonly findTenantBySlug: (
    slug: string,
  ) => Effect.Effect<Tenant | undefined, import("../../../foundation/mod.ts").DatabaseFailure>
  /** Today's date with the tenant's default time zone, or `undefined` when it does not exist. */
  readonly currentTenantDay: (tenantId: string) => Effect.Effect<
    | {
        readonly date: import("../../../foundation/mod.ts").CalendarDate
        readonly timeZone: string
        /** The day the tenant was made, in the same time zone. */
        readonly startedOn: import("../../../foundation/mod.ts").CalendarDate
      }
    | undefined,
    | import("./errors.ts").TenantTimeZoneUnknown
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
  /** Today's date in the tenant's default time zone, or `undefined` when the tenant does not exist. */
  readonly currentTenantDate: (
    tenantId: string,
  ) => Effect.Effect<
    import("../../../foundation/mod.ts").CalendarDate | undefined,
    | import("./errors.ts").TenantTimeZoneUnknown
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
  readonly createTenant: (
    input: Schema.Codec.Encoded<typeof CreateTenantInput>,
  ) => Effect.Effect<
    Tenant,
    | import("./errors.ts").TenantAlreadyExists
    | import("../../../foundation/mod.ts").DatabaseFailure
    | Schema.SchemaError
  >
  readonly issueSession: (
    input: Schema.Codec.Encoded<typeof IssueSessionInput>,
  ) => Effect.Effect<
    IssuedSession,
    | import("./errors.ts").SessionUserAccountNotFound
    | import("./errors.ts").SessionUserAccountDisabled
    | import("../../../foundation/mod.ts").DatabaseFailure
    | Schema.SchemaError
  >
  /** The tenant is the one the request is for; an emergency sign-in is admitted per tenant. */
  readonly authenticate: (
    token: string,
    tenantId?: string,
  ) => Effect.Effect<
    Principal,
    | import("./errors.ts").InvalidSessionToken
    | import("./errors.ts").InvalidExternalAssertion
    | import("./errors.ts").ExternalProviderUnavailable
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
  readonly revoke: (
    sessionId: string,
  ) => Effect.Effect<
    void,
    import("./errors.ts").InvalidSessionToken | import("../../../foundation/mod.ts").DatabaseFailure
  >
}

export const AuthService = Context.Service<AuthService>("tumaata/AuthService")
