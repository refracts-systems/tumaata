import * as Effect from "effect/Effect"
import * as Base64Url from "effect/encoding/Base64Url"
import * as Schema from "effect/Schema"

import {
  ExternalProviderUnavailable,
  type SignInRulesChange,
  type SignInRulesProviderContract,
} from "../../../framework/modules/auth/mod.ts"
import type { SignInEventKind } from "../../../framework/modules/authorization/mod.ts"

/** The name ZITADEL's configuration gives the holder of the key; it may read and change policies only. */
const rulesUser = "tumaata-sign-in-rules"

/** The same for the key that reads events only (ADR-0242). */
const historyUser = "tumaata-sign-in-history"

/** ZITADEL refuses a token that is older than an hour; a minute is enough for one request. */
const tokenSeconds = 60

const base64UrlJson = (value: Schema.Json) => Base64Url.encode(JSON.stringify(value))

const importKey = (key: string) =>
  crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(key), (character) => character.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  )

/** ZITADEL knows this user by its public key and gives it no token, so it signs its own (RFC 7523). */
const signToken = async (issuerUrl: string, user: string, key: string) => {
  const issuedAt = Math.floor(Date.now() / 1_000)

  const claims = {
    iss: user,
    sub: user,
    aud: issuerUrl,
    iat: issuedAt,
    exp: issuedAt + tokenSeconds,
  }

  const signed = `${base64UrlJson({ alg: "RS256", typ: "JWT" })}.${base64UrlJson(claims)}`

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    await importKey(key),
    new TextEncoder().encode(signed),
  )

  return `${signed}.${Base64Url.encode(new Uint8Array(signature))}`
}

/** One request to ZITADEL as a user that its configuration names; any failure is an outage. */
const zitadelRequest = <S extends Schema.ConstraintDecoder<unknown, never>>(
  { issuerUrl, user, key }: { readonly issuerUrl: string; user: string; readonly key: string },
  schema: S,
  path: string,
  body?: { readonly method: "POST" | "PUT"; readonly json: Schema.Json },
): Effect.Effect<S["Type"], ExternalProviderUnavailable> =>
  Effect.tryPromise(async () => {
    const response = await fetch(`${issuerUrl.replace(/\/$/, "")}${path}`, {
      method: body?.method ?? "GET",
      headers: {
        Authorization: `Bearer ${await signToken(issuerUrl, user, key)}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? null : JSON.stringify(body.json),
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    })

    if (!response.ok) throw new Error(`ZITADEL answered ${response.status} to ${path}`)

    return Schema.decodeUnknownSync(schema)(await response.json())
  }).pipe(
    Effect.tapError(({ cause }) => Effect.logError("a request to ZITADEL failed", cause)),
    Effect.mapError(() => new ExternalProviderUnavailable({})),
  )

const Policy = Schema.Struct({ policy: Schema.Record(Schema.String, Schema.Json) })

/** ZITADEL leaves out a member that is false or zero, and writes a duration as seconds. */
const LoginPolicy = Schema.Struct({
  forceMfa: Schema.optionalKey(Schema.Boolean),
  passwordCheckLifetime: Schema.String.check(Schema.isPattern(/^\d+(\.\d+)?s$/)),
})

const LockoutPolicy = Schema.Struct({ maxPasswordAttempts: Schema.optionalKey(Schema.String) })

const loginPath = "/admin/v1/policies/login"
const lockoutPath = "/admin/v1/policies/lockout"
const lockoutChangePath = "/admin/v1/policies/password/lockout"

/** What a policy says about itself; an update refuses or ignores these. */
const described = new Set(["details", "isDefault", "secondFactors", "multiFactors"])

/** Reads and changes the sign-in rules of a ZITADEL that belongs to this deployment (ADR-0241). */
export const makeZitadelSignInRules = (
  issuerUrl: string,
  key: string,
): SignInRulesProviderContract => {
  const as = { issuerUrl, user: rulesUser, key }

  const readPolicy = (path: string) =>
    Effect.map(zitadelRequest(as, Policy, path), ({ policy }) => policy)

  const decode = <S extends Schema.ConstraintDecoder<unknown, never>>(
    schema: S,
    policy: Schema.Json,
  ) =>
    Schema.decodeUnknownEffect(schema)(policy).pipe(
      Effect.mapError(() => new ExternalProviderUnavailable({})),
    )

  /** An update replaces the whole policy, so what is not changed here is sent back as it was. */
  const update = Effect.fnUntraced(function* (
    readPath: string,
    writePath: string,
    changes: Readonly<Record<string, boolean | string | undefined>>,
  ) {
    const policy = yield* readPolicy(readPath)

    // ZITADEL answers an update that changes nothing with an error.
    if (Object.entries(changes).every(([name, value]) => (policy[name] ?? "") === (value || ""))) {
      return
    }

    const kept = Object.entries(policy).filter(
      ([name]) => !described.has(name) && !(name in changes),
    )

    const set = Object.entries(changes).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value] as const],
    )

    yield* zitadelRequest(as, Schema.Json, writePath, {
      method: "PUT",
      json: Object.fromEntries([...kept, ...set]),
    })
  })

  return {
    read: Effect.gen(function* () {
      const [login, lockout] = yield* Effect.all(
        [
          Effect.flatMap(readPolicy(loginPath), (policy) => decode(LoginPolicy, policy)),
          Effect.flatMap(readPolicy(lockoutPath), (policy) => decode(LockoutPolicy, policy)),
        ],
        { concurrency: 2 },
      )

      const attempts = Number(lockout.maxPasswordAttempts ?? 0)

      return {
        secondFactorRequired: login.forceMfa ?? false,
        maxFailedAttempts: attempts === 0 ? null : attempts,
        sessionHours: Number.parseFloat(login.passwordCheckLifetime) / 3_600,
      }
    }),
    change: Effect.fnUntraced(function* ({
      secondFactorRequired,
      maxFailedAttempts,
    }: SignInRulesChange) {
      const attempts = maxFailedAttempts === null ? undefined : String(maxFailedAttempts)

      yield* update(loginPath, loginPath, { forceMfa: secondFactorRequired })
      yield* update(lockoutPath, lockoutChangePath, {
        maxPasswordAttempts: attempts,
        maxOtpAttempts: attempts,
      })
    }),
  }
}

/** Only these are asked for: other events hold more than a history needs, such as password hashes. */
const eventKinds = new Map<string, SignInEventKind>([
  ["oidc_session.added", "signed_in"],
  ["user.human.password.check.failed", "password_failed"],
  ["user.human.mfa.otp.check.failed", "second_factor_failed"],
  ["user.human.mfa.otp.sms.check.failed", "second_factor_failed"],
  ["user.human.mfa.otp.email.check.failed", "second_factor_failed"],
  ["user.human.mfa.u2f.token.check.failed", "second_factor_failed"],
  ["user.human.mfa.recoverycode.check.failed", "second_factor_failed"],
  ["user.human.passwordless.token.check.failed", "second_factor_failed"],
  ["user.locked", "locked"],
  ["user.unlocked", "unlocked"],
])

const Events = Schema.Struct({
  events: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        aggregate: Schema.Struct({ id: Schema.String }),
        sequence: Schema.String,
        creationDate: Schema.String,
        type: Schema.Struct({ type: Schema.String }),
        payload: Schema.optionalKey(
          Schema.Struct({
            userID: Schema.optionalKey(Schema.String),
            clientID: Schema.optionalKey(Schema.String),
          }),
        ),
      }),
    ),
  ),
})

/** The most that ZITADEL gives at once. */
const eventsAtOnce = 1_000

export type ZitadelSignIn = {
  readonly eventId: string
  readonly subject: string
  readonly kind: SignInEventKind
  readonly occurredAt: Date
}

/** Reads who signed in to tumaata, or failed to sign in, after an instant; the oldest first. */
export const zitadelSignInReader =
  (issuer: { readonly issuerUrl: string; readonly clientId: string }, key: string) =>
  (after: Date) =>
    zitadelRequest(
      { issuerUrl: issuer.issuerUrl, user: historyUser, key },
      Events,
      "/admin/v1/events/_search",
      {
        method: "POST",
        json: {
          asc: true,
          limit: eventsAtOnce,
          from: after.toISOString(),
          eventTypes: [...eventKinds.keys()],
        },
      },
    ).pipe(
      Effect.map(({ events = [] }) => {
        const last = events.at(-1)

        const signIns = events.flatMap(
          ({ aggregate, sequence, creationDate, type, payload }): ReadonlyArray<ZitadelSignIn> => {
            const kind = eventKinds.get(type.type)
            const subject = kind === "signed_in" ? payload?.userID : aggregate.id

            // A sign-in to ZITADEL's own console is not one to tumaata.
            const elsewhere = kind === "signed_in" && payload?.clientID !== issuer.clientId

            return kind === undefined || subject === undefined || elsewhere
              ? []
              : [
                  {
                    eventId: `${aggregate.id}:${sequence}`,
                    subject,
                    kind,
                    occurredAt: new Date(creationDate),
                  },
                ]
          },
        )

        return {
          signIns,
          /** Where the next page starts; undefined after the last one. */
          next:
            last === undefined || events.length < eventsAtOnce
              ? undefined
              : new Date(last.creationDate),
        }
      }),
    )
