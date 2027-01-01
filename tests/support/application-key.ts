import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")

export const encodeJson = (value: Schema.Json) =>
  encode(new TextEncoder().encode(JSON.stringify(value)))

/** A key as its owner makes it: the public half for the manifest, and the private one that signs. */
export const makeKey = (kid: string) =>
  Effect.promise(async () => {
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])
    const { x = "" } = await crypto.subtle.exportKey("jwk", pair.publicKey)
    const secret = await crypto.subtle.exportKey("jwk", pair.privateKey)

    return {
      published: { kid, kty: "OKP" as const, crv: "Ed25519" as const, x },
      secret: secret.d ?? "",
      sign: (issuer: string, changes: Schema.JsonObject = {}, header: Schema.JsonObject = {}) => {
        const now = Math.floor(Date.now() / 1_000)

        const head = encodeJson({
          typ: "tumaata-application+jwt",
          alg: "EdDSA",
          kid,
          ...header,
        })

        const body = encodeJson({
          iss: issuer,
          aud: "tumaata",
          iat: now,
          exp: now + 120,
          ...changes,
        })

        const signed = new TextEncoder().encode(`${head}.${body}`)

        return Effect.promise(async () =>
          [
            head,
            body,
            encode(new Uint8Array(await crypto.subtle.sign("Ed25519", pair.privateKey, signed))),
          ].join("."),
        )
      },
    }
  })

export type Key = Effect.Success<ReturnType<typeof makeKey>>
