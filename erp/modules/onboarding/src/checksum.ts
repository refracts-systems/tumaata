import * as Effect from "effect/Effect"

/** The lowercase hexadecimal SHA-256 of the bytes. */
export const sha256Hex = (bytes: Uint8Array) =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))

    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  })

/** The same for the UTF-8 bytes of a text. */
export const sha256HexOfText = (text: string) => sha256Hex(new TextEncoder().encode(text))
