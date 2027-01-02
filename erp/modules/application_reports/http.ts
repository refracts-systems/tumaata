// HTTP adapter for this module (ADR-0094). Only the composition root imports this file.
import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"

import {
  ApiConflict,
  ApiErrors,
  BaseApiErrorPolicy,
  BearerAuth,
  CurrentPrincipal,
  TenantHeaders,
  apiErrorMapping,
  moduleApi,
} from "../../../framework/modules/http/mod.ts"
import {
  ApplicationReportService,
  RecordReportPayload,
  Report,
  ReportRefused,
  WithdrawReportPayload,
} from "./mod.ts"

export const ApplicationReportsHttpGroup = HttpApiGroup.make("ApplicationReports")
  .add(
    // The application's own number is in the body: it may hold a slash.
    HttpApiEndpoint.put("recordApplicationReport", "/application-reports", {
      headers: TenantHeaders,
      payload: RecordReportPayload,
      success: Report,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("withdrawApplicationReport", "/application-reports/withdrawal", {
      headers: TenantHeaders,
      payload: WithdrawReportPayload,
      success: Report,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )

const ApplicationReportsHttpApi = moduleApi(ApplicationReportsHttpGroup)

const mapping = apiErrorMapping({
  ...BaseApiErrorPolicy,
  ReportAboutNotFound: "not_found",
  ReportNotFound: "not_found",
  ReportRefused: "conflict",
})

export const ApplicationReportsHttpHandlers = HttpApiBuilder.group(
  ApplicationReportsHttpApi,
  "ApplicationReports",
  (handlers) =>
    Effect.gen(function* () {
      const reports = yield* ApplicationReportService

      const answer = <A, E extends Parameters<typeof mapping.toApiError>[0], R>(
        effect: Effect.Effect<A, E, R>,
      ) =>
        effect.pipe(
          Effect.mapError((error) =>
            error instanceof ReportRefused
              ? // Whoever builds the application has to know what to change.
                new ApiConflict({ code: error.reason })
              : mapping.toApiError(error),
          ),
        )

      return handlers
        .handle(
          "recordApplicationReport",
          Effect.fn("Http.ApplicationReports.record")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* answer(
              reports.record({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
        .handle(
          "withdrawApplicationReport",
          Effect.fn("Http.ApplicationReports.withdraw")(function* ({ headers, payload }) {
            const principal = yield* CurrentPrincipal

            return yield* answer(
              reports.withdraw({ principal, tenantId: headers["x-tenant-id"], ...payload }),
            )
          }),
        )
    }),
)
