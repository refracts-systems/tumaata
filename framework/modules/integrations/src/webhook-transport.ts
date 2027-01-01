import { lookup as resolve } from "node:dns"
import { request } from "node:https"
import { BlockList, isIP, isIPv4 } from "node:net"

import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** A server gets this long to answer, from the first try to connect on. */
const answerWithinMs = 15_000

/** What came of one request. It keeps nothing that the other server wrote, as that could be anything. */
export type WebhookAnswer =
  | { readonly kind: "status"; readonly status: number; readonly retryAfterSeconds: number | null }
  | { readonly kind: "unreachable"; readonly reason: "address_not_public" | "no_answer" }

export interface WebhookTransport {
  readonly post: (message: {
    readonly url: string
    readonly headers: Readonly<Record<string, string>>
    readonly body: string
  }) => Effect.Effect<WebhookAnswer>
}

export const WebhookTransport = Context.Service<WebhookTransport>("tumaata/WebhookTransport")

const inside = new BlockList()

// IANA special-purpose registries: what is no address of a public server.
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  inside.addSubnet(net, prefix, "ipv4")
}

const publicV6 = new BlockList()

publicV6.addSubnet("2000::", 3, "ipv6")

// Inside that range: protocol assignments with Teredo, documentation, and 6to4, which can carry a private address.
for (const [net, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const) {
  inside.addSubnet(net, prefix, "ipv6")
}

/** Whether an address belongs to a server on the internet, and not to the network that tumaata runs in. */
export const isPublicAddress = (address: string) =>
  isIPv4(address)
    ? !inside.check(address, "ipv4")
    : publicV6.check(address, "ipv6") && !inside.check(address, "ipv6")

class AddressNotPublic extends Error {}

const retryAfterOf = (value: string | undefined) =>
  value !== undefined && /^\d{1,6}$/.test(value) ? Number(value) : null

/**
 * Posts to an address that an application chose. The address is checked where the connection is made, so a name
 * that first leads outside and then inside gets nowhere. It follows no redirect and reads no answer.
 */
export const makeNodeWebhookTransport = (
  options: {
    readonly mayReach?: (address: string) => boolean
    /** A private certificate authority; omitted, the public ones are trusted. */
    readonly ca?: string
  } = {},
): WebhookTransport => {
  const { mayReach = isPublicAddress, ca } = options

  const notPublic = { kind: "unreachable", reason: "address_not_public" } as const

  const send = ({ url, headers, body }: Parameters<WebhookTransport["post"]>[0]) =>
    Effect.callback<WebhookAnswer>((resume) => {
      const finish = (answer: WebhookAnswer) => {
        clearTimeout(deadline)
        resume(Effect.succeed(answer))
      }

      const sent = request(url, {
        method: "POST",
        headers: { ...headers, "content-length": Buffer.byteLength(body) },
        agent: false,
        ...(ca === undefined ? undefined : { ca }),
        lookup: (hostname, { all, ...asked }, done) =>
          resolve(hostname, { ...asked, all: true }, (error, addresses) => {
            if (error !== null) return done(error, [])

            if (addresses.length === 0 || !addresses.every((one) => mayReach(one.address))) {
              return done(new AddressNotPublic(), [])
            }

            return all === true
              ? done(null, addresses)
              : done(null, addresses[0]!.address, addresses[0]!.family)
          }),
      })

      const deadline = setTimeout(() => sent.destroy(new Error("no answer")), answerWithinMs)

      sent.on("response", (answer) => {
        finish({
          kind: "status",
          status: answer.statusCode ?? 0,
          retryAfterSeconds: retryAfterOf(answer.headers["retry-after"]),
        })
        answer.destroy()
      })

      sent.on("error", (error) =>
        finish(
          error instanceof AddressNotPublic
            ? notPublic
            : { kind: "unreachable", reason: "no_answer" },
        ),
      )

      sent.end(body)

      return Effect.sync(() => {
        clearTimeout(deadline)
        sent.destroy()
      })
    })

  return {
    post: (message) => {
      const host = new URL(message.url).hostname.replace(/^\[|\]$/g, "")

      // A literal address never asks `lookup`, so it is checked here.
      return isIP(host) !== 0 && !mayReach(host) ? Effect.succeed(notPublic) : send(message)
    },
  }
}

export const WebhookTransportLive = Layer.succeed(WebhookTransport, makeNodeWebhookTransport())
