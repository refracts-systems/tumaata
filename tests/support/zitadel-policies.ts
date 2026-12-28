import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

type Policy = Record<string, Schema.Json>

const decodePolicy = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

/** ZITADEL leaves a member out of its answer when it is false. */
const withoutFalse = (policy: Policy) =>
  Object.fromEntries(Object.entries(policy).filter(([, value]) => value !== false))

/**
 * Makes an issuer answer for its sign-in policies too, as ZITADEL 4.23.2 does: it takes only a token
 * signed with the returned key, replaces a whole policy, and refuses an update that changes nothing.
 * Every other address goes on to the fetch that was there.
 */
export const publishZitadelPolicies = Effect.fnUntraced(function* (issuerUrl: string) {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }

  const keys = yield* Effect.promise(() =>
    crypto.subtle.generateKey(
      { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["sign", "verify"],
    ),
  )

  const exported = yield* Effect.promise(() => crypto.subtle.exportKey("pkcs8", keys.privateKey))

  const policies: Record<"login" | "lockout", Policy> = {
    login: { allowUsernamePassword: true, passwordCheckLifetime: "28800s" },
    lockout: { maxPasswordAttempts: "10", maxOtpAttempts: "10" },
  }

  let down = false

  const isSigned = async (authorization: string | null) => {
    const [header, payload, signature] = (authorization ?? "").replace("Bearer ", "").split(".")

    return crypto.subtle.verify(
      algorithm.name,
      keys.publicKey,
      Buffer.from(signature ?? "", "base64url"),
      new TextEncoder().encode(`${header}.${payload}`),
    )
  }

  const answer = async (request: Request) => {
    if (down || !(await isSigned(request.headers.get("authorization")))) {
      return new Response("", { status: down ? 503 : 401 })
    }

    const name = request.url.endsWith("/lockout") ? "lockout" : "login"

    if (request.method === "GET") {
      return Response.json({
        policy: { ...policies[name], details: { sequence: "1" }, isDefault: true },
      })
    }

    const next = withoutFalse(decodePolicy(await request.text()))

    if (JSON.stringify(next) === JSON.stringify(policies[name])) {
      return new Response("", { status: 400 })
    }

    policies[name] = next

    return Response.json({})
  }

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const originalFetch = globalThis.fetch
      // SAFETY: the fake takes an address and options, the only way the API calls fetch.
      globalThis.fetch = ((address: string, options?: RequestInit) =>
        address.startsWith(`${issuerUrl}/admin/v1/policies/`)
          ? answer(new Request(address, options))
          : originalFetch(address, options)) as typeof fetch

      return originalFetch
    }),
    (originalFetch) => Effect.sync(() => (globalThis.fetch = originalFetch)),
  )

  return {
    key: Buffer.from(exported).toString("base64"),
    policies,
    setDown: (value: boolean) => (down = value),
  }
})
