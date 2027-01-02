import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpApiTest from "effect/http-api/HttpApiTest"
import * as OpenApi from "effect/http-api/OpenApi"

import { sha256Hex, uuidv7 } from "../../../framework/foundation/mod.ts"
import {
  StepUpNotRequired,
  AuthService,
  InvalidSessionToken,
} from "../../../framework/modules/auth/mod.ts"
import {
  AuthorizationDenied,
  ApplicationRatesUnlimited,
  SecondFactorNotRequired,
} from "../../../framework/modules/authorization/mod.ts"
import { BearerAuth } from "../../../framework/modules/http/mod.ts"
import { partial } from "../../../tests/support/partial.ts"
import {
  BillingArtifactEvaluationHttpApi,
  BillingArtifactEvaluationHttpHandlers,
} from "../../modules/billing/http.ts"
import { BillingCapabilities, InvoiceRenderEvaluationService } from "../../modules/billing/mod.ts"
import {
  CommunicationEvaluationHttpApi,
  CommunicationEvaluationHttpHandlers,
} from "../../modules/communication/http.ts"
import {
  CommunicationCapabilities,
  CommunicationPreviewStale,
  InvoiceCommunicationEvaluationService,
  InvoiceDeliveryExecutionService,
  InvoiceCommunicationPreview,
  InvoiceDelivery,
} from "../../modules/communication/mod.ts"
import { TumaataApi } from "./api.ts"
import { BearerAuthLive } from "./handlers.ts"

const TestHttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

const principal = { userAccountId: "invoice-user", sessionId: "invoice-session" }

const bearer = BearerAuthLive.pipe(
  Layer.provide(StepUpNotRequired),
  Layer.provide(SecondFactorNotRequired),
  Layer.provide(ApplicationRatesUnlimited),
  Layer.provide(
    Layer.succeed(
      AuthService,
      partial<AuthService>()({
        authenticate: (token: string) =>
          token === "test-token"
            ? Effect.succeed(principal)
            : Effect.fail(new InvalidSessionToken()),
      }),
    ),
  ),
)

const bearerClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request, next }) =>
  next(HttpClientRequest.bearerToken(request, "test-token")),
)

const anonymousClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request, next }) =>
  next(request),
)

it.effect("keeps invoice evaluation routes out of the production API", () =>
  Effect.sync(() => {
    const specification = OpenApi.fromApi(TumaataApi)

    assert.isUndefined(specification.paths["/communication/invoice-previews"])
    assert.isUndefined(specification.paths["/communication/invoice-previews/{id}"])
    assert.isUndefined(specification.paths["/communication/invoice-previews/{id}/send"])
    assert.isUndefined(specification.paths["/communication/invoice-previews/{id}/resume-preflight"])
    assert.isUndefined(
      specification.paths["/communication/invoice-previews/{id}/recovery-observations"],
    )
    assert.isUndefined(specification.paths["/communication/invoice-recovery"])
    assert.isUndefined(specification.paths["/billing/invoices/{id}/artifact"])
  }),
)

it.layer(TestHttpServices)("invoice communication evaluation HTTP", (it) => {
  it.effect("forwards scope and exposes only the preview, delivery, and attempt fields", () =>
    Effect.gen(function* () {
      const tenantId = uuidv7()
      const otherTenant = uuidv7()
      const invoiceId = uuidv7()
      const communicationId = uuidv7()
      const documentArtifactId = uuidv7()
      const previewedArtifactId = uuidv7()
      const contactId = uuidv7()
      const deliveryId = uuidv7()
      const attemptId = uuidv7()
      const smtpMessageId = `<${attemptId}@example.test>`
      const observationId = uuidv7()
      const referenceId = uuidv7()
      const observed: unknown[] = []

      const preview = partial<InvoiceCommunicationPreview>()({
        communicationId,
        invoiceId,
        documentArtifactId,
        documentHash: "a".repeat(64),
        snapshot: {
          preparedEmail: {
            artifactId: previewedArtifactId,
            sender: { senderId: "billing", address: "issuer@example.test" },
            to: [{ address: "recipient@example.test" }],
            subject: "Invoice",
            html: "<p>Invoice</p>",
            text: "Invoice",
          },
        },
      })

      const delivery = partial<InvoiceDelivery>()({
        deliveryId,
        communicationId,
        status: "queued",
        smtpMessageId: null,
        jobId: uuidv7(),
        requestedBy: "private-internal-user",
        leaseGeneration: "5",
      })

      const observation = {
        observationId,
        tenantId,
        deliveryId,
        attemptId,
        observerId: principal.userAccountId,
        observation: "provider_accepted_reported" as const,
        referenceId,
        createdAt: "2026-11-04T00:00:00.000Z",
      }

      const communication = partial<InvoiceCommunicationEvaluationService>()({
        prepare: (input: Parameters<InvoiceCommunicationEvaluationService["prepare"]>[0]) =>
          Effect.sync(() => {
            observed.push(input)

            return preview
          }),
        preview: (input: Parameters<InvoiceCommunicationEvaluationService["preview"]>[0]) =>
          input.tenantId === tenantId
            ? Effect.sync(() => {
                observed.push(input)

                return preview
              })
            : Effect.fail(
                new AuthorizationDenied({
                  tenantId: input.tenantId,
                  capability: CommunicationCapabilities.communicationRead,
                }),
              ),
        queueSend: (input: Parameters<InvoiceCommunicationEvaluationService["queueSend"]>[0]) =>
          input.previewedArtifactId === previewedArtifactId
            ? Effect.sync(() => {
                observed.push(input)

                return delivery
              })
            : Effect.fail(
                new CommunicationPreviewStale({
                  communicationId,
                  previewedArtifactId: input.previewedArtifactId,
                  currentArtifactId: previewedArtifactId,
                }),
              ),
        getDelivery: () => Effect.succeed(delivery),
        listAttempts: () =>
          Effect.succeed([
            {
              attemptId,
              smtpMessageId,
              status: "unknown" as const,
              startedAt: "2026-11-04T00:00:00.000Z",
              completedAt: null,
              failureCode: "provider-unknown",
              providerMessageId: "private-provider-message",
            },
          ]),
        listRecovery: (
          input: Parameters<InvoiceCommunicationEvaluationService["listRecovery"]>[0],
        ) =>
          Effect.sync(() => {
            observed.push(input)

            return { deliveries: [delivery], nextCursor: null }
          }),
        recordRecoveryObservation: (
          input: Parameters<InvoiceCommunicationEvaluationService["recordRecoveryObservation"]>[0],
        ) =>
          Effect.sync(() => {
            observed.push(input)

            return observation
          }),
        listRecoveryObservations: (
          input: Parameters<InvoiceCommunicationEvaluationService["listRecoveryObservations"]>[0],
        ) =>
          Effect.sync(() => {
            observed.push(input)

            return { observations: [observation], nextCursor: null }
          }),
      })

      const handlers = CommunicationEvaluationHttpHandlers.pipe(
        Layer.provide(bearer),
        Layer.provide(Layer.succeed(InvoiceCommunicationEvaluationService, communication)),
        Layer.provide(
          Layer.succeed(
            InvoiceDeliveryExecutionService,
            partial<InvoiceDeliveryExecutionService>()({
              getProgress: () =>
                Effect.succeed({ delivery, jobStatus: "manual_recovery", jobGeneration: "5" }),
              resumePreflight: () =>
                Effect.succeed({ resumeId: uuidv7(), deliveryId, jobGeneration: "5" }),
            }),
          ),
        ),
      )

      const client = yield* HttpApiTest.groups(CommunicationEvaluationHttpApi, [
        "CommunicationEvaluation",
      ]).pipe(Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)))

      const headers = { "x-tenant-id": tenantId }

      const prepared = yield* client.CommunicationEvaluation.prepare({
        headers,
        payload: { invoiceId, contactId, idempotencyKey: "preview-1" },
      })

      assert.strictEqual(prepared.headers["cache-control"], "no-store")
      assert.strictEqual(prepared.body.previewedArtifactId, previewedArtifactId)
      assert.strictEqual(prepared.body.documentArtifactId, documentArtifactId)
      assert.deepStrictEqual(observed[0], {
        principal,
        tenantId,
        invoiceId,
        contactId,
        idempotencyKey: "preview-1",
      })

      const sent = yield* client.CommunicationEvaluation.send({
        headers,
        params: { id: communicationId },
        payload: { previewedArtifactId },
      })

      assert.deepStrictEqual(sent.body, {
        deliveryId,
        communicationId,
        status: "queued",
        smtpMessageId: null,
      })
      assert.strictEqual(sent.headers["cache-control"], "no-store")

      const progress = yield* client.CommunicationEvaluation.delivery({
        headers,
        params: { id: communicationId },
      })

      assert.deepStrictEqual(progress.body, {
        deliveryId,
        communicationId,
        status: "queued",
        smtpMessageId: null,
        jobStatus: "manual_recovery",
        jobGeneration: "5",
      })

      const resumed = yield* client.CommunicationEvaluation.resumePreflight({
        headers,
        params: { id: communicationId },
        payload: { jobGeneration: "5", idempotencyKey: "resume-1", reason: "Repaired" },
      })

      assert.strictEqual(resumed.body.deliveryId, deliveryId)
      assert.strictEqual(resumed.body.jobGeneration, "5")
      assert.strictEqual(resumed.headers["cache-control"], "no-store")

      const stale = yield* Effect.flip(
        client.CommunicationEvaluation.send({
          headers,
          params: { id: communicationId },
          payload: { previewedArtifactId: uuidv7() },
        }),
      )

      assert.strictEqual(stale._tag, "ApiConflict")

      const denied = yield* Effect.flip(
        client.CommunicationEvaluation.preview({
          headers: { "x-tenant-id": otherTenant },
          params: { id: communicationId },
        }),
      )

      assert.strictEqual(denied._tag, "ApiForbidden")

      const anonymous = yield* HttpApiTest.groups(CommunicationEvaluationHttpApi, [
        "CommunicationEvaluation",
      ]).pipe(Effect.provide(Layer.mergeAll(handlers, anonymousClient, bearer)))

      const unauthenticated = yield* Effect.flip(
        anonymous.CommunicationEvaluation.preview({ headers, params: { id: communicationId } }),
      )

      assert.strictEqual(unauthenticated._tag, "ApiUnauthorized")

      const attempts = yield* client.CommunicationEvaluation.attempts({
        headers,
        params: { id: communicationId },
      })

      assert.deepStrictEqual(attempts.body, [
        {
          attemptId,
          smtpMessageId,
          status: "unknown",
          startedAt: "2026-11-04T00:00:00.000Z",
          completedAt: null,
          failureCode: "provider-unknown",
        },
      ])

      const recovery = yield* client.CommunicationEvaluation.recovery({
        headers,
        query: { limit: 10 },
      })

      assert.deepStrictEqual(recovery.body, {
        deliveries: [{ deliveryId, communicationId, status: "queued", smtpMessageId: null }],
        nextCursor: null,
      })
      assert.deepStrictEqual(observed.at(-1), { principal, tenantId, cursor: null, limit: 10 })

      const reported = yield* client.CommunicationEvaluation.recordObservation({
        headers,
        params: { id: communicationId },
        payload: {
          idempotencyKey: "report-1",
          observation: "provider_accepted_reported",
          referenceId,
        },
      })

      assert.strictEqual(reported.body.observation, "provider_accepted_reported")
      assert.notProperty(reported.body, "tenantId")
      assert.deepStrictEqual(observed.at(-1), {
        principal,
        tenantId,
        communicationId,
        idempotencyKey: "report-1",
        observation: "provider_accepted_reported",
        referenceId,
      })

      const reports = yield* client.CommunicationEvaluation.observations({
        headers,
        params: { id: communicationId },
        query: {},
      })

      assert.strictEqual(reports.body.observations[0]?.observationId, observationId)
      assert.deepStrictEqual(observed.at(-1), {
        principal,
        tenantId,
        communicationId,
        cursor: null,
        limit: 50,
      })
    }),
  )

  it.effect("returns only authorized stored PDF bytes with a checksum and no-store headers", () =>
    Effect.gen(function* () {
      const tenantId = uuidv7()
      const otherTenant = uuidv7()
      const invoiceId = uuidv7()
      const content = new TextEncoder().encode("%PDF-evaluation")
      const contentHash = yield* sha256Hex(content)
      let tampered = false
      const observed: unknown[] = []

      const billing = partial<InvoiceRenderEvaluationService>()({
        getArtifact: (input: Parameters<InvoiceRenderEvaluationService["getArtifact"]>[0]) =>
          input.tenantId === tenantId
            ? Effect.sync(() => {
                observed.push(input)

                return input.invoiceId !== invoiceId
                  ? null
                  : {
                      tenantId,
                      invoiceId,
                      content: tampered ? new TextEncoder().encode("%PDF-tampered") : content,
                      contentHash,
                    }
              })
            : Effect.fail(
                new AuthorizationDenied({
                  tenantId: input.tenantId,
                  capability: BillingCapabilities.documentRead,
                }),
              ),
      })

      const handlers = BillingArtifactEvaluationHttpHandlers.pipe(
        Layer.provide(bearer),
        Layer.provide(Layer.succeed(InvoiceRenderEvaluationService, billing)),
      )

      const client = yield* HttpApiTest.groups(BillingArtifactEvaluationHttpApi, [
        "BillingArtifactEvaluation",
      ]).pipe(Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)))

      const input = { headers: { "x-tenant-id": tenantId }, params: { id: invoiceId } }
      const result = yield* client.BillingArtifactEvaluation.getArtifact(input)

      assert.deepStrictEqual(result.body, content)
      assert.strictEqual(result.headers["x-content-sha256"], contentHash)
      assert.strictEqual(result.headers["cache-control"], "no-store")
      assert.strictEqual(result.headers["x-content-type-options"], "nosniff")
      assert.deepStrictEqual(observed[0], { principal, tenantId, invoiceId })

      const denied = yield* Effect.flip(
        client.BillingArtifactEvaluation.getArtifact({
          ...input,
          headers: { "x-tenant-id": otherTenant },
        }),
      )

      assert.strictEqual(denied._tag, "ApiForbidden")

      const missing = yield* Effect.flip(
        client.BillingArtifactEvaluation.getArtifact({ ...input, params: { id: uuidv7() } }),
      )

      assert.strictEqual(missing._tag, "ApiNotFound")

      tampered = true
      const mismatch = yield* Effect.flip(client.BillingArtifactEvaluation.getArtifact(input))

      assert.strictEqual(mismatch._tag, "ApiServiceUnavailable")
    }),
  )
})
