import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpApiTest from "effect/http-api/HttpApiTest"

import { StepUpNotRequired, AuthService } from "../../framework/modules/auth/mod.ts"
import {
  ApplicationRatesUnlimited,
  SecondFactorNotRequired,
} from "../../framework/modules/authorization/mod.ts"
import { BearerAuth } from "../../framework/modules/http/mod.ts"
import {
  BillingArtifactEvaluationHttpApi,
  BillingArtifactEvaluationHttpHandlers,
} from "../../erp/modules/billing/http.ts"
import { InvoiceRenderEvaluationService } from "../../erp/modules/billing/mod.ts"
import { BearerAuthLive } from "../../erp/runtime/api/handlers.ts"

export const verifyInvoiceArtifactHttp = (input: {
  billing: InvoiceRenderEvaluationService
  auth: AuthService
  token: string
  tenantId: string
  invoiceId: string
}) =>
  Effect.gen(function* () {
    const bearer = BearerAuthLive.pipe(
      Layer.provide(StepUpNotRequired),
      Layer.provide(SecondFactorNotRequired),
      Layer.provide(ApplicationRatesUnlimited),
      Layer.provide(Layer.succeed(AuthService, input.auth)),
    )

    const bearerClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request, next }) =>
      next(HttpClientRequest.bearerToken(request, input.token)),
    )

    const handlers = BillingArtifactEvaluationHttpHandlers.pipe(
      Layer.provide(bearer),
      Layer.provide(Layer.succeed(InvoiceRenderEvaluationService, input.billing)),
    )

    const client = yield* HttpApiTest.groups(BillingArtifactEvaluationHttpApi, [
      "BillingArtifactEvaluation",
    ]).pipe(Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)))

    return yield* client.BillingArtifactEvaluation.getArtifact({
      headers: { "x-tenant-id": input.tenantId },
      params: { id: input.invoiceId },
    })
  })
