import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  InstantString,
  TrimmedText,
  Uuid,
} from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import { Capability } from "./contract.ts"
import type {
  ApplicationAlreadyInstalled,
  ApplicationNotFound,
  ApplicationRefused,
  AuthorizationDenied,
  DutyConflictOpen,
  GrantLegalEntityNotFound,
} from "./errors.ts"
import { RuleChangeNote } from "./rule-history-contract.ts"

const KeyPart = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/), Schema.isMaxLength(4_096))

const keyFields = {
  kid: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,100}$/)),
  // A private key that was pasted by mistake is refused, and so never stored.
  d: Schema.optionalKey(Schema.Never),
  priv: Schema.optionalKey(Schema.Never),
}

/** The public half of a key with which the application signs its tokens, as a JWK. */
export const ApplicationKey = Schema.Union([
  Schema.Struct({
    ...keyFields,
    kty: Schema.Literal("OKP"),
    crv: Schema.Literal("Ed25519"),
    x: KeyPart,
  }),
  Schema.Struct({
    ...keyFields,
    kty: Schema.Literal("EC"),
    crv: Schema.Literal("P-256"),
    x: KeyPart,
    y: KeyPart,
  }),
  Schema.Struct({
    ...keyFields,
    kty: Schema.Literal("AKP"),
    alg: Schema.Literal("ML-DSA-65"),
    pub: KeyPart,
  }),
])

export type ApplicationKey = Schema.Schema.Type<typeof ApplicationKey>

const differ = <A>(name: (value: A) => string) =>
  Schema.makeFilter(
    (values: ReadonlyArray<A>) => new Set(values.map(name)).size === values.length,
    {
      expected: "no two alike",
    },
  )

const Scopes = Schema.Array(Capability).check(
  Schema.isMaxLength(100),
  differ((capability) => capability),
)

const isDeliveryAddress = (text: string) => {
  const url = URL.canParse(text) ? new URL(text) : undefined

  return (
    url !== undefined &&
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.hash === "" &&
    // A name of the internet ends in letters, so no address and no name of a local network.
    /\.[a-z][a-z0-9-]*$/.test(url.hostname)
  )
}

/** A server on the internet. Where its name leads is checked when something is sent. */
const DeliveryAddress = Schema.String.check(
  Schema.isMaxLength(2_000),
  Schema.makeFilter(isDeliveryAddress, {
    expected: "an https address of a server on the internet",
  }),
)

const isOrigin = (text: string) => isDeliveryAddress(text) && new URL(text).origin === text

/** Only the server, such as `https://kurir.example.com`. */
const Origin = Schema.String.check(
  Schema.isMaxLength(300),
  Schema.makeFilter(isOrigin, {
    expected: "the https address of a server on the internet, without a path",
  }),
)

/** A kind of report, in the words that tumaata shows for it (ADR-0315). */
export const ApplicationReportKind = Schema.Struct({
  kind: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{1,62}$/)),
  words: Schema.Struct({ id: TrimmedText(60), en: TrimmedText(60) }),
  /** The things that a report of this kind can be about, such as `sales.delivery`. */
  about: Schema.Array(Schema.String.check(Schema.isMaxLength(120))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(20),
    differ((type) => type),
  ),
  /** The flow whose owner answers when nobody takes what a report asks. */
  flow: Schema.String.check(Schema.isMaxLength(60)),
})

export type ApplicationReportKind = Schema.Schema.Type<typeof ApplicationReportKind>

/** Parts of a manifest that nothing reads yet. They are refused, so that nobody believes they work. */
const notYet = Schema.optionalKey(Schema.Never)

/** What an application says about itself. Saying it gives no right (ADR-0311). */
export const ApplicationManifest = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{2,62}$/)),
  version: Schema.String.check(
    Schema.isPattern(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/),
    Schema.isMaxLength(64),
  ),
  /** What screens call it. */
  name: TrimmedText(100),
  /** It cannot work without these. Empty only when it does everything for people. */
  scopes: Scopes,
  /** It works without these, and an administrator may leave each of them out. */
  optionalScopes: Schema.optionalKey(Scopes),
  /** What it does for a person who agrees, and never more than that person may (ADR-0316). */
  forPeople: Schema.optionalKey(Schema.Struct({ scopes: Scopes.check(Schema.isMinLength(1)) })),
  /** Two or three while a new key takes over from an old one. */
  keys: Schema.Array(ApplicationKey).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(3),
    differ(({ kid }) => kid),
  ),
  /** The events that it is told of, such as `sales.order.confirmed@1` (ADR-0312). */
  listens: Schema.optionalKey(
    Schema.Array(
      Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_.]{2,120}@[1-9]\d{0,4}$/)),
    ).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(100),
      differ((event) => event),
    ),
  ),
  /** Where they are sent. */
  deliverTo: Schema.optionalKey(DeliveryAddress),
  /** What it reports about things in tumaata (ADR-0315). */
  reports: Schema.optionalKey(
    Schema.Array(ApplicationReportKind).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(20),
      differ(({ kind }) => kind),
    ),
  ),
  /** The server on which its reports open. Without it a report has no link. */
  opensAt: Schema.optionalKey(Origin),
  tumaata: notYet,
  steps: notYet,
  places: notYet,
}).check(
  Schema.makeFilter(
    ({ listens, deliverTo }) => (listens === undefined) === (deliverTo === undefined),
    {
      expected: "both listens and deliverTo, or neither",
    },
  ),
  Schema.makeFilter(({ scopes, forPeople }) => scopes.length > 0 || forPeople !== undefined, {
    expected: "scopes of its own, or for people",
  }),
)

export type ApplicationManifest = Schema.Schema.Type<typeof ApplicationManifest>

/** How far one capability goes, whether it is used for a person or not (ADR-0316). */
export const ApplicationLimit = Schema.Struct({
  capability: Capability,
  /** At most this many requests a day (UTC) that change something. */
  perDay: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 })),
  ),
  /** The last day it holds (UTC). */
  until: Schema.optionalKey(CalendarDate),
}).check(
  Schema.makeFilter(({ perDay, until }) => perDay !== undefined || until !== undefined, {
    expected: "a number for each day, a last day, or both",
  }),
)

export type ApplicationLimit = Schema.Schema.Type<typeof ApplicationLimit>

const Limits = Schema.Array(ApplicationLimit).check(
  Schema.isMaxLength(200),
  differ(({ capability }) => capability),
)

/** What an administrator approves: the manifest, what of it that is optional, and where. */
export const ApproveApplicationPayload = Schema.Struct({
  manifest: ApplicationManifest,
  /** The optional scopes that it gets too. */
  approvedScopes: Scopes,
  /** Only these legal entities, or null for the whole tenant. */
  legalEntityIds: Schema.NullOr(
    Schema.Array(Uuid).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(200),
      differ((id) => id),
    ),
  ),
  limits: Schema.optionalKey(Limits),
  ...RuleChangeNote,
})

const Scoped = { principal: Principal, tenantId: Uuid }

export const InstallApplicationInput = Schema.Struct({
  ...Scoped,
  ...ApproveApplicationPayload.fields,
})

export const ChangeApplicationInput = Schema.Struct({
  ...Scoped,
  applicationId: Uuid,
  ...ApproveApplicationPayload.fields,
})

export const RemoveApplicationPayload = Schema.Struct(RuleChangeNote)

export const RemoveApplicationInput = Schema.Struct({
  ...Scoped,
  applicationId: Uuid,
  ...RuleChangeNote,
})

export const ListApplicationsInput = Schema.Struct(Scoped)

export const Application = Schema.Struct({
  /** The `iss` of its tokens, and the actor in every record of what it did. */
  id: Uuid,
  manifest: ApplicationManifest,
  capabilities: Schema.Array(
    Schema.Struct({
      capability: Capability,
      /** The last day it used this (UTC); null when it never did. */
      lastUsedOn: Schema.NullOr(Schema.String),
    }),
  ),
  /** What it may do for people who agreed. */
  forPeople: Schema.Array(Capability),
  limits: Schema.Array(ApplicationLimit),
  legalEntityIds: Schema.NullOr(Schema.Array(Uuid)),
  installedBy: Uuid,
  installedAt: InstantString,
  removedAt: Schema.NullOr(InstantString),
  removedBy: Schema.NullOr(Uuid),
})

export type Application = Schema.Schema.Type<typeof Application>

type Refusal =
  | ApplicationRefused
  | DutyConflictOpen
  | GrantLegalEntityNotFound
  | AuthorizationDenied
  | DatabaseFailure
  | Schema.SchemaError

export interface ApplicationService {
  /** Those installed now and those removed, because records still name them. */
  readonly list: (
    input: Schema.Codec.Encoded<typeof ListApplicationsInput>,
  ) => Effect.Effect<
    ReadonlyArray<Application>,
    AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
  readonly install: (
    input: Schema.Codec.Encoded<typeof InstallApplicationInput>,
  ) => Effect.Effect<Application, ApplicationAlreadyInstalled | Refusal>
  /** Another version, other rights, or other keys. What the new approval leaves out ends at once. */
  readonly change: (
    input: Schema.Codec.Encoded<typeof ChangeApplicationInput>,
  ) => Effect.Effect<Application, ApplicationNotFound | Refusal>
  /** Its next request is refused. */
  readonly remove: (
    input: Schema.Codec.Encoded<typeof RemoveApplicationInput>,
  ) => Effect.Effect<
    void,
    ApplicationNotFound | AuthorizationDenied | DatabaseFailure | Schema.SchemaError
  >
}

export const ApplicationService = Context.Service<ApplicationService>("tumaata/ApplicationService")
