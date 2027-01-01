import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { omitUndefined } from "../../framework/foundation/mod.ts"
import { SigningAlgorithm } from "../../framework/modules/auth/mod.ts"
import { WebhookPublicKey } from "../../framework/modules/integrations/mod.ts"

export const DeploymentProfile = Schema.Literals(["entry", "standard", "scale", "enterprise"])

export type DeploymentProfile = Schema.Schema.Type<typeof DeploymentProfile>

const AuthenticationProfile = Schema.Literals(["transitional-local", "oidc"])

type AuthenticationProfile = Schema.Schema.Type<typeof AuthenticationProfile>

/** Signatures an issuer may be allowed to use. `none` and shared-secret `HS*` can never be listed. */
const isSigningAlgorithm = Schema.is(SigningAlgorithm)

export type TransitionalLocalAuthenticationConfiguration = {
  readonly profile: "transitional-local"
  readonly userAccountId?: string
  readonly userAccountEmail?: string
}

/** One OpenID Connect issuer that the API trusts. */
export type OidcIssuerConfiguration = {
  readonly issuerUrl: string
  readonly audience: string
  readonly clientId: string
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly jwksUri: string
  readonly redirectUri: string
  readonly scopes: readonly string[]
  /** The signatures accepted from this issuer; the header of a token never chooses one (ADR-0169). */
  readonly algorithms: readonly SigningAlgorithm[]
}

export type OidcAuthenticationConfiguration = OidcIssuerConfiguration & {
  readonly profile: "oidc"
  /** A second issuer that signs emergency accounts only (ADR-0169 decision 8). */
  readonly emergency?: OidcIssuerConfiguration
  /** The key with which administrators change the sign-in rules of a ZITADEL run beside tumaata (ADR-0241). */
  readonly zitadelRulesKey?: string
}

export type AuthenticationConfiguration =
  | TransitionalLocalAuthenticationConfiguration
  | OidcAuthenticationConfiguration

export type PostgresReadYourWritesRuntimeConfiguration = {
  readonly replicaUrl: string
  readonly placementId: string
  readonly secret: string
  readonly maxWaitMs: number
  readonly tokenTtlMs: number
}

// PostgreSQL is the only financial authority (ADR-0091).
export type TumaataRuntimeConfiguration = Readonly<{
  readonly deploymentProfile: DeploymentProfile
  readonly authentication?: AuthenticationConfiguration
  readonly postgresReadYourWrites?: PostgresReadYourWritesRuntimeConfiguration
  /** An e-mail worker runs, so requests to send are taken (ADR-0204). */
  readonly emailSending?: boolean
  /** Sensitive actions ask for a fresh sign-in with a second factor (ADR-0240). */
  readonly stepUpRequired?: boolean
  /** The public halves of the keys that sign events for applications. None: none are sent (ADR-0312). */
  readonly applicationEventKeys?: ReadonlyArray<string>
}>

export class RuntimeConfigurationFailure extends Schema.TaggedError<RuntimeConfigurationFailure>()(
  "RuntimeConfigurationFailure",
  {
    reason: Schema.Literals([
      "invalid_configuration",
      "missing_postgres_read_your_writes_configuration",
      "invalid_postgres_read_your_writes_configuration",
      "missing_oidc_configuration",
      "invalid_oidc_configuration",
      "missing_authentication_configuration",
    ]),
  },
) {}

export interface RuntimeEnvironment {
  readonly get: (name: string) => string | undefined
}

const NonEmptyString = Schema.String.check(Schema.isPattern(/\S/))

const Base64String = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/),
  Schema.isMaxLength(8_192),
)

const BoundedOidcString = NonEmptyString.pipe(Schema.check(Schema.isMaxLength(4_096)))

const OidcIssuerSettings = Schema.Struct({
  issuerUrl: BoundedOidcString,
  audience: BoundedOidcString,
  clientId: BoundedOidcString,
  authorizationEndpoint: BoundedOidcString,
  tokenEndpoint: BoundedOidcString,
  jwksUri: BoundedOidcString,
  redirectUri: BoundedOidcString,
  scopes: Schema.optionalKey(BoundedOidcString),
  algorithms: Schema.optionalKey(BoundedOidcString),
})

/** The same settings as the environment may leave them: each one present or not. */
const RawOidcIssuer = Schema.Struct({
  issuerUrl: Schema.optionalKey(BoundedOidcString),
  audience: Schema.optionalKey(BoundedOidcString),
  clientId: Schema.optionalKey(BoundedOidcString),
  authorizationEndpoint: Schema.optionalKey(BoundedOidcString),
  tokenEndpoint: Schema.optionalKey(BoundedOidcString),
  jwksUri: Schema.optionalKey(BoundedOidcString),
  redirectUri: Schema.optionalKey(BoundedOidcString),
  scopes: Schema.optionalKey(BoundedOidcString),
  algorithms: Schema.optionalKey(BoundedOidcString),
})

const RawRuntimeConfiguration = Schema.Struct({
  deploymentProfile: DeploymentProfile,
  authenticationProfile: Schema.optionalKey(AuthenticationProfile),
  transitionalUserAccountId: Schema.optionalKey(NonEmptyString),
  transitionalUserAccountEmail: Schema.optionalKey(NonEmptyString),
  stepUp: Schema.Literals(["off", "required"]),
  zitadelRulesKey: Schema.optionalKey(Base64String),
  oidc: RawOidcIssuer,
  emergencyOidc: RawOidcIssuer,
  applicationEventKeys: Schema.Array(WebhookPublicKey),
  postgresReadYourWrites: Schema.optionalKey(
    Schema.Struct({
      replicaUrl: NonEmptyString,
      placementId: NonEmptyString,
      secret: NonEmptyString,
      maxWaitMs: NonEmptyString,
      tokenTtlMs: NonEmptyString,
    }),
  ),
})

type RawRuntimeConfiguration = Schema.Schema.Type<typeof RawRuntimeConfiguration>

const invalid = (reason: RuntimeConfigurationFailure["reason"]) =>
  new RuntimeConfigurationFailure({ reason })

const withoutUndefined = <Fields extends { readonly [Key in keyof Fields]: unknown }>(
  values: Fields,
) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))

const isLoopback = (hostname: string) =>
  ["127.0.0.1", "localhost", "[::1]", "::1"].includes(hostname) || hostname.endsWith(".localhost")

const isPlainAddress = (url: URL) => url.username === "" && url.password === "" && url.hash === ""

const parseUrl = (value: string): string | undefined => {
  try {
    const url = new URL(value)

    const secure =
      url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname))

    return secure && isPlainAddress(url) ? value.trim() : undefined
  } catch {
    return undefined
  }
}

const parseSafeInteger = (value: string) => {
  if (!/^\d+$/.test(value)) return undefined
  const parsed = Number(value)

  return Number.isSafeInteger(parsed) ? parsed : undefined
}

const parsePostgresReadYourWritesConfiguration = (
  raw: RawRuntimeConfiguration["postgresReadYourWrites"],
): Effect.Effect<PostgresReadYourWritesRuntimeConfiguration, RuntimeConfigurationFailure> => {
  if (raw === undefined) {
    return Effect.fail(invalid("missing_postgres_read_your_writes_configuration"))
  }

  const maxWaitMs = parseSafeInteger(raw.maxWaitMs)
  const tokenTtlMs = parseSafeInteger(raw.tokenTtlMs)

  if (
    raw.replicaUrl.trim().length === 0 ||
    raw.placementId.trim().length === 0 ||
    new TextEncoder().encode(raw.secret).length < 32 ||
    maxWaitMs === undefined ||
    maxWaitMs < 1 ||
    maxWaitMs > 30_000 ||
    tokenTtlMs === undefined ||
    tokenTtlMs < 1 ||
    tokenTtlMs > 3_600_000
  ) {
    return Effect.fail(invalid("invalid_postgres_read_your_writes_configuration"))
  }

  return Effect.succeed({
    replicaUrl: raw.replicaUrl,
    placementId: raw.placementId,
    secret: raw.secret,
    maxWaitMs,
    tokenTtlMs,
  })
}

const readPostgresReadYourWritesValues = (
  environment: RuntimeEnvironment,
): Pick<RawRuntimeConfiguration, "postgresReadYourWrites"> => {
  if (environment.get("TUMAATA_POSTGRES_RYW_ENABLED") !== "true") return {}
  const replicaUrl = environment.get("POSTGRES_REPLICA_URL")
  const placementId = environment.get("TUMAATA_POSTGRES_PLACEMENT_ID")
  const secret = environment.get("TUMAATA_POSTGRES_CONSISTENCY_SECRET")

  if (replicaUrl === undefined || placementId === undefined || secret === undefined) return {}

  return {
    postgresReadYourWrites: {
      replicaUrl,
      placementId,
      secret,
      maxWaitMs: environment.get("TUMAATA_POSTGRES_RYW_MAX_WAIT_MS") ?? "1000",
      tokenTtlMs: environment.get("TUMAATA_POSTGRES_CONSISTENCY_TTL_MS") ?? "300000",
    },
  }
}

const readOidcIssuer = (environment: RuntimeEnvironment, prefix: string) =>
  withoutUndefined({
    issuerUrl: environment.get(`${prefix}_ISSUER_URL`),
    audience: environment.get(`${prefix}_AUDIENCE`),
    clientId: environment.get(`${prefix}_CLIENT_ID`),
    authorizationEndpoint: environment.get(`${prefix}_AUTHORIZATION_ENDPOINT`),
    tokenEndpoint: environment.get(`${prefix}_TOKEN_ENDPOINT`),
    jwksUri: environment.get(`${prefix}_JWKS_URI`),
    redirectUri: environment.get(`${prefix}_REDIRECT_URI`),
    scopes: environment.get(`${prefix}_SCOPES`),
    algorithms: environment.get(`${prefix}_ALGORITHMS`),
  })

const words = (value: string) => value.split(/\s+/).filter((word) => word.length > 0)

const parseOidcIssuer = Effect.fnUntraced(function* (raw: typeof RawOidcIssuer.Type) {
  const settings = yield* Schema.decodeUnknownEffect(OidcIssuerSettings)(raw).pipe(
    Effect.mapError(() => invalid("missing_oidc_configuration")),
  )

  const url = (value: string) => {
    const parsed = parseUrl(value)

    return parsed === undefined
      ? Effect.fail(invalid("invalid_oidc_configuration"))
      : Effect.succeed(parsed)
  }

  const scopes = words(settings.scopes ?? "openid profile email")
  const algorithms = words(settings.algorithms ?? "RS256")

  if (
    !scopes.includes("openid") ||
    algorithms.length === 0 ||
    !algorithms.every(isSigningAlgorithm)
  ) {
    return yield* Effect.fail(invalid("invalid_oidc_configuration"))
  }

  return {
    issuerUrl: yield* url(settings.issuerUrl),
    audience: settings.audience,
    clientId: settings.clientId,
    authorizationEndpoint: yield* url(settings.authorizationEndpoint),
    tokenEndpoint: yield* url(settings.tokenEndpoint),
    jwksUri: yield* url(settings.jwksUri),
    redirectUri: yield* url(settings.redirectUri),
    scopes,
    algorithms,
  } satisfies OidcIssuerConfiguration
})

const parseOidcAuthentication = Effect.fnUntraced(function* (
  raw: Pick<RawRuntimeConfiguration, "oidc" | "emergencyOidc" | "zitadelRulesKey">,
) {
  const normal = {
    profile: "oidc" as const,
    ...(yield* parseOidcIssuer(raw.oidc)),
    ...omitUndefined({ zitadelRulesKey: raw.zitadelRulesKey }),
  }

  if (Object.keys(raw.emergencyOidc).length === 0) return normal

  const emergency = yield* parseOidcIssuer(raw.emergencyOidc)

  // The same issuer, or the same keys under another name, would fail together with the normal one.
  if (emergency.issuerUrl === normal.issuerUrl || emergency.jwksUri === normal.jwksUri) {
    return yield* Effect.fail(invalid("invalid_oidc_configuration"))
  }

  return { ...normal, emergency }
})

export const parseRuntimeConfiguration = (environment: RuntimeEnvironment) =>
  Effect.gen(function* () {
    const raw = {
      deploymentProfile: environment.get("TUMAATA_DEPLOYMENT_PROFILE") ?? "entry",
      stepUp: environment.get("TUMAATA_STEP_UP") ?? "off",
      oidc: readOidcIssuer(environment, "TUMAATA_OIDC"),
      emergencyOidc: readOidcIssuer(environment, "TUMAATA_EMERGENCY_OIDC"),
      applicationEventKeys: words(environment.get("TUMAATA_APPLICATION_EVENTS_PUBLIC_KEYS") ?? ""),
      ...withoutUndefined({
        zitadelRulesKey: environment.get("TUMAATA_ZITADEL_RULES_KEY"),
        authenticationProfile: environment.get("TUMAATA_AUTH_PROFILE"),
        transitionalUserAccountId: environment.get("TUMAATA_TRANSITIONAL_USER_ACCOUNT_ID"),
        transitionalUserAccountEmail: environment.get("TUMAATA_TRANSITIONAL_USER_ACCOUNT_EMAIL"),
      }),
      ...readPostgresReadYourWritesValues(environment),
    }

    const decoded = yield* Schema.decodeUnknownEffect(RawRuntimeConfiguration)(raw).pipe(
      Effect.mapError(() => invalid("invalid_configuration")),
    )

    const postgresReadYourWrites =
      environment.get("TUMAATA_POSTGRES_RYW_ENABLED") === "true"
        ? yield* parsePostgresReadYourWritesConfiguration(decoded.postgresReadYourWrites)
        : undefined

    if (decoded.authenticationProfile === undefined) {
      return yield* Effect.fail(invalid("missing_authentication_configuration"))
    }

    const authentication: AuthenticationConfiguration =
      decoded.authenticationProfile === "transitional-local"
        ? {
            profile: "transitional-local",
            ...omitUndefined({ userAccountId: decoded.transitionalUserAccountId }),
            ...omitUndefined({
              userAccountEmail: decoded.transitionalUserAccountEmail?.trim().toLowerCase(),
            }),
          }
        : yield* parseOidcAuthentication(decoded)

    return {
      deploymentProfile: decoded.deploymentProfile,
      authentication,
      emailSending: environment.get("TUMAATA_EMAIL_SENDING") === "true",
      stepUpRequired: decoded.stepUp === "required",
      applicationEventKeys: decoded.applicationEventKeys,
      ...omitUndefined({ postgresReadYourWrites }),
    } satisfies TumaataRuntimeConfiguration
  })

export const readRuntimeConfiguration = (
  environment: RuntimeEnvironment = { get: (name) => process.env[name] },
) => parseRuntimeConfiguration(environment)
