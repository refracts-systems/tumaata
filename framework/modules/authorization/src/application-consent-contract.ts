import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, InstantString, Uuid } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import { Capability } from "./contract.ts"
import type {
  ApplicationConsentRefused,
  ApplicationNotFound,
  AuthorizationDenied,
} from "./errors.ts"

/** An application that can act for the person who asks. */
export const ApplicationForPeople = Schema.Struct({
  id: Uuid,
  name: Schema.String,
  /** What it may do for people who agree. */
  scopes: Schema.Array(Capability),
  /** What this person agreed to; null when they did not, or ended it. */
  agreed: Schema.NullOr(
    Schema.Struct({
      scopes: Schema.Array(Capability),
      since: InstantString,
      /** The last day it came for this person (UTC); null when it never did. */
      lastUsedOn: Schema.NullOr(Schema.String),
    }),
  ),
})

export type ApplicationForPeople = Schema.Schema.Type<typeof ApplicationForPeople>

/** The scopes as the person saw them, so that nobody agrees to what changed in between. */
export const AgreeToApplicationPayload = Schema.Struct({
  scopes: Schema.Array(Capability).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
})

const Scoped = { principal: Principal, tenantId: Uuid }

export const ApplicationConsentsInput = Schema.Struct(Scoped)
export const ApplicationConsentInput = Schema.Struct({ ...Scoped, applicationId: Uuid })

export const AgreeToApplicationInput = Schema.Struct({
  ...ApplicationConsentInput.fields,
  ...AgreeToApplicationPayload.fields,
})

/** Somebody who agreed, as the application itself reads them. */
export const AgreedPerson = Schema.Struct({
  userAccountId: Uuid,
  scopes: Schema.Array(Capability),
  since: InstantString,
})

export type AgreedPerson = Schema.Schema.Type<typeof AgreedPerson>

/** One request with which an application changed something. */
export const ApplicationChange = Schema.Struct({
  /** The person it acted for; null when it acted in its own name. */
  userAccountId: Schema.NullOr(Uuid),
  capability: Schema.String,
  method: Schema.String,
  path: Schema.String,
  at: InstantString,
})

export type ApplicationChange = Schema.Schema.Type<typeof ApplicationChange>

type Failure = DatabaseFailure | Schema.SchemaError

export interface ApplicationConsentService {
  /** The installed applications that act for people, and what this person agreed to. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ApplicationConsentsInput>,
  ) => Effect.Effect<ReadonlyArray<ApplicationForPeople>, ApplicationConsentRefused | Failure>
  readonly agree: (
    input: Schema.Codec.Encoded<typeof AgreeToApplicationInput>,
  ) => Effect.Effect<void, ApplicationConsentRefused | ApplicationNotFound | Failure>
  /** Its next request for this person is refused. Ending what has ended does nothing. */
  readonly end: (
    input: Schema.Codec.Encoded<typeof ApplicationConsentInput>,
  ) => Effect.Effect<void, ApplicationConsentRefused | Failure>
  /** For the application itself: for whom it may act now. */
  readonly people: (
    input: Schema.Codec.Encoded<typeof ApplicationConsentsInput>,
  ) => Effect.Effect<ReadonlyArray<AgreedPerson>, AuthorizationDenied | Failure>
  /** What it changed lately, newest first, for who manages applications. */
  readonly changes: (
    input: Schema.Codec.Encoded<typeof ApplicationConsentInput>,
  ) => Effect.Effect<ReadonlyArray<ApplicationChange>, AuthorizationDenied | Failure>
  /** What it changed lately for the person who asks. */
  readonly changesForMe: (
    input: Schema.Codec.Encoded<typeof ApplicationConsentInput>,
  ) => Effect.Effect<ReadonlyArray<ApplicationChange>, ApplicationConsentRefused | Failure>
}

export const ApplicationConsentService = Context.Service<ApplicationConsentService>(
  "tumaata/ApplicationConsentService",
)
