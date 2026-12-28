// HTTP adapter for this module (ADR-0094). Only the composition root imports this file.
import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as Schema from "effect/Schema"

import { CalendarDate } from "../../../framework/foundation/mod.ts"
import {
  ApiErrors,
  BaseApiErrorPolicy,
  BearerAuth,
  CurrentPrincipal,
  apiErrorMapping,
  moduleApi,
  ReadLimit,
  ShortString,
  TenantHeaders,
  Uuid,
} from "../../../framework/modules/http/mod.ts"
import {
  ProductTaxDefault,
  TaxCode,
  TaxCodeRate,
  TaxDirection,
  TaxRate,
  TaxService,
  UndeliveredTax,
} from "./mod.ts"

export const TaxHttpGroup = HttpApiGroup.make("Tax").add(
  HttpApiEndpoint.get("listTaxCodes", "/tax/tax-codes", {
    headers: TenantHeaders,
    query: { direction: Schema.optionalKey(TaxDirection), limit: ReadLimit },
    success: Schema.Array(TaxCode),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("createTaxCode", "/tax/tax-codes", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      code: ShortString,
      name: ShortString,
      rate: TaxRate,
      direction: TaxDirection,
      undelivered: Schema.optionalKey(UndeliveredTax),
    }),
    success: TaxCode.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setUndeliveredTax", "/tax/tax-codes/:id/undelivered", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({ undelivered: UndeliveredTax }),
    success: TaxCode,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("addTaxCodeRate", "/tax/tax-codes/:id/rates", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({ effectiveFrom: CalendarDate, rate: TaxRate }),
    success: TaxCodeRate.pipe(HttpApiSchema.status(201)),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setProductTaxDefault", "/tax/products/:id/defaults/:direction", {
    params: { id: Uuid, direction: TaxDirection },
    headers: TenantHeaders,
    payload: Schema.Struct({ taxCodeId: Uuid }),
    success: ProductTaxDefault,
    error: ApiErrors,
  }).middleware(BearerAuth),
)

const TaxHttpApi = moduleApi(TaxHttpGroup)

export const TaxHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  TaxCodeAlreadyExists: "conflict",
  TaxCodeRateAlreadyExists: "conflict",
  TaxCodeNotFound: "not_found",
  TaxProductNotFound: "not_found",
})

export const TaxHttpHandlers = HttpApiBuilder.group(TaxHttpApi, "Tax", (handlers) =>
  Effect.gen(function* () {
    const service = yield* TaxService

    return handlers
      .handle(
        "listTaxCodes",
        Effect.fn("Http.Tax.listTaxCodes")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* TaxHttpErrors.apiEffect(
            service.listTaxCodes({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "createTaxCode",
        Effect.fn("Http.Tax.createTaxCode")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* TaxHttpErrors.apiEffect(
            service.createTaxCode({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "setUndeliveredTax",
        Effect.fn("Http.Tax.setUndeliveredTax")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* TaxHttpErrors.apiEffect(
            service.setUndeliveredTax({
              principal,
              tenantId: headers["x-tenant-id"],
              taxCodeId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "addTaxCodeRate",
        Effect.fn("Http.Tax.addTaxCodeRate")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* TaxHttpErrors.apiEffect(
            service.addTaxCodeRate({
              principal,
              tenantId: headers["x-tenant-id"],
              taxCodeId: params.id,
              ...payload,
            }),
          )
        }),
      )
      .handle(
        "setProductTaxDefault",
        Effect.fn("Http.Tax.setProductTaxDefault")(function* ({ headers, params, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* TaxHttpErrors.apiEffect(
            service.setProductTaxDefault({
              principal,
              tenantId: headers["x-tenant-id"],
              productId: params.id,
              direction: params.direction,
              taxCodeId: payload.taxCodeId,
            }),
          )
        }),
      )
  }),
)
