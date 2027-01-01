import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Predicate from "effect/Predicate"

import { omitUndefined } from "../../../framework/foundation/mod.ts"
import {
  EmergencyIssuer,
  ExternalIdentity,
  IdentityProvider,
  type IdentityProviderContract,
  importSigningKey,
  InvalidTokenFormat,
  isJsonObject,
  isSignedBy,
  isSigningKey,
  type PublicJwk,
  readUnverified,
  SignInProofReader,
  type SignInProofReaderContract,
  SignInRulesProvider,
} from "../../../framework/modules/auth/mod.ts"
import {
  ExternalProviderUnavailable,
  InvalidExternalAssertion,
} from "../../../framework/modules/auth/mod.ts"
import type {
  OidcAuthenticationConfiguration,
  OidcIssuerConfiguration,
  TumaataRuntimeConfiguration,
} from "../config.ts"
import { makeZitadelSignInRules, zitadelSignInId } from "./zitadel.ts"

/** An unknown key ID reloads the keys, so without a pause any caller could make the API flood the issuer. */
const ReloadPauseMillis = 10_000

class ProviderUnavailable extends Error {}

/** The keys an issuer publishes now; an issuer without any cannot sign anybody in. */
const fetchKeys = async ({ jwksUri }: OidcIssuerConfiguration): Promise<readonly PublicJwk[]> => {
  const response = await fetch(jwksUri, {
    headers: { Accept: "application/json" },
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  }).catch(() => {
    throw new ProviderUnavailable()
  })

  const document = await readTextJson(response)

  if (!isJsonObject(document) || !Array.isArray(document.keys)) throw new ProviderUnavailable()
  // SAFETY: PublicJwk only adds optional members to a JSON object; each is compared before use.
  const keys = document.keys.filter(isJsonObject) as readonly PublicJwk[]

  if (keys.length === 0) throw new ProviderUnavailable()

  return keys
}

const readTextJson = async (response: Response): Promise<Schema.Json> => {
  if (!response.ok) throw new ProviderUnavailable()
  const text = await response.text()

  if (text.length > 1_048_576) throw new ProviderUnavailable()

  try {
    return Schema.decodeUnknownSync(Schema.Json)(JSON.parse(text))
  } catch {
    throw new ProviderUnavailable()
  }
}

const hasAudience = (audience: Schema.Json | undefined, expected: string): boolean =>
  Predicate.isString(audience)
    ? audience === expected
    : Array.isArray(audience) &&
      audience.every((value) => Predicate.isString(value)) &&
      audience.includes(expected)

/** The issuer a token names, before anything about it is verified: only to choose who verifies it. */
const claimedIssuer = (assertion: string) => {
  try {
    const { iss } = readUnverified(assertion).payload

    return Predicate.isString(iss) ? iss : undefined
  } catch {
    return undefined
  }
}

/** The claims of a token that this issuer signed for this audience and that is valid now. */
const makeTokenReader = (configuration: OidcIssuerConfiguration, expectedAudience: string) => {
  let cachedKeys: readonly PublicJwk[] | undefined
  let cachedUntil = 0
  let loadedAt = 0

  const loadKeys = async (force = false): Promise<readonly PublicJwk[]> => {
    const usableUntil = force ? loadedAt + ReloadPauseMillis : cachedUntil

    if (cachedKeys !== undefined && usableUntil > Date.now()) return cachedKeys

    const keys = await fetchKeys(configuration)
    cachedKeys = keys
    loadedAt = Date.now()
    cachedUntil = loadedAt + 300_000

    return keys
  }

  const verify = async (assertion: string) => {
    const token = readUnverified(assertion)
    const { header, payload } = token

    const algorithm = configuration.algorithms.find((allowed) => allowed === header.alg)

    if (algorithm === undefined || !Predicate.isString(header.kid)) throw new InvalidTokenFormat()
    const { kid } = header

    if (
      payload.iss !== configuration.issuerUrl ||
      !Predicate.isString(payload.sub) ||
      payload.sub.trim().length === 0 ||
      payload.sub.length > 1_024 ||
      !hasAudience(payload.aud, expectedAudience) ||
      !Predicate.isNumber(payload.exp) ||
      !Number.isInteger(payload.exp) ||
      !Predicate.isNumber(payload.iat) ||
      !Number.isInteger(payload.iat)
    )
      throw new InvalidTokenFormat()
    const now = Math.floor(Date.now() / 1_000)
    const nbf = payload.nbf

    if (
      payload.exp <= now ||
      payload.exp <= payload.iat ||
      (nbf !== undefined && (!Predicate.isNumber(nbf) || !Number.isInteger(nbf) || nbf > now + 60))
    ) {
      throw new InvalidTokenFormat()
    }

    if (payload.iat > now + 60) throw new InvalidTokenFormat()

    const isNamedKey = (key: PublicJwk) => isSigningKey(key, algorithm, kid)
    const jwk = (await loadKeys()).find(isNamedKey) ?? (await loadKeys(true)).find(isNamedKey)

    if (jwk === undefined) throw new ProviderUnavailable()

    const key = await importSigningKey(jwk, algorithm).catch(() => {
      throw new ProviderUnavailable()
    })

    const valid = await isSignedBy(token, key, algorithm)

    if (!valid) throw new InvalidTokenFormat()

    return { issuer: payload.iss, subject: payload.sub, issuedAt: payload.iat, claims: payload }
  }

  return (assertion: string) =>
    Effect.tryPromise({
      try: () => verify(assertion),
      catch: (error) =>
        error instanceof ProviderUnavailable
          ? new ExternalProviderUnavailable({})
          : new InvalidExternalAssertion({}),
    })
}

const decodeIdentity = Schema.decodeUnknownEffect(ExternalIdentity)

export const makeOidcIdentityProvider = (
  configuration: OidcIssuerConfiguration,
): IdentityProviderContract => {
  const read = makeTokenReader(configuration, configuration.audience)

  return {
    authenticate: Effect.fnUntraced(function* (assertion) {
      const { claims, ...identity } = yield* read(assertion)

      // Only an ID token carries it. ZITADEL signs both alike, and an ID token is no key to the API.
      if (claims.at_hash !== undefined) return yield* Effect.fail(new InvalidExternalAssertion({}))

      const signInId = Predicate.isString(claims.jti) ? zitadelSignInId(claims.jti) : undefined

      return yield* decodeIdentity({ ...identity, ...omitUndefined({ signInId }) }).pipe(
        Effect.mapError(() => new InvalidExternalAssertion({})),
      )
    }),
  }
}

/** What an ID token says about its sign-in (OpenID Connect Core, section 2; RFC 8176 for `mfa`). */
const SignInClaims = Schema.Struct({
  auth_time: Schema.Int,
  amr: Schema.optionalKey(Schema.Array(Schema.String)),
})

const decodeSignInClaims = Schema.decodeUnknownEffect(SignInClaims)

/** Reads the ID tokens that the trusted issuers give the web application. */
export const makeSignInProofReader = (
  issuers: ReadonlyArray<OidcIssuerConfiguration>,
  required: boolean,
): SignInProofReaderContract => {
  const readers = new Map(
    issuers.map((issuer) => [issuer.issuerUrl, makeTokenReader(issuer, issuer.clientId)]),
  )

  return {
    required,
    read: Effect.fnUntraced(function* (idToken) {
      const read = readers.get(claimedIssuer(idToken) ?? "")

      if (read === undefined) return yield* Effect.fail(new InvalidExternalAssertion({}))

      const { issuer, subject, claims } = yield* read(idToken)

      const { auth_time: authTime, amr = [] } = yield* decodeSignInClaims(claims).pipe(
        Effect.mapError(() => new InvalidExternalAssertion({})),
      )

      return {
        issuer,
        subject,
        authenticatedAt: new Date(authTime * 1_000),
        multiFactor: amr.includes("mfa"),
      }
    }),
  }
}

/** Whether the normal issuer answers now. */
export const IdentityProviderStatus = Context.Service<{
  readonly available: Effect.Effect<boolean>
}>("tumaata/IdentityProviderStatus")

/** Long enough that callers cannot make the API flood the issuer, short enough to follow an outage. */
const StatusSeconds = 10

export const makeIdentityProviderStatus = (configuration: OidcIssuerConfiguration) =>
  Effect.tryPromise(() => fetchKeys(configuration)).pipe(
    Effect.match({ onSuccess: () => true, onFailure: () => false }),
    Effect.cachedWithTTL(Duration.seconds(StatusSeconds)),
    Effect.map((available) => ({ available })),
  )

/** Reads a token of either issuer, each with its own keys, audience, and algorithms. */
export const withEmergencyIssuer = (
  normal: IdentityProviderContract,
  emergency: OidcIssuerConfiguration,
  status: { readonly available: Effect.Effect<boolean> },
): IdentityProviderContract => {
  const provider = makeOidcIdentityProvider(emergency)

  return {
    authenticate: (assertion) =>
      claimedIssuer(assertion) === emergency.issuerUrl
        ? Effect.zipWith(
            provider.authenticate(assertion),
            status.available,
            (identity, providerAvailable) => ({ ...identity, emergency: { providerAvailable } }),
          )
        : normal.authenticate(assertion),
  }
}

const oidcLayer = (
  { emergency, zitadelRulesKey, ...normal }: OidcAuthenticationConfiguration,
  stepUpRequired: boolean,
) => {
  const provider = makeOidcIdentityProvider(normal)
  const issuers = emergency === undefined ? [normal] : [normal, emergency]

  const proofs = Layer.merge(
    Layer.succeed(SignInProofReader, makeSignInProofReader(issuers, stepUpRequired)),
    zitadelRulesKey === undefined
      ? Layer.empty
      : Layer.succeed(
          SignInRulesProvider,
          makeZitadelSignInRules(normal.issuerUrl, zitadelRulesKey),
        ),
  )

  if (emergency === undefined) {
    return Layer.merge(proofs, Layer.succeed(IdentityProvider, provider))
  }

  return Layer.unwrap(
    Effect.map(makeIdentityProviderStatus(normal), (status) =>
      Layer.mergeAll(
        proofs,
        Layer.succeed(IdentityProvider, withEmergencyIssuer(provider, emergency, status)),
        Layer.succeed(EmergencyIssuer, { issuer: emergency.issuerUrl }),
        Layer.succeed(IdentityProviderStatus, status),
      ),
    ),
  )
}

/** Sign-in through the configured issuers; nothing when the deployment has none. */
export const identityProviderLayer = ({
  authentication,
  stepUpRequired = false,
}: TumaataRuntimeConfiguration) =>
  authentication?.profile === "oidc" ? oidcLayer(authentication, stepUpRequired) : Layer.empty
