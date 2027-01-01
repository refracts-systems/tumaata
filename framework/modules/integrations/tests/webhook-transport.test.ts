import { readFileSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { createServer } from "node:https"
import type { AddressInfo } from "node:net"

import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { isPublicAddress, makeNodeWebhookTransport } from "../mod.ts"

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/smtp-test-${name}.pem`, import.meta.url), "utf8")

const certificate = fixture("cert")

/** A server on this computer, which the transport may reach only because the test says so. */
const serve = (answer: (request: IncomingMessage, response: ServerResponse) => void) =>
  Effect.acquireRelease(
    Effect.callback<{ url: string; close: () => void }>((resume) => {
      const server = createServer({ cert: certificate, key: fixture("key") }, answer)

      server.listen(0, "127.0.0.1", () => {
        // SAFETY: a server that listens on a port has an address with one.
        const { port } = server.address() as AddressInfo
        resume(
          Effect.succeed({
            url: `https://localhost:${port}/events`,
            close: () => {
              server.closeAllConnections()
              server.close()
            },
          }),
        )
      })
    }),
    ({ close }) => Effect.sync(close),
  )

const message = { headers: { "webhook-id": "one" }, body: '{"a":"é"}' }
const anywhere = makeNodeWebhookTransport({ mayReach: () => true, ca: certificate })

it.live("posts the body, follows no redirect, and reads when to come back", () =>
  Effect.gen(function* () {
    const received: Array<string> = []

    const { url } = yield* serve((request, response) => {
      request.setEncoding("utf8")
      request.on("data", (part: string) =>
        received.push(`${request.headers["webhook-id"]} ${part}`),
      )
      request.on("end", () =>
        response.writeHead(302, { location: "/elsewhere", "retry-after": "90" }).end("anything"),
      )
    })

    assert.deepStrictEqual(yield* anywhere.post({ url, ...message }), {
      kind: "status",
      status: 302,
      retryAfterSeconds: 90,
    })
    assert.deepStrictEqual(received, ['one {"a":"é"}'])
  }).pipe(Effect.scoped),
)

it.live("does not reach the network that tumaata runs in", () =>
  Effect.gen(function* () {
    let asked = 0

    const { url } = yield* serve((_, response) => {
      asked += 1
      response.end()
    })

    const refused = { kind: "unreachable", reason: "address_not_public" } as const
    const transport = makeNodeWebhookTransport({ ca: certificate })

    for (const address of [
      url,
      "https://127.0.0.1/",
      "https://[::1]/",
      "https://169.254.169.254/",
    ]) {
      assert.deepStrictEqual(yield* transport.post({ url: address, ...message }), refused)
    }

    assert.strictEqual(asked, 0)
    // A certificate that nobody vouches for is no answer.
    assert.deepStrictEqual(
      yield* makeNodeWebhookTransport({ mayReach: () => true }).post({ url, ...message }),
      { kind: "unreachable", reason: "no_answer" },
    )
  }).pipe(Effect.scoped),
)

it("knows which addresses are public", () => {
  for (const address of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) {
    assert.isTrue(isPublicAddress(address), address)
  }

  for (const address of [
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "172.16.0.1",
    "192.168.1.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::ffff:127.0.0.1",
    "::ffff:8.8.8.8",
    "64:ff9b::7f00:1",
    "fc00::1",
    "fe80::1",
    "ff02::1",
    "2001::1",
    "2001:db8::1",
    "2002:7f00:1::",
  ]) {
    assert.isFalse(isPublicAddress(address), address)
  }
})
