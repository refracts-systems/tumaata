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
  TenantHeaders,
  Uuid,
  apiErrorMapping,
  moduleApi,
} from "../../../framework/modules/http/mod.ts"
import {
  GroupKpis,
  GroupStatements,
  InsightsService,
  KpiDetail,
  KpiName,
  KpiTarget,
  Kpis,
  Period,
  SetKpiTargetInput,
} from "./mod.ts"

const KpiScope = Schema.Struct({
  legalEntityId: Schema.optionalKey(Uuid),
  unitId: Schema.optionalKey(Uuid),
  period: Period,
}).check(
  Schema.makeFilter(
    (query) => (query.legalEntityId === undefined) !== (query.unitId === undefined),
    { expected: "exactly one of legalEntityId and unitId" },
  ),
)

const { principal: _principal, tenantId: _tenantId, ...TargetFields } = SetKpiTargetInput.fields

export const InsightsHttpGroup = HttpApiGroup.make("Insights")
  .add(
    HttpApiEndpoint.get("insightsKpis", "/insights/kpis", {
      headers: TenantHeaders,
      // Exactly one of legalEntityId and unitId (ADR-0130 decision 6).
      query: {
        legalEntityId: Schema.optionalKey(Uuid),
        unitId: Schema.optionalKey(Uuid),
        period: Period,
      },
      success: Schema.Union([GroupKpis, Kpis]),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("insightsKpiDetail", "/insights/kpis/:kpi", {
      headers: TenantHeaders,
      params: { kpi: KpiName },
      query: { legalEntityId: Uuid, period: Period },
      success: KpiDetail,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("listKpiTargets", "/insights/kpi-targets", {
      headers: TenantHeaders,
      // Exactly one of legalEntityId and unitId.
      query: { legalEntityId: Schema.optionalKey(Uuid), unitId: Schema.optionalKey(Uuid) },
      success: Schema.Array(KpiTarget),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.post("setKpiTarget", "/insights/kpi-targets", {
      headers: TenantHeaders,
      payload: Schema.Struct(TargetFields),
      success: KpiTarget.pipe(HttpApiSchema.status(201)),
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("insightsGroupKpis", "/insights/group/kpis", {
      headers: TenantHeaders,
      query: { unitId: Uuid, period: Period },
      success: GroupKpis,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )
  .add(
    HttpApiEndpoint.get("insightsGroupStatements", "/insights/group/statements", {
      headers: TenantHeaders,
      query: { unitId: Uuid, from: CalendarDate, to: CalendarDate },
      success: GroupStatements,
      error: ApiErrors,
    }).middleware(BearerAuth),
  )

const InsightsHttpApi = moduleApi(InsightsHttpGroup)

export const InsightsHttpErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  OrgUnitNotFound: "not_found",
  KpiTargetVersionConflict: "conflict",
})

export const InsightsHttpHandlers = HttpApiBuilder.group(InsightsHttpApi, "Insights", (handlers) =>
  Effect.gen(function* () {
    const insights = yield* InsightsService

    return handlers
      .handle(
        "insightsKpis",
        Effect.fn("Http.Insights.kpis")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          const read = Effect.gen(function* () {
            const { legalEntityId, unitId, period } =
              yield* Schema.decodeUnknownEffect(KpiScope)(query)

            const scope = { principal, tenantId: headers["x-tenant-id"], period }

            if (unitId !== undefined) return yield* insights.groupKpis({ ...scope, unitId })

            // The filter on KpiScope leaves a legal entity when there is no unit.
            return yield* insights.kpis({ ...scope, legalEntityId: legalEntityId! })
          })

          return yield* InsightsHttpErrors.apiEffect(read)
        }),
      )
      .handle(
        "insightsKpiDetail",
        Effect.fn("Http.Insights.kpiDetail")(function* ({ headers, params, query }) {
          const principal = yield* CurrentPrincipal

          return yield* InsightsHttpErrors.apiEffect(
            insights.kpiDetail({
              principal,
              tenantId: headers["x-tenant-id"],
              ...params,
              ...query,
            }),
          )
        }),
      )
      .handle(
        "listKpiTargets",
        Effect.fn("Http.Insights.listKpiTargets")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* InsightsHttpErrors.apiEffect(
            insights.listKpiTargets({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "setKpiTarget",
        Effect.fn("Http.Insights.setKpiTarget")(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal

          return yield* InsightsHttpErrors.apiEffect(
            insights.setKpiTarget({ principal, tenantId: headers["x-tenant-id"], ...payload }),
          )
        }),
      )
      .handle(
        "insightsGroupKpis",
        Effect.fn("Http.Insights.groupKpis")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* InsightsHttpErrors.apiEffect(
            insights.groupKpis({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
      .handle(
        "insightsGroupStatements",
        Effect.fn("Http.Insights.groupStatements")(function* ({ headers, query }) {
          const principal = yield* CurrentPrincipal

          return yield* InsightsHttpErrors.apiEffect(
            insights.groupStatements({ principal, tenantId: headers["x-tenant-id"], ...query }),
          )
        }),
      )
  }),
)
