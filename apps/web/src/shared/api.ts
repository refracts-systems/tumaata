import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { ApiError } from "./contracts/generated/identity.ts"
import type { Session } from "./session.ts"

export class BrowserConnection extends Context.Service<BrowserConnection, Session>()(
  "tumaata/BrowserConnection",
) {}

export class RequestFailure extends Schema.TaggedError<RequestFailure>()("FrontendRequestFailure", {
  kind: Schema.Literals([
    "validation",
    "unauthorized",
    "forbidden",
    "not-found",
    "conflict",
    "unavailable",
    "network",
    "invalid-response",
    "unknown-outcome",
  ]),
  /** The stable business code of a conflict or missing record, so a feature can say what happened. */
  code: Schema.optionalKey(Schema.String),
}) {}

export const connectionTenant = Effect.gen(function* () {
  return yield* BrowserConnection
})

const failureMessages = {
  validation: "Review the required fields before saving.",
  unauthorized: "Your session is no longer valid. Disconnect and connect a valid session.",
  forbidden: "You do not have permission to perform this action.",
  "not-found": "This record is not available in the selected tenant. Reload the workspace.",
  conflict:
    "The change conflicts with existing data or invalid input. Review the fields and try again.",
  unavailable: "The service is unavailable. Reload the workspace before trying again.",
  network: "The service could not be reached. Check your connection and reload the workspace.",
  "invalid-response":
    "The server returned an invalid or oversized response. No server data was accepted.",
  "unknown-outcome":
    "The server may have saved this change. Reload the workspace before trying again.",
} as const

/** Feature wording for business codes, keyed by the code the API returns (a tagged error name). */
export type FailureMessages = Readonly<Record<string, string>>

export const failureMessage = <Failure>(error: Failure, messages: FailureMessages = {}): string =>
  error instanceof RequestFailure
    ? ((error.code === undefined ? undefined : messages[error.code]) ?? failureMessages[error.kind])
    : "The request could not be completed. Reload the page to try again."

// The existing list endpoint has no pagination. Refuse oversized payloads instead of silently
// truncating or pretending a client-side rendering window bounds the backend query.
const maxResponseBytes = 131_072

const readBounded = async (response: Response, maxBytes: number): Promise<string> => {
  const reader = response.body?.getReader()

  if (!reader) return ""
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ""

  try {
    for (;;) {
      const next = await reader.read()

      if (next.done) return text + decoder.decode()
      bytes += next.value.byteLength

      if (bytes > maxBytes) {
        throw new RequestFailure({ kind: "invalid-response" })
      }

      text += decoder.decode(next.value, { stream: true })
    }
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
}

export type ResponseFailureKind = "invalid-response" | "unknown-outcome"

export const decodeInput = <S extends Schema.Constraint>(
  schema: S,
  input: Schema.Codec.Encoded<S>,
) =>
  Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError(() => new RequestFailure({ kind: "validation" })),
  )

export const decodeResponse = <S extends Schema.Constraint>(
  schema: S,
  body: string,
  kind: ResponseFailureKind = "invalid-response",
) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body).pipe(
    Effect.mapError(() => new RequestFailure({ kind })),
  )

type MutationMethod = "POST" | "PUT" | "PATCH" | "DELETE"

const isMutationMethod = <Value>(value: Value | MutationMethod): value is MutationMethod =>
  value === "POST" || value === "PUT" || value === "PATCH" || value === "DELETE"

/** A change without a readable answer may have been saved. */
export const unknownOutcome = (error: RequestFailure) =>
  error.kind === "invalid-response" || error.kind === "network"
    ? new RequestFailure({ kind: "unknown-outcome" })
    : error

export function mutationRequest<Payload>(
  path: string,
  payload?: Payload,
): ReturnType<typeof requestJson>
export function mutationRequest<Payload>(
  path: string,
  method: MutationMethod,
  payload?: Payload,
): ReturnType<typeof requestJson>
export function mutationRequest<Payload>(
  path: string,
  methodOrPayload: MutationMethod | Payload = "POST",
  payload?: Payload,
) {
  const method = isMutationMethod(methodOrPayload) ? methodOrPayload : "POST"
  const requestPayload = isMutationMethod(methodOrPayload) ? payload : methodOrPayload

  return requestJson(path, method, requestPayload).pipe(Effect.mapError(unknownOutcome))
}

export const querySuffix = (values: Readonly<Record<string, string | number | undefined>>) => {
  const query = new URLSearchParams()

  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) query.set(key, String(value))
  }

  return query.size === 0 ? "" : `?${query}`
}

export const routeWithId = (route: string, id: string) =>
  route.replace(":id", encodeURIComponent(id))

export const definedFields = <Fields extends { readonly [Key in keyof Fields]: unknown }>(
  fields: Fields,
) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))

export const presentFields = <Fields extends { readonly [Key in keyof Fields]: unknown }>(
  fields: Fields,
) =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined && value !== null),
  )

export const responseMatches = <Owner>(value: Owner, expected: Readonly<Partial<Owner>>) =>
  Object.entries(expected).every(
    // SAFETY: Object.entries(expected) yields keys of Partial<Owner>.
    ([key, expectedValue]) => value[key as keyof Owner] === expectedValue,
  )

export const responseListMatches = <A>(values: readonly A[], expected: Readonly<Partial<A>>) =>
  values.every((value) => responseMatches(value, expected))

export const requestJson = Effect.fn("Frontend.requestJson")(function* <Payload>(
  path: string,
  method: "GET" | MutationMethod = "GET",
  payload?: Payload,
  /** Only for a feature whose documents are known to be larger. */
  maxBytes = maxResponseBytes,
) {
  const connection = yield* BrowserConnection
  const mutatesState = method !== "GET"

  const response = yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(`/api${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${connection.token}`,
          "x-tenant-id": connection.tenantId,
          "Content-Type": "application/json",
        },
        ...definedFields({ body: payload === undefined ? undefined : JSON.stringify(payload) }),
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      })

      return { status: response.status, body: await readBounded(response, maxBytes) }
    },
    catch: (cause) =>
      cause instanceof RequestFailure
        ? cause
        : new RequestFailure({
            kind: mutatesState ? "unknown-outcome" : "network",
          }),
  })

  if (response.status >= 200 && response.status < 300) return response.body

  if (response.status === 401) globalThis.dispatchEvent(new Event("tumaata:unauthorized"))

  const error = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ApiError))(
    response.body,
  ).pipe(
    Effect.mapError(
      () =>
        new RequestFailure({
          kind: mutatesState ? "unknown-outcome" : "invalid-response",
        }),
    ),
  )

  const kinds = {
    ApiInvalidRequest: [400, "validation"],
    ApiUnauthorized: [401, "unauthorized"],
    ApiForbidden: [403, "forbidden"],
    ApiNotFound: [404, "not-found"],
    ApiConflict: [409, "conflict"],
    ApiServiceUnavailable: [503, "unavailable"],
  } as const

  const [status, kind] = kinds[error._tag]

  return yield* Effect.fail(
    new RequestFailure({
      kind: status === response.status ? kind : "invalid-response",
      code: error.code,
    }),
  )
})
