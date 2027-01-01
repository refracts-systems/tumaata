import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"

import { makeWebhookKey, webhookSignerOf } from "../mod.ts"

// The test vector of the Standard Webhooks specification for `v2a`.
const vector = {
  secret: "whsk_4uKPjji/dhB8w6GW3YYDnIMYvXcdHrvH6lidTr4Z+EY=",
  publicKey: "whpk_uWKK13PfwqyOgrqT0OrWKcS2uVD7e89+oUKnkoPjx7w=",
  signature:
    "v2a,kG9XaxZjAEpKB8KeQQb5G1Xp73YH5Rf5gxoWe7cg1kYMiyspdtZXe9w+dAwKeOurAwxfqmlOG/QR4m9s37DzAg==",
  message: {
    endpointId: "ep_2fVZdC8Kx9TR4ZoCqHWt3NnLgRb",
    messageId: "msg_2KWPBgLlAfxdpx2AI54pPJ85f4W",
    timestamp: 1674087231,
    body: '{"type":"contact.created","timestamp":"2022-11-03T20:26:10.344522Z","data":{"id":"1f81eb52-5198-4599-803e-771906343485"}}',
  },
}

it.effect("signs as the specification says, with every key", () =>
  Effect.gen(function* () {
    const next = yield* makeWebhookKey
    const signer = yield* webhookSignerOf([Redacted.make(vector.secret), next.secret])
    assert.deepStrictEqual(signer.publicKeys, [vector.publicKey, next.publicKey])

    const headers = yield* signer.sign(vector.message)
    const signatures = headers["webhook-signature"].split(" ")
    assert.strictEqual(headers["webhook-id"], vector.message.messageId)
    assert.strictEqual(headers["webhook-timestamp"], "1674087231")
    assert.strictEqual(signatures[0], vector.signature)
    assert.strictEqual(signatures.length, 2)

    const other = yield* signer.sign({ ...vector.message, endpointId: "ep_other" })
    assert.notInclude(other["webhook-signature"], vector.signature)
  }),
)

it.effect("refuses a wrong key without showing it", () =>
  Effect.gen(function* () {
    for (const secrets of [[], ["whsk_short"], [vector.publicKey]]) {
      const error = yield* Effect.flip(webhookSignerOf(secrets.map((one) => Redacted.make(one))))
      assert.strictEqual(JSON.stringify(error), '{"_tag":"WebhookKeyInvalid"}')
    }
  }),
)
