import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"

import { EmailSendingOff, readEmailWorkerSettings } from "./email-main.ts"

const complete = {
  TUMAATA_EMAIL_SENDING: "true",
  WORKER_TENANT_ID: "00000000-0000-4000-8000-000000000001",
  WORKER_ID: "email-1",
  TUMAATA_EMAIL_WORKER_USER_ID: "email-worker",
  TUMAATA_EMAIL_SENDER_ADDRESS: "erp@example.test",
  TUMAATA_EMAIL_SENDER_NAME: "",
  TUMAATA_SMTP_HOST: "relay.example.test",
  TUMAATA_SMTP_USER: "erp",
  TUMAATA_SMTP_PASSWORD: "test-only",
}

const read = (changes: Record<string, string>) => {
  const values = new Map(Object.entries({ ...complete, ...changes }))

  return readEmailWorkerSettings({ get: (name) => values.get(name) })
}

it.effect("starts only with the switch on and every setting made", () =>
  Effect.gen(function* () {
    const settings = yield* read({ TUMAATA_EMAIL_REPLY_TO: "office@example.test" })

    assert.deepStrictEqual(settings.sender, {
      senderId: "tumaata",
      address: "erp@example.test",
      replyTo: "office@example.test",
    })
    assert.strictEqual(settings.port, 465)
    assert.strictEqual(settings.security, "tls")
    assert.strictEqual(Redacted.value(settings.password), "test-only")
    assert.notInclude(String(settings.password), "test-only")

    assert.instanceOf(yield* Effect.flip(read({ TUMAATA_EMAIL_SENDING: "false" })), EmailSendingOff)

    for (const name of ["TUMAATA_SMTP_HOST", "TUMAATA_SMTP_PASSWORD", "WORKER_ID"])
      assert.strictEqual((yield* Effect.flip(read({ [name]: " " })))._tag, "SchemaError")

    // No setting sends without encryption.
    assert.strictEqual(
      (yield* Effect.flip(read({ TUMAATA_SMTP_SECURITY: "none" })))._tag,
      "SchemaError",
    )
  }),
)
