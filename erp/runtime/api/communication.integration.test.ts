import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpApiTest from "effect/http-api/HttpApiTest"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"

import {
  AuthorizationDenied,
  TenantMembershipNotFound,
} from "../../../framework/modules/authorization/mod.ts"
import { partial } from "../../../tests/support/partial.ts"
import { unusedService } from "../../../tests/support/unused-service.ts"
import {
  CommunicationNotFound,
  EscalationAlreadyResolved,
  type EscalationEmail,
  EmailPreferenceService,
  EmailSending,
  EscalationEmailService,
  EscalationNotWaiting,
  type PurchaseOrderEmail,
  PurchaseOrderEmailService,
  PaymentPromiseService,
  ReminderService,
  SupplierContactUnavailable,
} from "../../modules/communication/mod.ts"
import { CommunicationHttpHandlers } from "../../modules/communication/http.ts"
import {
  ApiConflict,
  ApiForbidden,
  ApiNotFound,
  ApiServiceUnavailable,
  BearerAuth,
  CurrentPrincipal,
  TumaataApi,
} from "./api.ts"

const tenantId = "018f5000-0000-7000-8000-000000000001"
const communicationId = "018f5000-0000-7000-8000-000000000002"
const situationId = "018f5000-0000-7000-8000-000000000003"
const attemptId = "018f5000-0000-7000-8000-000000000004"
const at = "2026-12-19T03:00:00.000Z"
const principal = { userAccountId: "operator", sessionId: "operator-session" }

const email: EscalationEmail = {
  communicationId,
  tenantId,
  situationId,
  escalationLevel: 1,
  recipientId: "owner",
  status: "reconciling",
  reason: "provider-unknown",
  escalatedAt: at,
  attempts: [
    {
      attemptId,
      communicationId,
      tenantId,
      attemptNumber: 1,
      providerId: "private-provider",
      status: "unknown",
      providerMessageId: null,
      providerEvidenceId: null,
      failureCode: "provider-unknown",
      startedAt: at,
      completedAt: at,
    },
  ],
  resolution: null,
}

const purchaseOrderId = "018f5000-0000-7000-8000-000000000005"
const contactId = "018f5000-0000-7000-8000-000000000006"
const message = { purchaseOrderId, contactId, to: "pesanan@example.com", subject: "Pesanan" }

const orderPreview = {
  ...message,
  html: "<p>Pesanan</p>",
  text: "Pesanan",
  contentHash: "a".repeat(64),
}

const orderEmail: PurchaseOrderEmail = {
  ...message,
  emailId: communicationId,
  tenantId,
  status: "accepted",
  reason: null,
  resend: null,
  requestedBy: "buyer",
  requestedAt: at,
  attempts: email.attempts,
}

type Asked =
  | Parameters<PurchaseOrderEmailService["send"]>[0]
  | Parameters<ReminderService["startRun"]>[0]
  | Parameters<ReminderService["withdrawRun"]>[0]

const TestHttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

const bearer = Layer.succeed(BearerAuth, {
  bearer: (effect) => Effect.provideService(effect, CurrentPrincipal, principal),
})

const bearerClient = HttpApiMiddleware.layerClient(BearerAuth, ({ request: outgoing, next }) =>
  next(HttpClientRequest.bearerToken(outgoing, "operator-token")),
)

it.layer(TestHttpServices)("escalation e-mail API contract", (it) => {
  it.effect("lists what waits for an operator and maps each refusal of a decision", () =>
    Effect.gen(function* () {
      const observed: unknown[] = []

      const refusals = [
        new EscalationAlreadyResolved({ communicationId }),
        new EscalationNotWaiting({ communicationId }),
        new CommunicationNotFound({ communicationId }),
        new AuthorizationDenied({ tenantId, capability: "communication.communication.send" }),
      ]

      const resolution = { resolution: "informed", resolvedBy: "operator", resolvedAt: at } as const

      const emails = partial<EscalationEmailService>()({
        list: (input: Parameters<EscalationEmailService["list"]>[0]) =>
          Effect.sync(() => {
            observed.push(input)

            return { emails: [email], nextCursor: communicationId, waitingCount: 7 }
          }),
        resolve: (input: Parameters<EscalationEmailService["resolve"]>[0]) =>
          Effect.suspend(() => {
            observed.push(input)
            const refusal = refusals.shift()

            return refusal === undefined ? Effect.succeed(resolution) : Effect.fail(refusal)
          }),
      })

      const orderEmails = partial<PurchaseOrderEmailService>()({
        preview: (input: Parameters<PurchaseOrderEmailService["preview"]>[0]) =>
          input.contactId === contactId
            ? Effect.succeed(orderPreview)
            : Effect.fail(new SupplierContactUnavailable(input)),
        list: () => Effect.succeed([orderEmail]),
      })

      const mine = [{ kind: "situation_escalation", wanted: false, requiredFrom: "high" }] as const

      const preferences = partial<EmailPreferenceService>()({
        listMine: () => Effect.succeed([...mine]),
        setMine: (input: Parameters<EmailPreferenceService["setMine"]>[0]) =>
          Effect.fail(
            new TenantMembershipNotFound({
              tenantId,
              userAccountId: input.principal.userAccountId,
            }),
          ),
      })

      const handlers = CommunicationHttpHandlers.pipe(
        Layer.provide(bearer),
        Layer.provide(Layer.succeed(EscalationEmailService, emails)),
        Layer.provide(Layer.succeed(PurchaseOrderEmailService, orderEmails)),
        Layer.provide(Layer.succeed(EmailPreferenceService, preferences)),
        Layer.provide(Layer.succeed(ReminderService, unusedService<ReminderService>("reminders"))),
        Layer.provide(
          Layer.succeed(PaymentPromiseService, unusedService<PaymentPromiseService>("promises")),
        ),
      )

      const client = yield* HttpApiTest.groups(TumaataApi, ["Communication"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, bearerClient, bearer)),
      )

      const headers = { "x-tenant-id": tenantId }

      assert.deepStrictEqual(yield* client.Communication.listMyEmailPreferences({ headers }), mine)
      assert.instanceOf(
        yield* Effect.flip(
          client.Communication.setMyEmailPreference({
            headers,
            payload: { kind: "situation_escalation", wanted: true },
          }),
        ),
        ApiNotFound,
      )

      const page = yield* client.Communication.listEscalationEmails({
        headers,
        query: { waiting: "true", limit: 10 },
      })

      assert.strictEqual(page.headers["cache-control"], "no-store")
      assert.strictEqual(page.body.nextCursor, communicationId)
      assert.strictEqual(page.body.waitingCount, 7)
      assert.deepStrictEqual(page.body.emails, [
        {
          communicationId,
          situationId,
          escalationLevel: 1,
          recipientId: "owner",
          status: "reconciling",
          reason: "provider-unknown",
          escalatedAt: at,
          attempts: [
            {
              attemptId,
              smtpMessageId: null,
              status: "unknown",
              startedAt: at,
              completedAt: at,
              failureCode: "provider-unknown",
            },
          ],
          resolution: null,
        },
      ])

      const order = { headers, params: { id: purchaseOrderId } }

      const reviewed = yield* client.Communication.previewPurchaseOrderEmail({
        ...order,
        query: { contactId },
      })

      assert.strictEqual(reviewed.headers["cache-control"], "no-store")
      assert.deepStrictEqual(reviewed.body, orderPreview)
      assert.instanceOf(
        yield* Effect.flip(
          client.Communication.previewPurchaseOrderEmail({
            ...order,
            query: { contactId: communicationId },
          }),
        ),
        ApiConflict,
      )

      // The provider of an attempt stays out of the response.
      const [listed] = (yield* client.Communication.listPurchaseOrderEmails(order)).body
      assert.strictEqual(listed?.emailId, communicationId)
      assert.deepStrictEqual(listed?.attempts, page.body.emails[0]?.attempts)

      const decide = client.Communication.resolveEscalationEmail({
        headers,
        params: { id: communicationId },
        payload: { resolution: "informed" },
      })

      assert.instanceOf(yield* Effect.flip(decide), ApiConflict)
      assert.instanceOf(yield* Effect.flip(decide), ApiConflict)
      assert.instanceOf(yield* Effect.flip(decide), ApiNotFound)
      assert.instanceOf(yield* Effect.flip(decide), ApiForbidden)
      assert.deepStrictEqual((yield* decide).body, resolution)

      assert.deepStrictEqual(observed.slice(0, 2), [
        { principal, tenantId, waiting: true, limit: 10 },
        { principal, tenantId, communicationId, resolution: "informed" },
      ])
    }),
  )

  it.effect("takes a request to send only while the deployment sends e-mail", () =>
    Effect.gen(function* () {
      const asked: Array<Asked> = []

      const run = {
        runId: communicationId,
        legalEntityId: situationId,
        asOf: "2026-12-19",
        startedBy: principal.userAccountId,
        startedAt: at,
        messages: [],
      }

      const answer =
        <A>(value: A) =>
        (input: Asked) =>
          Effect.sync(() => {
            asked.push(input)

            return value
          })

      const connect = (sending: boolean) =>
        HttpApiTest.groups(TumaataApi, ["Communication"]).pipe(
          Effect.provide(
            Layer.mergeAll(
              CommunicationHttpHandlers.pipe(
                Layer.provide(
                  Layer.mergeAll(
                    bearer,
                    Layer.succeed(EmailSending, sending),
                    Layer.succeed(
                      EscalationEmailService,
                      unusedService<EscalationEmailService>("escalations"),
                    ),
                    Layer.succeed(
                      EmailPreferenceService,
                      unusedService<EmailPreferenceService>("preferences"),
                    ),
                    Layer.succeed(
                      PurchaseOrderEmailService,
                      partial<PurchaseOrderEmailService>()({ send: answer(orderEmail) }),
                    ),
                    Layer.succeed(
                      PaymentPromiseService,
                      unusedService<PaymentPromiseService>("promises"),
                    ),
                    Layer.succeed(
                      ReminderService,
                      partial<ReminderService>()({
                        startRun: answer(run),
                        withdrawRun: answer(run),
                      }),
                    ),
                  ),
                ),
              ),
              bearerClient,
              bearer,
            ),
          ),
        )

      const headers = { "x-tenant-id": tenantId }

      const order = {
        headers,
        params: { id: purchaseOrderId },
        payload: { emailId: communicationId, contactId, previewedContentHash: "a".repeat(64) },
      }

      const start = {
        headers,
        payload: {
          runId: run.runId,
          legalEntityId: run.legalEntityId,
          messages: [
            { partyId: contactId, contactId, address: message.to, invoiceIds: [attemptId] },
          ],
        },
      }

      const withdraw = { headers, params: { id: run.runId } }
      const off = yield* connect(false)

      assert.instanceOf(
        yield* Effect.flip(off.Communication.sendPurchaseOrderEmail(order)),
        ApiServiceUnavailable,
      )
      assert.instanceOf(
        yield* Effect.flip(off.Communication.startReminderRun(start)),
        ApiServiceUnavailable,
      )
      assert.deepStrictEqual(asked, [])

      // What waits can always be taken back.
      assert.deepStrictEqual((yield* off.Communication.withdrawReminderRun(withdraw)).body, run)

      const on = yield* connect(true)
      const sent = (yield* on.Communication.sendPurchaseOrderEmail(order)).body

      assert.strictEqual(sent.emailId, communicationId)
      assert.notProperty(sent, "tenantId")
      assert.deepStrictEqual((yield* on.Communication.startReminderRun(start)).body, run)
      assert.deepStrictEqual(asked, [
        { principal, tenantId, runId: run.runId },
        { principal, tenantId, purchaseOrderId, ...order.payload },
        { principal, tenantId, ...start.payload },
      ])
    }),
  )
})
