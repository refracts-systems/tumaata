import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"

import { DottedName } from "../../../foundation/mod.ts"
import {
  ApiErrors,
  apiErrorMapping,
  BaseApiErrorPolicy,
  BearerAuth,
  CurrentPrincipal,
  moduleApi,
  TenantHeaders,
} from "../../http/mod.ts"
import { ChooseFeaturePayload, FeatureService, FeatureState } from "./contract.ts"

export const FeaturesHttpGroup = HttpApiGroup.make("Features").add(
  HttpApiEndpoint.get("listFeatures", "/features", {
    headers: TenantHeaders,
    success: Schema.Array(FeatureState),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("chooseFeature", "/features/:feature", {
    params: { feature: DottedName },
    headers: TenantHeaders,
    payload: ChooseFeaturePayload,
    success: FeatureState,
    error: ApiErrors,
  }).middleware(BearerAuth),
)

const { toApiError } = apiErrorMapping({
  ...BaseApiErrorPolicy,
  FeatureNotFound: "not_found",
  FeatureOnForAll: "conflict",
  TenantTimeZoneUnknown: "service_unavailable",
})

export const FeaturesHttpHandlers = HttpApiBuilder.group(
  moduleApi(FeaturesHttpGroup),
  "Features",
  (handlers) =>
    Effect.map(FeatureService, (features) =>
      handlers
        .handle("listFeatures", ({ headers }) =>
          Effect.gen(function* () {
            const principal = yield* CurrentPrincipal

            return yield* features.list({ principal, tenantId: headers["x-tenant-id"] })
          }).pipe(Effect.mapError(toApiError)),
        )
        .handle("chooseFeature", ({ headers, params, payload }) =>
          Effect.gen(function* () {
            const principal = yield* CurrentPrincipal

            return yield* features.choose({
              ...payload,
              principal,
              tenantId: headers["x-tenant-id"],
              feature: params.feature,
            })
          }).pipe(Effect.mapError(toApiError)),
        ),
    ),
)
