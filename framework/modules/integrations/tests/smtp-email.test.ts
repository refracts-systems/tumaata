import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Redacted from "effect/Redacted"

import { type EmailTransport, uuidv7 } from "../../../foundation/mod.ts"
import { makeSmtpTestServer } from "../../../../tests/support/smtp-test-server.ts"
import { classifySmtpError, makeSmtpEmailTransport } from "../mod.ts"

const submissionTo = (address: string) => {
  const communicationId = uuidv7()

  return {
    attemptId: uuidv7(),
    message: {
      artifactId: uuidv7(),
      communicationId,
      sender: { senderId: "tumaata", address: "erp@example.test", displayName: "Tumaata" },
      to: [{ address }],
      cc: [],
      bcc: [],
      subject: "Pesanan PO-1",
      html: "<p>Pesanan</p>",
      text: ".Pesanan",
      attachments: [],
      headers: [{ name: "X-Tumaata-Communication-ID", value: communicationId }],
    },
    attachments: [],
  }
}

const relayTo = (server: { readonly port: number; readonly certificate: string }) => ({
  host: "127.0.0.1",
  port: server.port,
  security: "tls" as const,
  user: "test",
  password: Redacted.make("test-only"),
  timeoutMs: 1000,
  ca: server.certificate,
})

const refusal = (attempt: ReturnType<EmailTransport["send"]>) =>
  attempt.pipe(
    Effect.catchTag("SchemaError", Effect.die),
    Effect.flip,
    Effect.map(({ kind, reason, cause }) => {
      assert.isNull(cause)

      return { kind, reason }
    }),
  )

it.live("submits one message over TLS and reports only what the relay confirmed", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* makeSmtpTestServer
      const transport = yield* makeSmtpEmailTransport(relayTo(server))
      const submission = submissionTo("buyer@example.test")

      yield* transport.verify
      assert.notInclude(server.commands, "MAIL FROM:<erp@example.test>")

      const receipt = yield* transport.send(submission)

      assert.strictEqual(receipt.status, "accepted")
      assert.strictEqual(receipt.attemptId, submission.attemptId)
      assert.include(server.commands, "MAIL FROM:<erp@example.test>")
      assert.include(server.commands, "RCPT TO:<buyer@example.test>")
      assert.include(server.getBody(), `Message-ID: <${submission.attemptId}@example.test>`)
      assert.include(server.getBody(), submission.message.communicationId)
      // A line that starts with a dot arrives whole.
      assert.include(server.getBody(), "\n..Pesanan\n")

      const count = server.commands.length

      for (const message of [
        {
          ...submission.message,
          to: [{ address: "a@example.test" }, { address: "b@example.test" }],
        },
        { ...submission.message, to: [{ address: "name<buyer@example.test>" }] },
        { ...submission.message, headers: [] },
      ])
        assert.deepInclude(yield* refusal(transport.send({ ...submission, message })), {
          kind: "permanent",
        })

      assert.strictEqual(server.commands.length, count)
    }),
  ),
)

it.live("tells a refusal from a message that may have arrived", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* makeSmtpTestServer
      const transport = yield* makeSmtpEmailTransport(relayTo(server))

      const told = (command: string, reply: string | null) =>
        Effect.gen(function* () {
          server.replies.clear()
          server.replies.set(command, reply)

          return yield* refusal(transport.send(submissionTo("buyer@example.test")))
        })

      const cases = [
        ["AUTH PLAIN", "535 bad password", "temporary"],
        ["MAIL FROM", "550 sender not allowed", "temporary"],
        ["RCPT TO", "451 try later", "temporary"],
        ["RCPT TO", "550 buyer@example.test unknown", "permanent"],
        ["RCPT TO", null, "temporary"],
        ["DATA", null, "temporary"],
        [".", "451 try later", "temporary"],
        [".", "554 looks like spam", "permanent"],
        [".", "421 closing", "temporary"],
        [".", null, "unknown"],
      ] as const

      for (const [command, reply, kind] of cases) {
        const { kind: actual, reason } = yield* told(command, reply)

        assert.strictEqual(actual, kind, `${command} ${reply}`)
        assert.notInclude(reason, "buyer@example.test")
      }

      // A relay that takes the message and says nothing: the deadline ends the wait, unknown.
      server.replies.clear()
      server.setMode("stall")
      assert.deepInclude(yield* refusal(transport.send(submissionTo("buyer@example.test"))), {
        kind: "unknown",
      })
    }),
  ),
)

it.live("sends nothing to a relay it cannot reach or trust, and hangs up when interrupted", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* makeSmtpTestServer
      const relay = relayTo(server)

      for (const wrong of [
        { ...relay, port: 1 },
        { ...relay, ca: undefined },
        { ...relay, security: "starttls" as const },
      ]) {
        const { ca, ...settings } = wrong

        const transport = yield* makeSmtpEmailTransport(
          ca === undefined ? settings : { ...settings, ca },
        )

        assert.deepInclude(yield* refusal(transport.send(submissionTo("buyer@example.test"))), {
          kind: "temporary",
        })
        yield* Effect.flip(transport.verify)
      }

      assert.deepStrictEqual(server.commands, [])

      server.setMode("stall")
      const transport = yield* makeSmtpEmailTransport({ ...relay, timeoutMs: 60_000 })
      const sending = yield* Effect.forkChild(transport.send(submissionTo("buyer@example.test")))
      yield* server.waitForMessage
      yield* Fiber.interrupt(sending)
      yield* server.waitForDisconnect
    }),
  ),
)

it("never calls a message refused that only lost its connection", () => {
  const lost = Object.assign(new Error("closed"), { code: "ECONNECTION", command: "CONN" })

  assert.strictEqual(classifySmtpError(lost, true).kind, "unknown")
  assert.strictEqual(classifySmtpError(lost, false).kind, "temporary")
})
