import type * as Schema from "effect/Schema"
import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"

import {
  ExternalProviderUnavailable,
  InvalidExternalAssertion,
} from "../../../framework/modules/auth/mod.ts"
import type { OidcAuthenticationConfiguration } from "../config.ts"
import {
  makeIdentityProviderStatus,
  makeOidcIdentityProvider,
  withEmergencyIssuer,
} from "./oidc.ts"

const encode = (value: Schema.Json) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "")

const encodeBytes = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "")

const oidcConfiguration = {
  profile: "oidc" as const,
  issuerUrl: "https://issuer.example.test",
  audience: "tumaata-api",
  clientId: "tumaata-web",
  authorizationEndpoint: "https://issuer.example.test/authorize",
  tokenEndpoint: "https://issuer.example.test/token",
  jwksUri: "https://issuer.example.test/jwks",
  redirectUri: "http://127.0.0.1:5173/auth/callback",
  scopes: ["openid"],
  algorithms: ["RS256"],
} satisfies OidcAuthenticationConfiguration

const provider = makeOidcIdentityProvider(oidcConfiguration)
const withProvider = (token: string) => provider.authenticate(token)

it.effect("accepts a valid OIDC assertion and rejects invalid claims", () =>
  Effect.gen(function* () {
    const keys = yield* Effect.promise(() =>
      crypto.subtle.generateKey(
        {
          name: "RSASSA-PKCS1-v1_5",
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: "SHA-256",
        },
        true,
        ["sign", "verify"],
      ),
    )

    const publicJwk = yield* Effect.promise(() => crypto.subtle.exportKey("jwk", keys.publicKey))
    const jwk = { ...publicJwk, kid: "test-key", alg: "RS256", use: "sig" }
    const originalFetch = globalThis.fetch
    // SAFETY: the fake answers like fetch for the one request this test makes.
    globalThis.fetch = (() =>
      Promise.resolve(
        new Response(JSON.stringify({ keys: [jwk] }), {
          headers: { "content-type": "application/json" },
        }),
      )) as typeof fetch

    const now = Math.floor(Date.now() / 1_000)
    const header = encode({ alg: "RS256", kid: "test-key", typ: "JWT" })

    const payload = encode({
      iss: oidcConfiguration.issuerUrl,
      sub: "subject-123",
      aud: oidcConfiguration.audience,
      iat: now,
      exp: now + 300,
      email: "claim@example.com",
      roles: ["administrator"],
      tenantId: "attacker-tenant",
      capabilities: ["accounting.post"],
    })

    const signingInput = `${header}.${payload}`

    const signature = yield* Effect.promise(() =>
      crypto.subtle.sign(
        { name: "RSASSA-PKCS1-v1_5" },
        keys.privateKey,
        new TextEncoder().encode(signingInput),
      ),
    )

    const signaturePart = encodeBytes(new Uint8Array(signature))
    const token = `${signingInput}.${signaturePart}`
    const identity = yield* withProvider(token)
    assert.deepStrictEqual(identity, {
      issuer: oidcConfiguration.issuerUrl,
      subject: "subject-123",
      issuedAt: now,
    })

    const expiredPayload = encode({
      iss: oidcConfiguration.issuerUrl,
      sub: "subject-123",
      aud: oidcConfiguration.audience,
      iat: 1,
      exp: 1,
    })

    assert.instanceOf(
      yield* Effect.flip(withProvider(`${header}.${expiredPayload}.${signaturePart}`)),
      InvalidExternalAssertion,
    )

    const malformedNbfPayload = encode({
      iss: oidcConfiguration.issuerUrl,
      sub: "subject-123",
      aud: oidcConfiguration.audience,
      iat: now,
      exp: now + 300,
      nbf: "now",
    })

    assert.instanceOf(
      yield* Effect.flip(withProvider(`${header}.${malformedNbfPayload}.${signaturePart}`)),
      InvalidExternalAssertion,
    )

    const unknownKid = encode({ alg: "RS256", kid: "unknown-key", typ: "JWT" })
    assert.instanceOf(
      yield* Effect.flip(withProvider(`${unknownKid}.${payload}.${signaturePart}`)),
      ExternalProviderUnavailable,
    )
    yield* Effect.sync(() => (globalThis.fetch = originalFetch))
  }),
)

type TestKey = {
  readonly alg: string
  readonly kid: string
  readonly privateKey: CryptoKey
  readonly sign: Algorithm | EcdsaParams
  readonly jwk: JsonWebKey & { readonly kid: string }
}

const makeKey = (
  alg: string,
  generate: Algorithm | RsaHashedKeyGenParams | EcKeyGenParams,
  sign: Algorithm | EcdsaParams,
) =>
  Effect.promise(async (): Promise<TestKey> => {
    // SAFETY: every algorithm used here is a signature algorithm, which generates a pair.
    const pair = (await crypto.subtle.generateKey(generate, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair

    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey)

    return { alg, kid: alg, privateKey: pair.privateKey, sign, jwk: { ...jwk, kid: alg } }
  })

const rsaKey = (modulusLength: number) =>
  makeKey(
    "RS256",
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    { name: "RSASSA-PKCS1-v1_5" },
  )

const signToken = (key: TestKey, issuerUrl: string = oidcConfiguration.issuerUrl) =>
  Effect.promise(async () => {
    const now = Math.floor(Date.now() / 1_000)

    const signingInput = `${encode({ alg: key.alg, kid: key.kid })}.${encode({
      iss: issuerUrl,
      sub: "subject-123",
      aud: oidcConfiguration.audience,
      iat: now,
      exp: now + 300,
    })}`

    const signature = await crypto.subtle.sign(
      key.sign,
      key.privateKey,
      new TextEncoder().encode(signingInput),
    )

    return `${signingInput}.${encodeBytes(new Uint8Array(signature))}`
  })

/** Answers every request for the keys of the issuer, and counts them. */
const publishKeys = (keys: readonly TestKey[]) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const originalFetch = globalThis.fetch
      const requests = { count: 0, originalFetch }
      // SAFETY: the fake answers like fetch for the only address the adapter reads.
      globalThis.fetch = (() => {
        requests.count += 1

        return Promise.resolve(new Response(JSON.stringify({ keys: keys.map((key) => key.jwk) })))
      }) as typeof fetch

      return requests
    }),
    ({ originalFetch }) => Effect.sync(() => (globalThis.fetch = originalFetch)),
  )

it.effect("accepts each listed algorithm and refuses one that is not listed", () =>
  Effect.gen(function* () {
    const keys = [
      yield* rsaKey(2_048),
      yield* makeKey(
        "ES256",
        { name: "ECDSA", namedCurve: "P-256" },
        { name: "ECDSA", hash: "SHA-256" },
      ),
      yield* makeKey("EdDSA", { name: "Ed25519" }, { name: "Ed25519" }),
      yield* makeKey("ML-DSA-65", { name: "ML-DSA-65" }, { name: "ML-DSA-65" }),
      yield* makeKey("ML-DSA-87", { name: "ML-DSA-87" }, { name: "ML-DSA-87" }),
    ]

    yield* publishKeys(keys)

    const postQuantum = makeOidcIdentityProvider({
      ...oidcConfiguration,
      algorithms: ["ML-DSA-65"],
    })

    const all = makeOidcIdentityProvider({
      ...oidcConfiguration,
      algorithms: ["RS256", "ES256", "EdDSA", "ML-DSA-65", "ML-DSA-87"],
    })

    for (const key of keys) {
      const token = yield* signToken(key)
      assert.strictEqual((yield* all.authenticate(token)).subject, "subject-123")

      if (key.alg === "ML-DSA-65") {
        assert.strictEqual((yield* postQuantum.authenticate(token)).subject, "subject-123")
      } else {
        assert.instanceOf(
          yield* Effect.flip(postQuantum.authenticate(token)),
          InvalidExternalAssertion,
        )
      }
    }
  }),
)

it.effect("refuses an RSA key under 2048 bits", () =>
  Effect.gen(function* () {
    const weak = yield* rsaKey(1_024)
    yield* publishKeys([weak])
    const issuer = makeOidcIdentityProvider(oidcConfiguration)
    assert.instanceOf(
      yield* Effect.flip(issuer.authenticate(yield* signToken(weak))),
      InvalidExternalAssertion,
    )
  }),
)

it.effect("does not ask the issuer for its keys again for every unknown key ID", () =>
  Effect.gen(function* () {
    const known = yield* rsaKey(2_048)
    const requests = yield* publishKeys([known])
    const issuer = makeOidcIdentityProvider(oidcConfiguration)
    const token = yield* signToken({ ...known, kid: "unknown" })

    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.instanceOf(yield* Effect.flip(issuer.authenticate(token)), ExternalProviderUnavailable)
    }

    assert.strictEqual(requests.count, 1)
  }),
)

it.effect("reads each issuer with its own keys, and says whether the normal one answers", () =>
  Effect.gen(function* () {
    const key = yield* rsaKey(2_048)
    const other = yield* rsaKey(2_048)

    const emergency = {
      ...oidcConfiguration,
      issuerUrl: "https://emergency.example.test",
      jwksUri: "https://emergency.example.test/jwks",
    }

    const outage = { normal: true, requests: 0 }

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const originalFetch = globalThis.fetch
        // SAFETY: the fake answers like fetch for the two addresses the adapter reads.
        globalThis.fetch = ((address: string) => {
          const isEmergency = address === emergency.jwksUri

          if (!isEmergency) outage.requests += 1

          return Promise.resolve(
            isEmergency || !outage.normal
              ? new Response(JSON.stringify({ keys: [(isEmergency ? other : key).jwk] }))
              : new Response("", { status: 503 }),
          )
        }) as typeof fetch

        return originalFetch
      }),
      (originalFetch) => Effect.sync(() => (globalThis.fetch = originalFetch)),
    )

    const both = withEmergencyIssuer(
      makeOidcIdentityProvider(oidcConfiguration),
      emergency,
      yield* makeIdentityProviderStatus(oidcConfiguration),
    )

    const token = yield* signToken(other, emergency.issuerUrl)
    assert.deepStrictEqual((yield* both.authenticate(token)).emergency, {
      providerAvailable: false,
    })

    // The answer is kept for a moment, so tokens cannot make the API flood the issuer.
    outage.normal = false
    yield* both.authenticate(token)
    assert.strictEqual(outage.requests, 1)

    yield* TestClock.adjust("11 seconds")
    assert.deepStrictEqual((yield* both.authenticate(token)).emergency, {
      providerAvailable: true,
    })

    // The normal issuer's own tokens never count as emergency, nor its key for the other issuer.
    assert.isUndefined((yield* both.authenticate(yield* signToken(key))).emergency)
    assert.instanceOf(
      yield* Effect.flip(both.authenticate(yield* signToken(key, emergency.issuerUrl))),
      InvalidExternalAssertion,
    )
  }),
)
