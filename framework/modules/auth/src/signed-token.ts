import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

/** The signatures that a token can have here; whoever reads one names those it takes (ADR-0169). */
export const SigningAlgorithm = Schema.Literals([
  "RS256",
  "RS384",
  "RS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
  "ML-DSA-65",
  "ML-DSA-87",
])

export type SigningAlgorithm = Schema.Schema.Type<typeof SigningAlgorithm>

type JsonObject = Schema.JsonObject

export type PublicJwk = JsonObject & {
  readonly kid?: string
  readonly kty?: string
  readonly alg?: string
  readonly use?: string
}

type SignatureScheme = {
  readonly kty: string
  readonly key: RsaHashedImportParams | EcKeyImportParams | Algorithm
  readonly verify: EcdsaParams | Algorithm
}

const rsa = (hash: string): SignatureScheme => ({
  kty: "RSA",
  key: { name: "RSASSA-PKCS1-v1_5", hash },
  verify: { name: "RSASSA-PKCS1-v1_5" },
})

const ecdsa = (namedCurve: string, hash: string): SignatureScheme => ({
  kty: "EC",
  key: { name: "ECDSA", namedCurve },
  verify: { name: "ECDSA", hash },
})

const sameName = (kty: string, name: string): SignatureScheme => ({
  kty,
  key: { name },
  verify: { name },
})

const signatureSchemes: Readonly<Record<SigningAlgorithm, SignatureScheme>> = {
  RS256: rsa("SHA-256"),
  RS384: rsa("SHA-384"),
  RS512: rsa("SHA-512"),
  ES256: ecdsa("P-256", "SHA-256"),
  ES384: ecdsa("P-384", "SHA-384"),
  ES512: ecdsa("P-521", "SHA-512"),
  EdDSA: sameName("OKP", "Ed25519"),
  "ML-DSA-65": sameName("AKP", "ML-DSA-65"),
  "ML-DSA-87": sameName("AKP", "ML-DSA-87"),
}

const MinimumRsaBits = 2_048

export class InvalidTokenFormat extends Error {}

export const isJsonObject = (value: unknown): value is JsonObject =>
  Predicate.isObjectOrArray(value) && !Array.isArray(value)

const decodeBase64Url = (value: string): Uint8Array<ArrayBuffer> => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new InvalidTokenFormat()

  const padded =
    value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (value.length % 4)) % 4)

  const decoded = atob(padded)

  return Uint8Array.from(decoded, (character) => character.charCodeAt(0))
}

const decodeJsonPart = (value: string): JsonObject => {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(decodeBase64Url(value)))

  if (!isJsonObject(parsed)) throw new InvalidTokenFormat()

  return parsed
}

/** The parts of a token in compact form. Nothing in it is verified yet; anything else throws. */
export const readUnverified = (token: string) => {
  if (token.length > 16_384) throw new InvalidTokenFormat()
  const [header, payload, signature, ...rest] = token.split(".")

  if (!header || !payload || !signature || rest.length > 0) throw new InvalidTokenFormat()

  return {
    header: decodeJsonPart(header),
    payload: decodeJsonPart(payload),
    signature: decodeBase64Url(signature),
    signed: new TextEncoder().encode(`${header}.${payload}`),
  }
}

export type UnverifiedToken = ReturnType<typeof readUnverified>

/** Whether a published key is the one a token names, and is for signing with this algorithm. */
export const isSigningKey = (key: PublicJwk, algorithm: SigningAlgorithm, kid: Schema.Json) =>
  key.kid === kid &&
  key.kty === signatureSchemes[algorithm].kty &&
  (key.use === undefined || key.use === "sig")

/** Rejects a key whose own algorithm or curve is another one. */
export const importSigningKey = (jwk: PublicJwk, algorithm: SigningAlgorithm) =>
  crypto.subtle.importKey("jwk", jwk, signatureSchemes[algorithm].key, false, ["verify"])

/** Throws for an RSA key that is too short, and says no to a signature of another key. */
export const isSignedBy = (
  { signature, signed }: UnverifiedToken,
  key: CryptoKey,
  algorithm: SigningAlgorithm,
): Promise<boolean> => {
  if (
    "modulusLength" in key.algorithm &&
    Predicate.isNumber(key.algorithm.modulusLength) &&
    key.algorithm.modulusLength < MinimumRsaBits
  ) {
    throw new InvalidTokenFormat()
  }

  return crypto.subtle
    .verify(signatureSchemes[algorithm].verify, key, signature, signed)
    .catch(() => false)
}
