import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpApi from "effect/http-api/HttpApi"
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpApiSecurity from "effect/http-api/HttpApiSecurity"
import * as Match from "effect/Match"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type * as SchemaIssue from "effect/SchemaIssue"

import { ConsistencyToken, ReplicaConsistencyFailure } from "../../../foundation/mod.ts"
import type { Principal } from "../../auth/mod.ts"

export class CurrentPrincipal extends Context.Service<CurrentPrincipal, Principal>()(
  "tumaata/Http/CurrentPrincipal",
) {}

export class ApiUnauthorized extends Schema.TaggedError<ApiUnauthorized>()(
  "ApiUnauthorized",
  { code: Schema.Literal("unauthorized") },
  { httpApiStatus: 401 },
) {}

/** One part of the input that was refused: where it is, and what is wrong there (ADR-0292). */
export const InvalidField = Schema.Struct({
  /** From the outside in, such as `["lines", 0, "quantity"]`. Empty for the input as a whole. */
  path: Schema.Array(Schema.Union([Schema.String, Schema.Int])),
  problem: Schema.Literals(["missing", "unexpected", "invalid"]),
})

export type InvalidField = Schema.Schema.Type<typeof InvalidField>

/** The caller sent something the endpoint does not take; the same request will be refused again. */
export class ApiInvalidRequest extends Schema.TaggedError<ApiInvalidRequest>()(
  "ApiInvalidRequest",
  {
    /** `invalid_request`, or the business code of a rule that one value breaks on its own. */
    code: Schema.String,
    fields: Schema.Array(InvalidField),
  },
  { httpApiStatus: 400 },
) {}

export class ApiForbidden extends Schema.TaggedError<ApiForbidden>()(
  "ApiForbidden",
  {
    /** `daily_limit_reached` is for an application, which may go on tomorrow in UTC (ADR-0316). */
    code: Schema.Literals(["forbidden", "daily_limit_reached"]),
  },
  { httpApiStatus: 403 },
) {}

/** Allowed, but only after a fresh sign-in with a second factor (ADR-0240); the client may repeat it then. */
export class ApiStepUpRequired extends Schema.TaggedError<ApiStepUpRequired>()(
  "ApiStepUpRequired",
  { code: Schema.Literal("step_up_required") },
  { httpApiStatus: 403 },
) {}

/** The tenant asks this person for a second factor, and they signed in without one (ADR-0244). */
export class ApiSecondFactorRequired extends Schema.TaggedError<ApiSecondFactorRequired>()(
  "ApiSecondFactorRequired",
  {
    code: Schema.Literal("second_factor_required"),
    /** Where the person adds one; the client adds `loginName`. Then they sign in again. */
    setUpUrl: Schema.String,
  },
  { httpApiStatus: 403 },
) {}

/** Marks an endpoint that needs a fresh sign-in with a second factor: `.annotate(NeedsStepUp, true)`. */
export const NeedsStepUp = Context.Reference<boolean>("tumaata/Http/NeedsStepUp", {
  defaultValue: () => false,
})

/** One application sends more than it may (ADR-0316); `Retry-After` says the same. */
export class ApiTooManyRequests extends Schema.TaggedError<ApiTooManyRequests>()(
  "ApiTooManyRequests",
  { code: Schema.Literal("too_many_requests"), retryAfterSeconds: Schema.Int },
  { httpApiStatus: 429 },
) {}

/**
 * Marks an endpoint that an application may call for a person who agreed: `.annotate(ForPeople, true)`. Only
 * one that checks a capability, never one that answers with what is the person's own (ADR-0316).
 */
export const ForPeople = Context.Reference<boolean>("tumaata/Http/ForPeople", {
  defaultValue: () => false,
})

export class ApiNotFound extends Schema.TaggedError<ApiNotFound>()(
  "ApiNotFound",
  { code: Schema.String },
  { httpApiStatus: 404 },
) {}

export class ApiConflict extends Schema.TaggedError<ApiConflict>()(
  "ApiConflict",
  {
    code: Schema.String,
    /** The capabilities a role cannot have for one legal entity, with `RoleCannotBeLimited`. */
    capabilities: Schema.optionalKey(Schema.Array(Schema.String)),
    /** The events an application cannot be told of, with `ApplicationEventNotOffered` and its like. */
    events: Schema.optionalKey(Schema.Array(Schema.String)),
    /** The things and flows an application cannot report for, with `ApplicationReportNotOffered`. */
    reports: Schema.optionalKey(Schema.Array(Schema.String)),
    /** Which duties clash, for whom, and in which legal entity, with `DutyConflictOpen`. */
    dutyConflicts: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          ruleId: Schema.String,
          risk: Schema.String,
          userAccountId: Schema.String,
          legalEntityId: Schema.NullOr(Schema.String),
          warehouseId: Schema.NullOr(Schema.String),
        }),
      ),
    ),
    /** What is wrong with a form and in which part, with `DocumentTemplateInvalid` and its like. */
    problems: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({ kind: Schema.String, node: Schema.String, detail: Schema.String }),
      ),
    ),
  },
  { httpApiStatus: 409 },
) {}

export class ApiServiceUnavailable extends Schema.TaggedError<ApiServiceUnavailable>()(
  "ApiServiceUnavailable",
  { code: Schema.Literal("service_unavailable") },
  { httpApiStatus: 503 },
) {}

export class BearerAuth extends HttpApiMiddleware.Service<
  BearerAuth,
  {
    provides: CurrentPrincipal
  }
>()("tumaata/Http/BearerAuth", {
  error: [
    ApiUnauthorized,
    ApiForbidden,
    ApiStepUpRequired,
    ApiSecondFactorRequired,
    ApiTooManyRequests,
    ApiServiceUnavailable,
  ],
  security: { bearer: HttpApiSecurity.bearer },
}) {}

/** The stable transport failures every protected endpoint may return. */
export const ApiErrors = [
  ApiInvalidRequest,
  ApiUnauthorized,
  ApiForbidden,
  ApiNotFound,
  ApiConflict,
  ApiServiceUnavailable,
] as const

export const MaxApiTextLength = 4_096
export const MaxApiIdentifierLength = 256
export const MaxApiCollectionItems = 1_000
export const Uuid = Schema.String.check(Schema.isUUID())

export const NonEmptyString = Schema.String.check(
  Schema.isPattern(/\S/),
  Schema.isMaxLength(MaxApiTextLength),
)

export const ShortString = Schema.String.check(
  Schema.isPattern(/\S/),
  Schema.isMaxLength(MaxApiIdentifierLength),
)

export const Email = Schema.String.check(
  Schema.isPattern(/^[^\s@]+@[^\s@]+$/),
  Schema.isMaxLength(320),
)

export const CurrencyCode = Schema.String.check(Schema.isPattern(/^[A-Za-z]{3}$/))

export const PositiveInt = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 2_147_483_647 }),
)

export const BoundedArray = <S extends Schema.Constraint>(schema: S) =>
  Schema.Array(schema).check(Schema.isMaxLength(MaxApiCollectionItems))

/** An optional `limit` query parameter between 1 and 200. */
export const ReadLimit = Schema.optionalKey(
  Schema.NumberFromString.pipe(
    Schema.check(Schema.isInt()),
    Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
  ),
)

export const TenantHeaders = { "x-tenant-id": Uuid }

export const ConsistencyHeaders = {
  ...TenantHeaders,
  "x-tumaata-consistency-token": Schema.optionalKey(ConsistencyToken),
}

/** The composed API's identifier; module groups are built against an API with the same id. */
export const TumaataApiId = "tumaata"

/** Every refused part at once, so that a form can mark all of them (ADR-0292). */
export const everyProblem = { errors: "all" } as const

/** A one-group API a module builds its handlers against; the composed API adds the same group. */
export const moduleApi = <const Group extends HttpApiGroup.Constraint>(group: Group) =>
  HttpApi.make(TumaataApiId).add(group).annotate(HttpApi.PayloadParseOptions, everyProblem)

export type ApiErrorKind =
  | "forbidden"
  | "not_found"
  | "conflict"
  | "invalid_request"
  | "service_unavailable"

const problemOf = Match.type<SchemaIssue.Issue>().pipe(
  Match.tag("MissingKey", () => "missing" as const),
  Match.tag("UnexpectedKey", () => "unexpected" as const),
  Match.orElse(() => "invalid" as const),
)

const pathPart = (key: PropertyKey) => (Predicate.isNumber(key) ? key : String(key))

/** At most this many are named, so a long list of wrong lines stays a small answer. */
export const maxInvalidFields = 50

/** The refused parts below an issue, from the outside in. A union with several candidates is one part. */
const refusedParts = (
  issue: SchemaIssue.Issue,
  path: InvalidField["path"],
): ReadonlyArray<InvalidField> => {
  const within = (issues: ReadonlyArray<SchemaIssue.Issue>) =>
    issues.flatMap((inner) => refusedParts(inner, path))

  const refused = [{ path, problem: problemOf(issue) }]

  return Match.value(issue).pipe(
    Match.tag("Pointer", (at) => refusedParts(at.issue, [...path, ...at.path.map(pathPart)])),
    Match.tag("Filter", "Encoding", (at) => within([at.issue])),
    Match.tag("Composite", (at) => within(at.issues)),
    Match.tag("AnyOf", (at) => (at.issues.length === 1 ? within(at.issues) : refused)),
    Match.orElse(() => refused),
  )
}

/** Names each refused part once and never its value, which may be a secret. */
export const invalidFields = (issue: SchemaIssue.Issue): ReadonlyArray<InvalidField> => {
  const found = new Map<string, InvalidField>()

  for (const field of refusedParts(issue, [])) {
    const key = JSON.stringify(field.path)

    if (!found.has(key)) found.set(key, field)
  }

  return [...found.values()].slice(0, maxInvalidFields)
}

/** Transport policy for framework-level failures that any module operation can raise. */
export const BaseApiErrorPolicy = {
  AuthorizationDenied: "forbidden",
  DatabaseFailure: "service_unavailable",
  EventIdempotencyConflict: "conflict",
  ReplicaConsistencyFailure: "service_unavailable",
  SchemaError: "invalid_request",
} as const satisfies Record<string, ApiErrorKind>

export type ApiFailure<Policy extends Record<string, ApiErrorKind>> =
  | ReplicaConsistencyFailure
  | Schema.SchemaError
  | { readonly _tag: Exclude<keyof Policy & string, "ReplicaConsistencyFailure" | "SchemaError"> }

/**
 * Builds a closed transport mapping for a module's routes: every failure tag must be listed, and
 * none exposes database or provider detail.
 */
const transportErrors = {
  forbidden: () => new ApiForbidden({ code: "forbidden" }),
  not_found: (tag: string) => new ApiNotFound({ code: tag }),
  invalid_request: (tag: string) => new ApiInvalidRequest({ code: tag, fields: [] }),
  service_unavailable: () => new ApiServiceUnavailable({ code: "service_unavailable" }),
  conflict: (tag: string) => new ApiConflict({ code: tag }),
} satisfies Record<ApiErrorKind, (tag: string) => object>

export const invalidRequest = (error: Schema.SchemaError) =>
  new ApiInvalidRequest({ code: "invalid_request", fields: invalidFields(error.issue) })

// A bad or mismatched token is the caller's to fix; any other replica failure is availability.
const invalidConsistencyTokenReasons = new Set<ReplicaConsistencyFailure["reason"]>([
  "invalid_token",
  "expired_token",
  "tenant_mismatch",
  "placement_mismatch",
])

export const apiErrorMapping = <const Policy extends Record<string, ApiErrorKind>>(
  policy: Policy,
) => {
  const toApiError = (error: ApiFailure<Policy>) => {
    if (Schema.isSchemaError(error)) return invalidRequest(error)

    if (Predicate.hasProperty(error, "dailyLimit") && error.dailyLimit === true) {
      return new ApiForbidden({ code: "daily_limit_reached" })
    }

    if (!(error instanceof ReplicaConsistencyFailure)) {
      return transportErrors[policy[error._tag]](error._tag)
    }

    return invalidConsistencyTokenReasons.has(error.reason)
      ? new ApiConflict({ code: "invalid_consistency_token" })
      : new ApiServiceUnavailable({ code: "service_unavailable" })
  }

  const apiEffect = <A, E extends ApiFailure<Policy>, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.mapError(toApiError))

  return { toApiError, apiEffect }
}
