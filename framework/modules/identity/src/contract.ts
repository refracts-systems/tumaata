import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { EventEnvelope } from "../../messaging/mod.ts"
import type { IdentityAuthorizationDenied, UserAccountAlreadyExists } from "./errors.ts"
import { IdentityPrincipal } from "./events.ts"

export const UserAccountStatus = Schema.Literals(["active", "disabled"])

export type UserAccountStatus = Schema.Schema.Type<typeof UserAccountStatus>

const NonEmptyString = Schema.String.check(Schema.isPattern(/\S/))

const LowercaseTrimmedNonEmptyString = Schema.String.check(
  Schema.isPattern(/\S/),
  Schema.isTrimmed(),
  Schema.isLowercased(),
)

const InstantString = EventEnvelope.fields.occurredAt
const Uuid = Schema.String.check(Schema.isUUID())
const ExternalSubjectPart = Schema.String.check(Schema.isPattern(/\S/), Schema.isTrimmed())
export const UserAccountId = Uuid

export const CreateUserAccountInput = Schema.Struct({
  email: NonEmptyString,
})

export const CreateUserAccountForTenantInput = Schema.Struct({
  principal: IdentityPrincipal,
  tenantId: Uuid,
  email: NonEmptyString,
})

export const UpdateUserAccountInput = Schema.Struct({
  id: Uuid,
  email: Schema.String.check(Schema.isPattern(/\S/)),
})

/** A name on one line. Direction marks are refused, because they can make a name read as another. */
export const DisplayName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
  Schema.isTrimmed(),
  Schema.isPattern(/^[^\p{Cc}\u202A-\u202E\u2066-\u2069]*$/u),
)

/** `null` clears the name, so that screens show the e-mail again. */
export const SetDisplayNamePayload = Schema.Struct({ displayName: Schema.NullOr(DisplayName) })

export const SetDisplayNameInput = Schema.Struct({
  principal: IdentityPrincipal,
  ...SetDisplayNamePayload.fields,
})

export const UserAccount = Schema.Struct({
  id: Uuid,
  email: LowercaseTrimmedNonEmptyString,
  /** Chosen by the person and not unique: show the e-mail beside it where a mix-up matters. */
  displayName: Schema.optionalKey(DisplayName),
  status: UserAccountStatus,
})

export const ExternalSubject = Schema.Struct({
  issuer: ExternalSubjectPart,
  subject: ExternalSubjectPart,
})

export const BindExternalSubjectInput = Schema.Struct({
  issuer: ExternalSubjectPart,
  subject: ExternalSubjectPart,
  userAccountId: Uuid,
})

export const UserAccountAuthenticationState = Schema.Struct({
  id: Uuid,
  status: UserAccountStatus,
  sessionInvalidatedAt: Schema.NullOr(InstantString),
})

export type UserAccount = Schema.Schema.Type<typeof UserAccount>

export type UserAccountAuthenticationState = Schema.Schema.Type<
  typeof UserAccountAuthenticationState
>

export interface UserAccountService {
  readonly create: (
    input: Schema.Codec.Encoded<typeof CreateUserAccountInput>,
  ) => Effect.Effect<
    UserAccount,
    | import("effect/Schema").SchemaError
    | UserAccountAlreadyExists
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
  readonly createForTenant: (
    input: Schema.Codec.Encoded<typeof CreateUserAccountForTenantInput>,
  ) => Effect.Effect<
    UserAccount,
    | IdentityAuthorizationDenied
    | import("effect/Schema").SchemaError
    | UserAccountAlreadyExists
    | import("../../../foundation/mod.ts").DatabaseFailure
    | import("../../messaging/mod.ts").EventIdempotencyConflict
  >
  readonly resolveExternalSubject: (
    input: Schema.Codec.Encoded<typeof ExternalSubject>,
  ) => Effect.Effect<
    UserAccount,
    | import("./errors.ts").ExternalSubjectNotFound
    | import("effect/Schema").SchemaError
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
  readonly bindExternalSubject: (
    input: Schema.Codec.Encoded<typeof BindExternalSubjectInput>,
  ) => Effect.Effect<
    UserAccount,
    | import("./errors.ts").ExternalSubjectAlreadyBound
    | import("./errors.ts").UserAccountNotFound
    | import("effect/Schema").SchemaError
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
  readonly getById: (
    id: string,
  ) => Effect.Effect<
    UserAccount,
    | import("./errors.ts").UserAccountNotFound
    | import("effect/Schema").SchemaError
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
  readonly getByIds: (
    ids: readonly string[],
  ) => Effect.Effect<
    readonly UserAccount[],
    import("effect/Schema").SchemaError | import("../../../foundation/mod.ts").DatabaseFailure
  >
  readonly getAuthenticationState: (
    id: string,
  ) => Effect.Effect<
    UserAccountAuthenticationState,
    | import("./errors.ts").UserAccountNotFound
    | import("effect/Schema").SchemaError
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
  readonly list: () => Effect.Effect<
    readonly UserAccount[],
    import("../../../foundation/mod.ts").DatabaseFailure
  >
  readonly update: (
    input: Schema.Codec.Encoded<typeof UpdateUserAccountInput>,
  ) => Effect.Effect<
    UserAccount,
    | import("./errors.ts").UserAccountAlreadyExists
    | import("./errors.ts").UserAccountNotFound
    | import("effect/Schema").SchemaError
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
  /** Sets the caller's own name. Nobody names another person: an account may be in many tenants. */
  readonly setDisplayName: (
    input: Schema.Codec.Encoded<typeof SetDisplayNameInput>,
  ) => Effect.Effect<
    UserAccount,
    | import("./errors.ts").UserAccountNotFound
    | import("effect/Schema").SchemaError
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
  readonly disable: (
    id: string,
  ) => Effect.Effect<
    UserAccount,
    | import("./errors.ts").UserAccountNotFound
    | import("effect/Schema").SchemaError
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
  readonly enable: (
    id: string,
  ) => Effect.Effect<
    UserAccount,
    | import("./errors.ts").UserAccountNotFound
    | import("effect/Schema").SchemaError
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
  readonly remove: (
    id: string,
  ) => Effect.Effect<
    void,
    | import("./errors.ts").UserAccountNotFound
    | import("effect/Schema").SchemaError
    | import("../../../foundation/mod.ts").DatabaseFailure
  >
}

export const UserAccountService = Context.Service<UserAccountService>("tumaata/UserAccountService")
