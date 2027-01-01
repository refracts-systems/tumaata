import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"

const secretPrefix = "whsk_"
const publicPrefix = "whpk_"

// What PKCS #8 puts before the 32 bytes of an Ed25519 key (RFC 8410, section 7).
const pkcs8Start = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
])

/** A public key as applications get it. */
export const WebhookPublicKey = Schema.String.check(Schema.isPattern(/^whpk_[A-Za-z0-9+/]{43}=$/))

const isSecretKey = (text: string) => /^whsk_[A-Za-z0-9+/]{43}=$/.test(text)

/** It says no more, so that a wrong setting never shows up in a log. */
export class WebhookKeyInvalid extends Schema.TaggedError<WebhookKeyInvalid>()(
  "WebhookKeyInvalid",
  {},
) {}

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (one) => one.charCodeAt(0))

const toBase64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)))

const importSecret = async (secret: string) => {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from([...pkcs8Start, ...fromBase64(secret.slice(secretPrefix.length))]),
    { name: "Ed25519" },
    true,
    ["sign"],
  )

  const { x = "" } = await crypto.subtle.exportKey("jwk", key)

  return { key, publicKey: `${publicPrefix}${x.replaceAll("-", "+").replaceAll("_", "/")}=` }
}

type Message = {
  /** The id of the installation. It makes a message for one application worthless for another. */
  readonly endpointId: string
  readonly messageId: string
  /** Seconds since 1970. */
  readonly timestamp: number
  readonly body: string
}

/**
 * Signs messages as Standard Webhooks `v2a` says: Ed25519 over the SHA-256 of what is sent. Every key signs,
 * so that a new one can take over while applications still know only the old one.
 */
export const webhookSignerOf = Effect.fn("WebhookSigner.make")(function* (
  secrets: ReadonlyArray<Redacted.Redacted<string>>,
) {
  const texts = secrets.map((secret) => Redacted.value(secret))

  if (texts.length === 0 || !texts.every(isSecretKey)) {
    return yield* Effect.fail(new WebhookKeyInvalid())
  }

  const keys = yield* Effect.tryPromise({
    try: () => Promise.all(texts.map(importSecret)),
    catch: () => new WebhookKeyInvalid(),
  })

  const sign = ({ endpointId, messageId, timestamp, body }: Message) =>
    Effect.promise(async () => {
      const content = new TextEncoder().encode(`${endpointId}.${messageId}.${timestamp}.${body}`)
      const hash = await crypto.subtle.digest("SHA-256", content)

      const signatures = await Promise.all(
        keys.map(
          async ({ key }) => `v2a,${toBase64(await crypto.subtle.sign("Ed25519", key, hash))}`,
        ),
      )

      return {
        "webhook-id": messageId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signatures.join(" "),
      }
    })

  return { publicKeys: keys.map(({ publicKey }) => publicKey), sign }
})

export type WebhookSigner = Effect.Success<ReturnType<typeof webhookSignerOf>>

/** A new pair: the secret half for the worker, and the public half for everybody. */
export const makeWebhookKey = Effect.gen(function* () {
  const secret = `${secretPrefix}${toBase64(crypto.getRandomValues(new Uint8Array(32)).buffer)}`
  const { publicKeys } = yield* webhookSignerOf([Redacted.make(secret)])

  return { secret: Redacted.make(secret), publicKey: publicKeys[0]! }
})
