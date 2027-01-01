import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as HttpApiError from "effect/http-api/HttpApiError"
import * as Schema from "effect/Schema"
import type * as Types from "effect/Types"

import { ApiInvalidRequest, invalidRequest } from "../../../framework/modules/http/mod.ts"

const encode = Schema.encodeEffect(ApiInvalidRequest)

const responseParts: ReadonlySet<HttpApiError.HttpApiSchemaError["kind"]> = new Set([
  "Body",
  "ResponseHeaders",
])

/**
 * HttpApi answers a request that it cannot decode with an empty 400. This names the refused parts, in the
 * shape a business command uses (ADR-0292). Authentication runs first, so only a signed-in caller reads it.
 * A response that cannot be encoded stays a defect.
 */
const nameUnreadableParts = (
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, Types.unhandled>,
) =>
  effect.pipe(
    Effect.catchDefect((defect) =>
      HttpApiError.HttpApiSchemaError.is(defect) && !responseParts.has(defect.kind)
        ? encode(invalidRequest(defect.cause)).pipe(
            Effect.map((body) => HttpServerResponse.jsonUnsafe(body, { status: 400 })),
            Effect.orDie,
          )
        : Effect.die(defect),
    ),
  )

export const unreadableRequestLayer = HttpRouter.middleware(nameUnreadableParts, { global: true })
