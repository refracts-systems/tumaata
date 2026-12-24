import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationDenied,
  makeAuthorizationTestLayer,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  CommunicationAttemptLog,
  CommunicationCapabilities,
  CommunicationNotFound,
  CommunicationService,
  makeCommunicationTestLayer,
  makeMemoryAttemptLogLayer,
} from "../mod.ts"

const tenantId = "01990000-0000-7000-8000-000000000001"
const otherTenantId = "01990000-0000-7000-8000-000000000009"
const timestamp = "2026-09-06T00:00:00.000Z"
const principal = { userAccountId: "importer", sessionId: "importer-session" }

const invoiceId = "01990000-0000-7000-8000-000000000005"
const documentArtifactId = "01990000-0000-7000-8000-000000000006"

const historicalDispatch = {
  principal,
  tenantId,
  sourceSystem: "legacy-erp",
  sourceReference: "mail-log-1",
  subject: { owner: "billing", type: "customer_invoice", id: invoiceId },
  document: {
    documentArtifactId,
    contentHash: "a".repeat(64),
    filename: "INV-0001.pdf",
    mediaType: "application/pdf",
  },
  recipients: [{ address: "customer@example.com" }],
  outcome: "sent",
  providerId: "legacy-smtp",
  providerMessageId: "legacy-message-1",
  failureCode: null,
  observedAt: "2025-03-01T08:00:00.000Z",
} as const

const withCommunication = <A, E>(program: Effect.Effect<A, E, CommunicationService>) =>
  Effect.provide(
    program,
    makeCommunicationTestLayer().pipe(
      Layer.provide(
        makeAuthorizationTestLayer(
          [tenantId, otherTenantId].flatMap((granted) =>
            Object.values(CommunicationCapabilities).map((capability) => ({
              userAccountId: principal.userAccountId,
              tenantId: granted,
              capability,
            })),
          ),
        ),
      ),
    ),
  )

it.effect("keeps invoice attempts out of the legacy lookup in a shared memory log", () =>
  Effect.gen(function* () {
    const log = yield* CommunicationAttemptLog
    const communicationId = uuidv7()

    const attempt = {
      attemptId: uuidv7(),
      tenantId,
      communicationId,
      attemptNumber: 1,
      providerId: "test",
      status: "unknown" as const,
      providerMessageId: null,
      providerEvidenceId: null,
      failureCode: "unknown",
      startedAt: timestamp,
      completedAt: null,
    }

    yield* log.append(attempt)
    assert.lengthOf(yield* log.listNonInvoice(tenantId, communicationId), 1)
    yield* log.appendInvoice({ ...attempt, attemptId: uuidv7(), attemptNumber: 2 })
    assert.deepStrictEqual(yield* log.listNonInvoice(tenantId, communicationId), [])
    assert.lengthOf(yield* log.list(tenantId, communicationId), 2)
  }).pipe(Effect.provide(makeMemoryAttemptLogLayer())),
)

it.effect("records each historical dispatch outcome without sending", () =>
  withCommunication(
    Effect.gen(function* () {
      const service = yield* CommunicationService

      const sent = yield* service.recordHistoricalDispatch(historicalDispatch)

      assert.strictEqual(sent.duplicate, false)
      assert.strictEqual(sent.communication.status, "accepted")
      assert.strictEqual(sent.communication.artifactId, null)
      assert.strictEqual(sent.attempt.status, "accepted")
      assert.strictEqual(sent.attempt.failureCode, null)
      assert.strictEqual(sent.attempt.providerMessageId, "legacy-message-1")
      assert.strictEqual(sent.attempt.startedAt, historicalDispatch.observedAt)
      assert.strictEqual(sent.document.documentArtifactId, documentArtifactId)

      assert.strictEqual(
        sent.communication.recipientSnapshot?.to[0]?.address,
        "customer@example.com",
      )

      const failed = yield* service.recordHistoricalDispatch({
        ...historicalDispatch,
        sourceReference: "mail-log-2",
        outcome: "failed",
        providerMessageId: null,
        failureCode: "mailbox-full",
        recipients: [],
      })

      assert.strictEqual(failed.communication.status, "failed")
      assert.strictEqual(failed.communication.recipientSnapshot, null)
      assert.strictEqual(failed.attempt.status, "failed")
      assert.strictEqual(failed.attempt.failureCode, "mailbox-full")

      const unknown = yield* service.recordHistoricalDispatch({
        ...historicalDispatch,
        sourceReference: "mail-log-3",
        outcome: "unknown",
        providerMessageId: null,
      })

      assert.strictEqual(unknown.communication.status, "reconciling")
      assert.strictEqual(unknown.attempt.status, "unknown")
      assert.strictEqual(unknown.attempt.failureCode, "historical-delivery-unknown")
    }),
  ),
)

it.effect("replays a historical dispatch and rejects conflicting evidence", () =>
  withCommunication(
    Effect.gen(function* () {
      const service = yield* CommunicationService
      const first = yield* service.recordHistoricalDispatch(historicalDispatch)
      const replay = yield* service.recordHistoricalDispatch(historicalDispatch)

      assert.strictEqual(replay.duplicate, true)
      assert.strictEqual(replay.communication.communicationId, first.communication.communicationId)
      assert.strictEqual(replay.attempt.attemptId, first.attempt.attemptId)

      const otherTenant = yield* service.recordHistoricalDispatch({
        ...historicalDispatch,
        tenantId: otherTenantId,
      })

      assert.strictEqual(otherTenant.duplicate, false)

      const conflict = yield* Effect.flip(
        service.recordHistoricalDispatch({ ...historicalDispatch, outcome: "failed" }),
      )

      assert.strictEqual(conflict._tag, "CommunicationStateFailure")
    }),
  ),
)

it.effect("rejects a historical dispatch with an invalid hash or a sent failure code", () =>
  withCommunication(
    Effect.gen(function* () {
      const service = yield* CommunicationService

      const failure = yield* Effect.flip(
        service.recordHistoricalDispatch({
          ...historicalDispatch,
          document: { ...historicalDispatch.document, contentHash: "abc" },
        }),
      )

      assert.strictEqual(failure._tag, "SchemaError")

      const sentWithFailure = yield* Effect.flip(
        service.recordHistoricalDispatch({ ...historicalDispatch, failureCode: "mailbox-full" }),
      )

      assert.strictEqual(sentWithFailure._tag, "SchemaError")
    }),
  ),
)

it.effect("denies recording a historical dispatch without the capability", () =>
  Effect.gen(function* () {
    const service = yield* CommunicationService
    const denied = yield* Effect.flip(service.recordHistoricalDispatch(historicalDispatch))

    assert.instanceOf(denied, AuthorizationDenied)
  }).pipe(
    Effect.provide(makeCommunicationTestLayer().pipe(Layer.provide(makeAuthorizationTestLayer()))),
  ),
)

it.effect("shows attempts as frozen copies, to their own tenant and to readers only", () =>
  withCommunication(
    Effect.gen(function* () {
      const service = yield* CommunicationService
      const { communication } = yield* service.recordHistoricalDispatch(historicalDispatch)
      const read = { principal, tenantId, communicationId: communication.communicationId }
      const attempts = yield* service.listAttempts(read)

      assert.lengthOf(attempts, 1)
      assert.isTrue(Object.isFrozen(attempts[0]))
      assert.instanceOf(
        yield* Effect.flip(service.listAttempts({ ...read, tenantId: otherTenantId })),
        CommunicationNotFound,
      )
      assert.instanceOf(
        yield* Effect.flip(
          service.listAttempts({ ...read, principal: { ...principal, userAccountId: "stranger" } }),
        ),
        AuthorizationDenied,
      )
    }),
  ),
)
