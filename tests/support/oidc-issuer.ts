import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import type { OidcIssuerConfiguration } from "../../erp/runtime/config.ts"

export const issuerAt = (host: string): OidcIssuerConfiguration => ({
  issuerUrl: `https://${host}`,
  audience: "tumaata-api",
  clientId: "tumaata-web",
  authorizationEndpoint: `https://${host}/authorize`,
  tokenEndpoint: `https://${host}/token`,
  jwksUri: `https://${host}/jwks`,
  redirectUri: "https://app.example.test/auth/callback",
  scopes: ["openid"],
  algorithms: ["ES256"],
})

const base64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")

const encode = (value: Schema.Json) => base64Url(new TextEncoder().encode(JSON.stringify(value)))

/** Makes one issuer answer with its key, and every other address answer that it is down. */
export const publishIssuer = Effect.fnUntraced(function* (issuer: OidcIssuerConfiguration) {
  const keys = yield* Effect.promise(() =>
    crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]),
  )

  const jwk = yield* Effect.promise(() => crypto.subtle.exportKey("jwk", keys.publicKey))

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const originalFetch = globalThis.fetch
      // SAFETY: the fake answers like fetch for the key addresses, the only ones the API reads.
      globalThis.fetch = ((address: string) =>
        Promise.resolve(
          address === issuer.jwksUri
            ? new Response(JSON.stringify({ keys: [{ ...jwk, kid: "key" }] }))
            : new Response("", { status: 503 }),
        )) as typeof fetch

      return originalFetch
    }),
    (originalFetch) => Effect.sync(() => (globalThis.fetch = originalFetch)),
  )

  /** Signs a token that is valid for five minutes, with these claims besides. */
  return (claims: Readonly<Record<string, Schema.Json>>) =>
    Effect.promise(async () => {
      const iat = Math.floor(Date.now() / 1_000)

      const signed = `${encode({ alg: "ES256", kid: "key" })}.${encode({
        iss: issuer.issuerUrl,
        aud: issuer.audience,
        iat,
        exp: iat + 300,
        ...claims,
      })}`

      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        keys.privateKey,
        new TextEncoder().encode(signed),
      )

      return `${signed}.${base64Url(new Uint8Array(signature))}`
    })
})
