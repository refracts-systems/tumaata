import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpApiTest from "effect/http-api/HttpApiTest"

import {
  countLayoutParts,
  createDocumentRenderRequest,
  Database,
  DatabaseFailure,
  documentContextFromSnapshot,
  DocumentRenderLimitExceeded,
  type DocumentRenderer,
  DocumentRendererFailure,
  DurableJobEnqueuer,
  EmailRenderer,
  EmailTransport,
  sha256Hex,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import {
  makePostgresDatabase,
  typstRendererVersion,
  WebCryptoLive,
} from "../../../../framework/platform/mod.ts"
import {
  AuthorizationDenied,
  AuthorizationService,
  makeAuthorizationTestLayer,
  makeAuthorizationService,
  ApplicationRatesUnlimited,
  SecondFactorNotRequired,
} from "../../../../framework/modules/authorization/mod.ts"
import {
  makeUserAccountService,
  UserAccountService,
} from "../../../../framework/modules/identity/mod.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { partial } from "../../../../tests/support/partial.ts"
import { makeSmtpTestServer } from "../../../../tests/support/smtp-test-server.ts"
import { crashInvoiceSmtpSender } from "../../../../tests/support/invoice-smtp-crash.ts"
import { runInvoiceWorkerChild } from "../../../../tests/support/invoice-worker-crash.ts"
import { postgresConstraint } from "../../../../tests/support/postgres-error.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { MessagingService } from "../../../../framework/modules/messaging/mod.ts"
import {
  makeSmtpInvoiceEvaluationTransport,
  SmtpInvoiceEvaluationConfiguration,
} from "../../../../framework/modules/integrations/mod.ts"
import {
  InvoiceCommunicationJobInvalid,
  runInvoiceCommunicationEvaluationOnce,
} from "../../../runtime/worker/invoice-communication-evaluation.ts"
import {
  InvoiceEvaluationRenderer,
  runInvoiceEvaluationOnce,
} from "../../../runtime/worker/invoice-evaluation.ts"
import { makeIsolatedInvoiceEvaluationRenderer } from "../../../runtime/worker/invoice-render-isolated.ts"
import {
  StepUpNotRequired,
  AuthService,
  makeAuthService,
} from "../../../../framework/modules/auth/mod.ts"
import { BearerAuth } from "../../../../framework/modules/http/mod.ts"
import { BearerAuthLive } from "../../../runtime/api/handlers.ts"
import { verifyInvoiceArtifactHttp } from "../../../../tests/support/invoice-artifact-http.ts"
import { CommunicationEvaluationHttpApi, CommunicationEvaluationHttpHandlers } from "../http.ts"
import { AccountingService } from "../../accounting/mod.ts"
import { InventoryService } from "../../inventory/mod.ts"
import { SalesService } from "../../sales/mod.ts"
import {
  BillingCapabilities,
  GetInvoiceRenderInput,
  InvoiceRenderEvaluationService,
  InvoiceRenderCompletionService,
  makeInvoiceDocumentAst,
  makeInvoiceDocumentSnapshot,
  makeInvoiceRenderCompletionService,
  makeInvoiceRenderEvaluationService,
  makeInvoiceRenderQueueEvaluationService,
} from "../../billing/mod.ts"
import {
  makePartyContactsTestLayer,
  makePartyService,
  PartyCapabilities,
  PartyContactService,
  PartyContactsLive,
  PartyService,
} from "../../party/mod.ts"
import {
  CommunicationCapabilities,
  CommunicationConfiguration,
  CommunicationAttemptLog,
  CommunicationAttemptLogLive,
  CommunicationNotFound,
  CommunicationPreviewStale,
  CommunicationService,
  CommunicationStateFailure,
  InvoiceCommunicationConflict,
  InvoiceCommunicationEvaluationService,
  InvoiceCommunicationUnavailable,
  InvoiceDeliveryExecutionService,
  InvoiceRecoveryObservationConflict,
  makeInvoiceCommunicationEvaluationService,
  makeInvoiceDeliveryExecutionService,
  makeInvoicePreflightResumeEvidence,
  makeInvoiceEmailEvaluationRenderer,
  makeCommunicationTestLayer,
} from "../mod.ts"
import {
  makeProcessJobEnqueuer,
  makeProcessService,
  ProcessCommunicationJobTypes,
  ProcessCapabilities,
  InvoicePreflightResumeEvidence,
  ProcessJobMaxAttempts,
  ProcessJobLeaseLost,
  ProcessJobTransactionRequired,
  ProcessJobNotRecoverable,
  ProcessService,
} from "../../process/mod.ts"
import { standardInvoiceForms } from "../../../../tests/support/standard-invoice-form.ts"

const databaseUrl = process.env["DATABASE_URL"]

it.effect.skipIf(databaseUrl === undefined)(
  "persists an authorized invoice preview and rejects conflicting, foreign, or changed records",
  () =>
    withTemporaryDatabase(databaseUrl!, (client, temporaryDatabaseUrl) =>
      Effect.gen(function* () {
        const fixture = yield* seedErpFixture(client)
        const database = makePostgresDatabase(client)
        const jobs = yield* makeProcessJobEnqueuer.pipe(Effect.provideService(Database, database))

        const attemptLog = yield* CommunicationAttemptLog.pipe(
          Effect.provide(
            CommunicationAttemptLogLive.pipe(Layer.provide(Layer.succeed(Database, database))),
          ),
        )

        const tenantId = fixture.tenantId
        const foreignTenant = uuidv7()
        const invoiceId = uuidv7()
        const partyId = uuidv7()
        const principal = { userAccountId: "billing-user", sessionId: "session" }
        const denied = { userAccountId: "denied-user", sessionId: "session" }
        const noBilling = { userAccountId: "no-billing", sessionId: "session" }
        const noRead = { userAccountId: "no-read", sessionId: "session" }
        const noParty = { userAccountId: "no-party", sessionId: "session" }
        const noSend = { userAccountId: "no-send", sessionId: "session" }
        const noProcess = { userAccountId: "no-process", sessionId: "session" }
        const processOnly = { userAccountId: "process-only", sessionId: "session" }

        const grants = [
          CommunicationCapabilities.communicationRead,
          CommunicationCapabilities.communicationSend,
          BillingCapabilities.customerInvoiceCreate,
          BillingCapabilities.documentRead,
          PartyCapabilities.partyRead,
          PartyCapabilities.partyContactAdd,
          ProcessCapabilities.runtimeRetry,
        ]

        const authLayer = makeAuthorizationTestLayer([
          ...grants.map((capability) => ({
            userAccountId: principal.userAccountId,
            tenantId,
            capability,
          })),
          ...[
            CommunicationCapabilities.communicationRead,
            CommunicationCapabilities.communicationSend,
            BillingCapabilities.documentRead,
            PartyCapabilities.partyRead,
          ].map((capability) => ({
            userAccountId: principal.userAccountId,
            tenantId: foreignTenant,
            capability,
          })),
          {
            userAccountId: noBilling.userAccountId,
            tenantId,
            capability: CommunicationCapabilities.communicationSend,
          },
          {
            userAccountId: noBilling.userAccountId,
            tenantId,
            capability: CommunicationCapabilities.communicationRead,
          },
          {
            userAccountId: noRead.userAccountId,
            tenantId,
            capability: CommunicationCapabilities.communicationSend,
          },
          ...[
            CommunicationCapabilities.communicationSend,
            CommunicationCapabilities.communicationRead,
            BillingCapabilities.documentRead,
          ].map((capability) => ({ userAccountId: noParty.userAccountId, tenantId, capability })),
          ...[
            CommunicationCapabilities.communicationRead,
            BillingCapabilities.documentRead,
            PartyCapabilities.partyRead,
          ].map((capability) => ({ userAccountId: noSend.userAccountId, tenantId, capability })),
          ...[
            CommunicationCapabilities.communicationRead,
            CommunicationCapabilities.communicationSend,
            BillingCapabilities.documentRead,
            PartyCapabilities.partyRead,
          ].map((capability) => ({ userAccountId: noProcess.userAccountId, tenantId, capability })),
          {
            userAccountId: processOnly.userAccountId,
            tenantId,
            capability: ProcessCapabilities.runtimeRetry,
          },
        ])

        const authorization = yield* AuthorizationService.pipe(Effect.provide(authLayer))

        const contacts = yield* PartyContactService.pipe(
          Effect.provide(makePartyContactsTestLayer().pipe(Layer.provide(authLayer))),
        )

        const contact = yield* contacts.addContact({
          principal,
          tenantId,
          partyId,
          name: "Billing Contact",
          email: "billing@example.test",
        })

        const snapshot = yield* makeInvoiceDocumentSnapshot(
          {
            id: invoiceId,
            tenantId,
            legalEntityId: fixture.legalEntityId,
            kind: "customer_invoice",
            partyId,
            number: "INV-001",
            invoiceDate: "2026-11-04",
            subtotal: "10.00",
            taxTotal: "1.00",
            total: "11.00",
            openAmount: "11.00",
            sourceType: null,
            sourceId: null,
            creditedInvoiceId: null,
            supplierReference: null,
            journalEntryId: uuidv7(),
            lines: [
              {
                id: uuidv7(),
                productId: null,
                description: "Item",
                quantity: "1",
                unitPrice: "10.00",
                netAmount: "10.00",
                taxCodeId: null,
                taxAmount: "1.00",
                sourceLineId: null,
                matchedValue: "0.00",
              },
            ],
          },
          {
            snapshotId: uuidv7(),
            capturedAt: "2026-11-04T00:00:00.000Z",
            issuerName: "Fixture Trading",
            customerName: "Customer",
          },
        )

        const ast = yield* makeInvoiceDocumentAst(snapshot, { astId: uuidv7() })

        const request = yield* createDocumentRenderRequest({
          fingerprintVersion: 2,
          tenantId,
          snapshotId: snapshot.snapshotId,
          snapshotChecksum: snapshot.checksum,
          astId: ast.astId,
          astChecksum: ast.checksum,
          templateId: "invoice-default",
          templateVersion: 1,
          documentSchemaVersion: 1,
          rendererFamily: "native-transactional",
          rendererVersion: typstRendererVersion,
          assetVersions: [],
          capabilities: [],
          astNodeCount: countLayoutParts(ast.layout.document),
          pageCount: 1,
          assetBytes: 0,
          correlationId: "invoice-test",
        })

        const content = new TextEncoder().encode("%PDF-1.7 test")
        const documentHash = yield* sha256Hex(content)
        const documentArtifactId = uuidv7()
        let artifactAvailable = true
        let artifactTampered = false

        const authorizeBilling = (input: Schema.Codec.Encoded<typeof GetInvoiceRenderInput>) =>
          authorization.authorize({
            principal: input.principal,
            tenantId: input.tenantId,
            capability: BillingCapabilities.documentRead,
          })

        const billing = partial<InvoiceRenderEvaluationService>()({
          get: (input: Schema.Codec.Encoded<typeof GetInvoiceRenderInput>) =>
            authorizeBilling(input).pipe(Effect.as({ snapshot, ast, request })),
          getArtifact: (input: Schema.Codec.Encoded<typeof GetInvoiceRenderInput>) =>
            authorizeBilling(input).pipe(
              Effect.map(() =>
                artifactAvailable
                  ? {
                      artifactId: documentArtifactId,
                      tenantId,
                      invoiceId,
                      snapshotId: snapshot.snapshotId,
                      astId: ast.astId,
                      renderFingerprint: request.renderFingerprint,
                      contentHash: documentHash,
                      content: artifactTampered
                        ? new TextEncoder().encode("%PDF-tampered")
                        : content,
                      pageCount: 1,
                    }
                  : null,
              ),
            ),
        })

        const html = "<p>Invoice attached</p>"
        const text = "Invoice attached"
        const htmlHash = yield* sha256Hex(html)
        const textHash = yield* sha256Hex(text)

        const renderer: EmailRenderer = {
          render: (input) =>
            Effect.succeed({
              artifactId: uuidv7(),
              communicationId: input.intent.communicationId,
              tenantId: input.intent.tenantId,
              channel: "email" as const,
              template: input.template,
              subject: input.message.subject,
              html,
              text,
              htmlHash,
              textHash,
              attachments: input.message.attachments,
              rendererVersion: "test@1",
              createdAt: "2026-11-04T00:00:00.000Z",
            }),
        }

        const dependencies = Layer.mergeAll(
          Layer.succeed(Database, database),
          Layer.succeed(DurableJobEnqueuer, jobs),
          Layer.succeed(AuthorizationService, authorization),
          Layer.succeed(PartyContactService, contacts),
          Layer.succeed(InvoiceRenderEvaluationService, billing),
          Layer.succeed(EmailRenderer, renderer),
          Layer.succeed(CommunicationAttemptLog, attemptLog),
          Layer.succeed(CommunicationConfiguration, {
            sender: { senderId: "billing", address: "issuer@example.test" },
          }),
        )

        const service = yield* makeInvoiceCommunicationEvaluationService.pipe(
          Effect.provide(dependencies),
        )

        const input = {
          principal,
          tenantId,
          invoiceId,
          contactId: contact.id,
          idempotencyKey: "invoice-send-1",
        }

        const ambiguousContact = yield* contacts.addContact({
          principal,
          tenantId,
          partyId,
          name: "Ambiguous mailbox",
          email: "name<account@example.test>",
        })

        const ambiguousPreview = yield* service.prepare({
          ...input,
          contactId: ambiguousContact.id,
          idempotencyKey: "ambiguous-mailbox",
        })

        assert.instanceOf(
          yield* Effect.flip(
            service.queueSend({
              principal,
              tenantId,
              communicationId: ambiguousPreview.communicationId,
              previewedArtifactId: ambiguousPreview.snapshot.preparedEmail.artifactId,
            }),
          ),
          InvoiceCommunicationUnavailable,
        )
        assert.isNull(
          yield* service.getDelivery({
            principal,
            tenantId,
            communicationId: ambiguousPreview.communicationId,
          }),
        )

        const checkLongMailbox = Effect.fn("checkLongMailbox")(function* (
          email: string,
          index: number,
        ) {
          const tooLong = yield* contacts.addContact({
            principal,
            tenantId,
            partyId,
            name: "Long mailbox",
            email,
          })

          const preview = yield* service.prepare({
            ...input,
            contactId: tooLong.id,
            idempotencyKey: `long-mailbox-${index}`,
          })

          const request = {
            principal,
            tenantId,
            communicationId: preview.communicationId,
            previewedArtifactId: preview.snapshot.preparedEmail.artifactId,
          }

          assert.instanceOf(
            yield* Effect.flip(service.queueSend(request)),
            InvoiceCommunicationUnavailable,
          )
          assert.isNull(yield* service.getDelivery(request))
        })

        yield* Effect.forEach(
          [
            `${"a".repeat(65)}@example.test`,
            `user@${"a".repeat(64)}.test`,
            `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(62)}.test`,
          ],
          checkLongMailbox,
          { discard: true },
        )

        const internationalContact = yield* contacts.addContact({
          principal,
          tenantId,
          partyId,
          name: "International mailbox",
          email: "tést@example.test",
        })

        const internationalPreview = yield* service.prepare({
          ...input,
          contactId: internationalContact.id,
          idempotencyKey: "international-mailbox",
        })

        assert.instanceOf(
          yield* Effect.flip(
            service.queueSend({
              principal,
              tenantId,
              communicationId: internationalPreview.communicationId,
              previewedArtifactId: internationalPreview.snapshot.preparedEmail.artifactId,
            }),
          ),
          InvoiceCommunicationUnavailable,
        )

        assert.instanceOf(
          yield* Effect.flip(service.prepare({ ...input, principal: denied })),
          AuthorizationDenied,
        )
        assert.instanceOf(
          yield* Effect.flip(service.prepare({ ...input, principal: noBilling })),
          AuthorizationDenied,
        )
        assert.instanceOf(
          yield* Effect.flip(service.prepare({ ...input, principal: noRead })),
          AuthorizationDenied,
        )
        assert.instanceOf(
          yield* Effect.flip(service.prepare({ ...input, principal: noParty })),
          AuthorizationDenied,
        )

        artifactAvailable = false
        assert.instanceOf(
          yield* Effect.flip(service.prepare(input)),
          InvoiceCommunicationUnavailable,
        )
        artifactAvailable = true

        const results = yield* Effect.all([service.prepare(input), service.prepare(input)], {
          concurrency: "unbounded",
        })

        const prepared = results[0]!

        assert.strictEqual(results[1]?.communicationId, prepared.communicationId)
        assert.strictEqual(prepared.snapshot.intent.sourceEvent, null)
        assert.strictEqual(prepared.snapshot.preparedEmail.to[0]?.address, "billing@example.test")
        assert.strictEqual(prepared.documentArtifactId, documentArtifactId)
        assert.strictEqual(prepared.documentHash, documentHash)
        assert.strictEqual(
          prepared.snapshot.preparedEmail.attachments[0]?.documentArtifactId,
          documentArtifactId,
        )

        const restarted = yield* makeInvoiceCommunicationEvaluationService.pipe(
          Effect.provide(dependencies),
        )

        assert.deepStrictEqual(
          yield* restarted.preview({
            principal,
            tenantId,
            communicationId: prepared.communicationId,
          }),
          prepared,
        )

        artifactTampered = true
        assert.instanceOf(
          yield* Effect.flip(
            restarted.preview({ principal, tenantId, communicationId: prepared.communicationId }),
          ),
          InvoiceCommunicationUnavailable,
        )
        artifactTampered = false
        assert.instanceOf(
          yield* Effect.flip(
            restarted.preview({
              principal: denied,
              tenantId,
              communicationId: prepared.communicationId,
            }),
          ),
          AuthorizationDenied,
        )
        assert.instanceOf(
          yield* Effect.flip(
            restarted.preview({
              principal,
              tenantId: foreignTenant,
              communicationId: prepared.communicationId,
            }),
          ),
          CommunicationNotFound,
        )
        assert.instanceOf(
          yield* Effect.flip(service.prepare({ ...input, contactId: uuidv7() })),
          InvoiceCommunicationConflict,
        )
        assert.instanceOf(
          yield* Effect.flip(
            service.prepare({ ...input, contactId: uuidv7(), idempotencyKey: "different" }),
          ),
          InvoiceCommunicationUnavailable,
        )

        const send = {
          principal,
          tenantId,
          communicationId: prepared.communicationId,
          previewedArtifactId: prepared.snapshot.artifact.artifactId,
        }

        assert.isNull(yield* service.getDelivery(send))
        assert.deepStrictEqual(yield* service.listAttempts(send), [])
        assert.instanceOf(
          yield* Effect.flip(
            service.recordRecoveryObservation({
              ...send,
              idempotencyKey: "before-delivery",
              observation: "inconclusive",
              referenceId: null,
            }),
          ),
          CommunicationStateFailure,
        )
        assert.deepStrictEqual(
          yield* service.listRecovery({ principal, tenantId, cursor: null, limit: 1 }),
          { deliveries: [], nextCursor: null },
        )
        assert.instanceOf(
          yield* Effect.flip(service.queueSend({ ...send, previewedArtifactId: uuidv7() })),
          CommunicationPreviewStale,
        )

        const queued = yield* Effect.all([service.queueSend(send), service.queueSend(send)], {
          concurrency: "unbounded",
        })

        assert.strictEqual(queued[0]?.deliveryId, queued[1]?.deliveryId)
        assert.strictEqual(queued[0]?.status, "queued")
        assert.instanceOf(
          yield* Effect.flip(
            service.recordRecoveryObservation({
              ...send,
              idempotencyKey: "while-queued",
              observation: "inconclusive",
              referenceId: null,
            }),
          ),
          CommunicationStateFailure,
        )
        assert.strictEqual((yield* restarted.getDelivery(send))?.jobId, queued[0]?.jobId)

        yield* Effect.gen(function* () {
          const unloggedAttempt = uuidv7()

          const missingAttempt = yield* Effect.flip(
            Effect.tryPromise({
              try: () =>
                client.begin(async (tx) => {
                  await tx`update communication.invoice_deliveries
                set status = 'sending', attempt_id = ${unloggedAttempt}, attempt_generation = 1,
                    smtp_message_id = ${`<${unloggedAttempt}@example.test>`},
                    lease_generation = 1, started_at = now()
                where tenant_id = ${tenantId} and id = ${queued[0]!.deliveryId}`
                  await tx`update communication.invoice_deliveries set status = 'reconciling'
                where tenant_id = ${tenantId} and id = ${queued[0]!.deliveryId}`
                  await tx`insert into communication.invoice_recovery_observations
                (tenant_id, delivery_id, attempt_id, idempotency_key, observer_id, session_id, observation)
                values (${tenantId}, ${queued[0]!.deliveryId}, ${unloggedAttempt}, 'unlogged', 'operator', 'session', 'inconclusive')`
                }),
              catch: (cause) => cause,
            }),
          )

          assert.strictEqual(
            postgresConstraint(missingAttempt),
            "invoice_recovery_observations_pending",
          )
          assert.strictEqual((yield* restarted.getDelivery(send))?.status, "queued")
        })

        yield* Effect.gen(function* () {
          artifactAvailable = false
          assert.strictEqual((yield* restarted.getDelivery(send))?.status, "queued")
          assert.instanceOf(
            yield* Effect.flip(restarted.preview(send)),
            InvoiceCommunicationUnavailable,
          )
          assert.instanceOf(
            yield* Effect.flip(restarted.queueSend(send)),
            InvoiceCommunicationUnavailable,
          )
          artifactAvailable = true

          artifactTampered = true
          assert.strictEqual((yield* restarted.getDelivery(send))?.status, "queued")
          assert.instanceOf(
            yield* Effect.flip(restarted.preview(send)),
            InvoiceCommunicationUnavailable,
          )
          artifactTampered = false

          assert.instanceOf(
            yield* Effect.flip(restarted.getDelivery({ ...send, principal: noBilling })),
            AuthorizationDenied,
          )
          assert.instanceOf(
            yield* Effect.flip(restarted.getDelivery({ ...send, principal: noParty })),
            AuthorizationDenied,
          )
          assert.instanceOf(
            yield* Effect.flip(restarted.getDelivery({ ...send, principal: noRead })),
            AuthorizationDenied,
          )
          assert.instanceOf(
            yield* Effect.flip(restarted.getDelivery({ ...send, tenantId: foreignTenant })),
            CommunicationNotFound,
          )
        })

        const secondPreview = yield* service.prepare({ ...input, idempotencyKey: "second-preview" })

        assert.instanceOf(
          yield* Effect.flip(
            service.queueSend({
              ...send,
              communicationId: secondPreview.communicationId,
              previewedArtifactId: secondPreview.snapshot.artifact.artifactId,
            }),
          ),
          InvoiceCommunicationConflict,
        )

        const [counts] = yield* Effect.promise(
          () => client<{ deliveries: string; jobs: string }[]>`
          select
            (select count(*)::text from communication.invoice_deliveries where tenant_id = ${tenantId}) as deliveries,
            (select count(*)::text from process.jobs where tenant_id = ${tenantId} and job_type = 'communication.invoice.send') as jobs
        `,
        )

        assert.deepStrictEqual(counts, { deliveries: "1", jobs: "1" })

        const changed = yield* Effect.flip(
          Effect.tryPromise({
            try: () =>
              client`update communication.invoice_messages set requested_by = 'other' where id = ${prepared.communicationId}`,
            catch: (cause) => cause,
          }),
        )

        assert.strictEqual(postgresConstraint(changed), "invoice_messages_immutable")

        const removed = yield* Effect.flip(
          Effect.tryPromise({
            try: () =>
              client`delete from communication.invoice_messages where id = ${prepared.communicationId}`,
            catch: (cause) => cause,
          }),
        )

        assert.strictEqual(postgresConstraint(removed), "invoice_messages_immutable")

        const legacyId = uuidv7()

        const legacySnapshot = {
          ...prepared.snapshot,
          intent: {
            ...prepared.snapshot.intent,
            communicationId: legacyId,
            idempotencyKey: "legacy-header",
          },
          artifact: { ...prepared.snapshot.artifact, communicationId: legacyId },
          preparedEmail: {
            ...prepared.snapshot.preparedEmail,
            communicationId: legacyId,
            headers: [{ name: "X-RITSEI-Communication-ID", value: legacyId }],
          },
        }

        yield* Effect.promise(
          () => client`
          insert into communication.invoice_messages
            (id, tenant_id, invoice_id, contact_id, idempotency_key, requested_by,
             document_artifact_id, document_hash, snapshot)
          values (${legacyId}, ${tenantId}, ${invoiceId}, ${contact.id}, 'legacy-header',
            ${principal.userAccountId}, ${documentArtifactId}, ${documentHash},
            ${JSON.stringify(legacySnapshot)}::jsonb)
        `,
        )

        const legacyRequest = { ...send, communicationId: legacyId }

        assert.strictEqual((yield* restarted.preview(legacyRequest)).communicationId, legacyId)
        assert.instanceOf(
          yield* Effect.flip(restarted.queueSend(legacyRequest)),
          InvoiceCommunicationUnavailable,
        )
        assert.isNull(yield* restarted.getDelivery(legacyRequest))

        const tamperedId = uuidv7()

        const tamperedSnapshot = {
          ...prepared.snapshot,
          intent: {
            ...prepared.snapshot.intent,
            communicationId: tamperedId,
            idempotencyKey: "tampered",
          },
          artifact: { ...prepared.snapshot.artifact, communicationId: tamperedId },
          preparedEmail: {
            ...prepared.snapshot.preparedEmail,
            communicationId: tamperedId,
            html: "changed",
          },
        }

        const tampered = yield* Effect.flip(
          Effect.tryPromise({
            try: () => client`
              insert into communication.invoice_messages
                (id, tenant_id, invoice_id, contact_id, idempotency_key, requested_by,
                 document_artifact_id, document_hash, snapshot)
              values (${tamperedId}, ${tenantId}, ${invoiceId}, ${contact.id}, 'tampered',
                ${principal.userAccountId}, ${documentArtifactId}, ${documentHash},
                ${JSON.stringify(tamperedSnapshot)}::jsonb)
            `,
            catch: (cause) => cause,
          }),
        )

        assert.strictEqual(postgresConstraint(tampered), "invoice_messages_content_check")

        const verifyDeliveryExecution = Effect.gen(function* () {
          const processService = yield* makeProcessService.pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(Database, database),
                Layer.succeed(AuthorizationService, authorization),
                Layer.succeed(MessagingService, partial<MessagingService>()({})),
                Layer.succeed(AccountingService, partial<AccountingService>()({})),
                Layer.succeed(InventoryService, partial<InventoryService>()({})),
                Layer.succeed(SalesService, partial<SalesService>()({})),
              ),
            ),
          )

          const resumeEvidence = yield* makeInvoicePreflightResumeEvidence.pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(Database, database),
                Layer.succeed(AuthorizationService, authorization),
              ),
            ),
          )

          const execution = yield* makeInvoiceDeliveryExecutionService.pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(Database, database),
                Layer.succeed(AuthorizationService, authorization),
                Layer.succeed(ProcessService, processService),
                Layer.succeed(CommunicationAttemptLog, attemptLog),
                Layer.succeed(InvoiceCommunicationEvaluationService, restarted),
                Layer.succeed(InvoicePreflightResumeEvidence, resumeEvidence),
              ),
            ),
          )

          const firstLease = yield* processService.claimJob({
            tenantId,
            workerId: "worker-a",
            jobType: ProcessCommunicationJobTypes.invoiceSend,
          })

          assert.isNotNull(firstLease)

          const first = {
            principal,
            tenantId,
            workerId: "worker-a",
            jobId: firstLease!.jobId,
            leaseToken: firstLease!.leaseToken!,
            leaseGeneration: firstLease!.leaseGeneration,
          }

          assert.instanceOf(
            yield* Effect.flip(execution.start({ ...first, principal: denied })),
            AuthorizationDenied,
          )
          assert.instanceOf(
            yield* Effect.flip(execution.recover({ ...first, principal: denied })),
            AuthorizationDenied,
          )
          assert.instanceOf(
            yield* Effect.flip(execution.recover({ ...first, principal: noBilling })),
            AuthorizationDenied,
          )
          assert.instanceOf(
            yield* Effect.flip(execution.recover({ ...first, principal: noParty })),
            AuthorizationDenied,
          )
          const pending = yield* execution.recover(first)

          assert.strictEqual(pending.status, "queued")
          assert.strictEqual((yield* restarted.getDelivery(send))?.status, "queued")

          const started = yield* execution.start(first)
          assert.strictEqual(started.status, "submit")
          assert.isNotNull(started.delivery.attemptId)

          assert.instanceOf(yield* Effect.flip(execution.recover(first)), CommunicationStateFailure)
          assert.strictEqual((yield* attemptLog.list(tenantId, prepared.communicationId)).length, 0)
          yield* Effect.promise(
            () =>
              client`update process.jobs set lease_until = now() - interval '1 second' where id = ${first.jobId}`,
          )

          const secondLease = yield* processService.claimJob({
            tenantId,
            workerId: "worker-b",
            jobType: ProcessCommunicationJobTypes.invoiceSend,
          })

          assert.isNotNull(secondLease)

          const second = {
            principal,
            tenantId,
            workerId: "worker-b",
            jobId: secondLease!.jobId,
            leaseToken: secondLease!.leaseToken!,
            leaseGeneration: secondLease!.leaseGeneration,
          }

          const failingExecution = yield* makeInvoiceDeliveryExecutionService.pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(Database, database),
                Layer.succeed(AuthorizationService, authorization),
                Layer.succeed(ProcessService, processService),
                Layer.succeed(InvoiceCommunicationEvaluationService, restarted),
                Layer.succeed(InvoicePreflightResumeEvidence, resumeEvidence),
                Layer.succeed(CommunicationAttemptLog, {
                  ...attemptLog,
                  append: () =>
                    Effect.fail(new DatabaseFailure({ operation: "test.append", cause: null })),
                  appendInvoice: () =>
                    Effect.fail(new DatabaseFailure({ operation: "test.append", cause: null })),
                }),
              ),
            ),
          )

          assert.instanceOf(yield* Effect.flip(failingExecution.recover(second)), DatabaseFailure)
          assert.strictEqual((yield* restarted.getDelivery(send))?.status, "sending")
          assert.strictEqual((yield* attemptLog.list(tenantId, prepared.communicationId)).length, 0)

          const reconciled = yield* execution.recover(second)
          assert.strictEqual(reconciled.status, "reconciling")

          yield* Effect.gen(function* () {
            artifactAvailable = false
            const referenceId = uuidv7()

            const report = {
              ...send,
              idempotencyKey: "observation-1",
              observation: "provider_accepted_reported" as const,
              referenceId,
            }

            assert.instanceOf(
              yield* Effect.flip(
                restarted.recordRecoveryObservation({ ...report, principal: noSend }),
              ),
              AuthorizationDenied,
            )
            assert.instanceOf(
              yield* Effect.flip(
                restarted.recordRecoveryObservation({ ...report, principal: noBilling }),
              ),
              AuthorizationDenied,
            )
            assert.instanceOf(
              yield* Effect.flip(
                restarted.recordRecoveryObservation({ ...report, principal: noParty }),
              ),
              AuthorizationDenied,
            )
            assert.instanceOf(
              yield* Effect.flip(
                restarted.recordRecoveryObservation({ ...report, principal: noRead }),
              ),
              AuthorizationDenied,
            )
            assert.instanceOf(
              yield* Effect.flip(
                restarted.recordRecoveryObservation({ ...report, tenantId: foreignTenant }),
              ),
              CommunicationNotFound,
            )
            assert.instanceOf(
              yield* Effect.flip(
                restarted.recordRecoveryObservation({ ...report, referenceId: null }),
              ),
              Schema.SchemaError,
            )

            const pair = yield* Effect.all(
              [
                restarted.recordRecoveryObservation(report),
                restarted.recordRecoveryObservation(report),
              ],
              { concurrency: "unbounded" },
            )

            assert.strictEqual(pair[0]!.observationId, pair[1]!.observationId)
            assert.strictEqual(pair[0]!.attemptId, started.delivery.attemptId)
            assert.strictEqual(pair[0]!.referenceId, referenceId)
            assert.notProperty(pair[0], "sessionId")
            assert.notProperty(pair[0], "idempotencyKey")
            assert.deepStrictEqual(
              yield* restarted.recordRecoveryObservation({
                ...report,
                principal: { ...principal, sessionId: "rotated" },
              }),
              pair[0],
            )
            assert.instanceOf(
              yield* Effect.flip(
                restarted.recordRecoveryObservation({ ...report, referenceId: uuidv7() }),
              ),
              InvoiceRecoveryObservationConflict,
            )

            const secondReport = yield* restarted.recordRecoveryObservation({
              ...report,
              idempotencyKey: "observation-2",
              observation: "inconclusive",
              referenceId: null,
            })

            const afterReportRestart = yield* makeInvoiceCommunicationEvaluationService.pipe(
              Effect.provide(dependencies),
            )

            assert.deepStrictEqual(
              yield* afterReportRestart.recordRecoveryObservation(report),
              pair[0],
            )

            const query = { ...send, cursor: null, limit: 1 }
            const firstPage = yield* afterReportRestart.listRecoveryObservations(query)
            assert.lengthOf(firstPage.observations, 1)

            const secondPage = yield* afterReportRestart.listRecoveryObservations({
              ...query,
              cursor: firstPage.nextCursor,
            })

            assert.lengthOf(secondPage.observations, 1)
            assert.deepStrictEqual(
              new Set([
                firstPage.observations[0]!.observationId,
                secondPage.observations[0]!.observationId,
              ]),
              new Set([pair[0]!.observationId, secondReport.observationId]),
            )
            assert.instanceOf(
              yield* Effect.flip(
                restarted.listRecoveryObservations({ ...query, principal: noBilling }),
              ),
              AuthorizationDenied,
            )
            assert.instanceOf(
              yield* Effect.flip(
                restarted.listRecoveryObservations({ ...query, principal: noParty }),
              ),
              AuthorizationDenied,
            )
            assert.instanceOf(
              yield* Effect.flip(
                restarted.listRecoveryObservations({ ...query, principal: noRead }),
              ),
              AuthorizationDenied,
            )
            assert.lengthOf(
              (yield* restarted.listRecoveryObservations({ ...query, principal: noSend }))
                .observations,
              1,
            )
            assert.instanceOf(
              yield* Effect.flip(
                restarted.listRecoveryObservations({ ...query, tenantId: foreignTenant }),
              ),
              CommunicationNotFound,
            )
            assert.strictEqual((yield* restarted.getDelivery(send))?.status, "reconciling")
            assert.strictEqual((yield* restarted.listAttempts(send))[0]?.status, "unknown")
            assert.isNull(
              yield* processService.claimJob({
                tenantId,
                workerId: "observation-probe",
                jobType: ProcessCommunicationJobTypes.invoiceSend,
              }),
            )

            const [audit] = yield* Effect.promise(
              () => client<{ observer_id: string; session_id: string }[]>`
              select observer_id, session_id from communication.invoice_recovery_observations
              where id = ${pair[0]!.observationId}
            `,
            )

            assert.deepStrictEqual(audit, {
              observer_id: principal.userAccountId,
              session_id: principal.sessionId,
            })

            const changed = yield* Effect.flip(
              Effect.tryPromise({
                try: () =>
                  client`update communication.invoice_recovery_observations set observation = 'inconclusive' where id = ${pair[0]!.observationId}`,
                catch: (cause) => cause,
              }),
            )

            assert.strictEqual(
              postgresConstraint(changed),
              "invoice_recovery_observations_immutable",
            )

            const deleted = yield* Effect.flip(
              Effect.tryPromise({
                try: () =>
                  client`delete from communication.invoice_recovery_observations where id = ${pair[0]!.observationId}`,
                catch: (cause) => cause,
              }),
            )

            assert.strictEqual(
              postgresConstraint(deleted),
              "invoice_recovery_observations_immutable",
            )

            const truncated = yield* Effect.flip(
              Effect.tryPromise({
                try: () => client`truncate table communication.invoice_recovery_observations`,
                catch: (cause) => cause,
              }),
            )

            assert.strictEqual(
              postgresConstraint(truncated),
              "invoice_recovery_observations_immutable",
            )

            const missingReference = yield* Effect.flip(
              Effect.tryPromise({
                try: () => client`insert into communication.invoice_recovery_observations
                (tenant_id, delivery_id, attempt_id, idempotency_key, observer_id, session_id, observation)
                values (${tenantId}, ${reconciled.delivery.deliveryId}, ${started.delivery.attemptId!}, 'missing-ref', 'operator', 'session', 'provider_accepted_reported')`,
                catch: (cause) => cause,
              }),
            )

            assert.strictEqual(
              postgresConstraint(missingReference),
              "invoice_recovery_observations_value_check",
            )

            const invalid = yield* Effect.flip(
              Effect.tryPromise({
                try: () => client`insert into communication.invoice_recovery_observations
                (tenant_id, delivery_id, attempt_id, idempotency_key, observer_id, session_id, observation)
                values (${tenantId}, ${reconciled.delivery.deliveryId}, ${uuidv7()}, 'bad-attempt', 'operator', 'session', 'inconclusive')`,
                catch: (cause) => cause,
              }),
            )

            assert.strictEqual(postgresConstraint(invalid), "invoice_recovery_observations_pending")
            artifactAvailable = true
          })

          yield* Effect.gen(function* () {
            artifactAvailable = false
            assert.strictEqual((yield* restarted.getDelivery(send))?.status, "reconciling")
            const visibleAttempts = yield* restarted.listAttempts(send)
            assert.strictEqual(visibleAttempts[0]?.status, "unknown")
            assert.strictEqual(visibleAttempts[0]?.failureCode, "lease-expired")
            assert.instanceOf(
              yield* Effect.flip(restarted.listAttempts({ ...send, principal: noBilling })),
              AuthorizationDenied,
            )
            assert.instanceOf(
              yield* Effect.flip(restarted.listAttempts({ ...send, principal: noParty })),
              AuthorizationDenied,
            )
            assert.instanceOf(
              yield* Effect.flip(restarted.listAttempts({ ...send, tenantId: foreignTenant })),
              CommunicationNotFound,
            )
            artifactAvailable = true
          })
          const recorded = yield* attemptLog.list(tenantId, prepared.communicationId)
          assert.strictEqual(recorded.length, 1)
          assert.strictEqual(recorded[0]?.status, "unknown")
          assert.strictEqual(recorded[0]?.failureCode, "lease-expired")

          yield* Effect.gen(function* () {
            const legacy = yield* CommunicationService.pipe(
              Effect.provide(
                makeCommunicationTestLayer({ attemptLog }).pipe(Layer.provide(authLayer)),
              ),
            )

            assert.instanceOf(
              yield* Effect.flip(legacy.listAttempts({ ...send, principal: noBilling })),
              CommunicationNotFound,
            )
            const legacyId = uuidv7()
            const { smtpMessageId: _smtpMessageId, ...legacyAttempt } = recorded[0]!

            yield* attemptLog.append({
              ...legacyAttempt,
              attemptId: uuidv7(),
              communicationId: legacyId,
            })
            assert.strictEqual(
              (yield* legacy.listAttempts({
                ...send,
                principal: noBilling,
                communicationId: legacyId,
              }))[0]?.status,
              "unknown",
            )
          })

          const stale = yield* Effect.flip(
            execution.finish({
              ...first,
              receipt: {
                communicationId: prepared.communicationId,
                attemptId: started.delivery.attemptId!,
                providerId: "smtp",
                status: "accepted",
                providerMessageId: "provider-1",
                observedAt: new Date().toISOString(),
              },
            }),
          )

          assert.instanceOf(stale, ProcessJobLeaseLost)
          assert.strictEqual((yield* attemptLog.list(tenantId, prepared.communicationId)).length, 1)

          const alternateContact = yield* contacts.addContact({
            principal,
            tenantId,
            partyId,
            name: "Alternate",
            email: "alternate@example.test",
          })

          const alternatePreview = yield* service.prepare({
            ...input,
            contactId: alternateContact.id,
            idempotencyKey: "alternate",
          })

          const alternateSend = {
            principal,
            tenantId,
            communicationId: alternatePreview.communicationId,
            previewedArtifactId: alternatePreview.snapshot.artifact.artifactId,
          }

          yield* service.queueSend(alternateSend)

          const alternateLease = yield* processService.claimJob({
            tenantId,
            workerId: "worker-c",
            jobType: ProcessCommunicationJobTypes.invoiceSend,
          })

          assert.isNotNull(alternateLease)

          const alternate = {
            principal,
            tenantId,
            workerId: "worker-c",
            jobId: alternateLease!.jobId,
            leaseToken: alternateLease!.leaseToken!,
            leaseGeneration: alternateLease!.leaseGeneration,
          }

          const submission = yield* execution.start(alternate)

          const receipt = {
            communicationId: alternatePreview.communicationId,
            attemptId: submission.delivery.attemptId!,
            providerId: "smtp",
            status: "accepted" as const,
            providerMessageId: "provider-2",
            observedAt: new Date().toISOString(),
          }

          yield* Effect.flip(
            execution.finish({ ...alternate, receipt: { ...receipt, attemptId: uuidv7() } }),
          )
          assert.strictEqual((yield* service.getDelivery(alternateSend))?.status, "sending")
          assert.lengthOf(yield* attemptLog.list(tenantId, alternatePreview.communicationId), 0)
          const finished = yield* execution.finish({ ...alternate, receipt })
          assert.strictEqual(finished.status, "accepted")
          assert.strictEqual((yield* restarted.getDelivery(alternateSend))?.status, "accepted")
          assert.strictEqual(
            (yield* attemptLog.list(tenantId, alternatePreview.communicationId))[0]?.status,
            "accepted",
          )

          yield* Effect.gen(function* () {
            const contact = yield* contacts.addContact({
              principal,
              tenantId,
              partyId,
              name: "Recovery",
              email: "recovery@example.test",
            })

            const preview = yield* service.prepare({
              ...input,
              contactId: contact.id,
              idempotencyKey: "lost-commit",
            })

            const send = {
              principal,
              tenantId,
              communicationId: preview.communicationId,
              previewedArtifactId: preview.snapshot.artifact.artifactId,
            }

            yield* service.queueSend(send)

            const lease = yield* processService.claimJob({
              tenantId,
              workerId: "worker-d",
              jobType: ProcessCommunicationJobTypes.invoiceSend,
            })

            assert.isNotNull(lease)

            const first = {
              principal,
              tenantId,
              workerId: "worker-d",
              jobId: lease!.jobId,
              leaseToken: lease!.leaseToken!,
              leaseGeneration: lease!.leaseGeneration,
            }

            const started = yield* execution.start(first)

            const accepted = {
              communicationId: preview.communicationId,
              attemptId: started.delivery.attemptId!,
              providerId: "smtp",
              status: "accepted" as const,
              providerMessageId: "provider-accepted",
              observedAt: new Date().toISOString(),
            }

            assert.instanceOf(
              yield* Effect.flip(failingExecution.finish({ ...first, receipt: accepted })),
              DatabaseFailure,
            )
            assert.strictEqual((yield* service.getDelivery(send))?.status, "sending")
            assert.lengthOf(yield* attemptLog.list(tenantId, preview.communicationId), 0)
            yield* Effect.promise(
              () =>
                client`update process.jobs set lease_until = now() - interval '1 second' where id = ${first.jobId}`,
            )

            const replacement = yield* processService.claimJob({
              tenantId,
              workerId: "worker-e",
              jobType: ProcessCommunicationJobTypes.invoiceSend,
            })

            assert.isNotNull(replacement)

            const recovered = yield* execution.recover({
              principal,
              tenantId,
              workerId: "worker-e",
              jobId: replacement!.jobId,
              leaseToken: replacement!.leaseToken!,
              leaseGeneration: replacement!.leaseGeneration,
            })

            assert.strictEqual(recovered.status, "reconciling")
            assert.strictEqual(
              (yield* attemptLog.list(tenantId, preview.communicationId))[0]?.status,
              "unknown",
            )
            assert.instanceOf(
              yield* Effect.flip(execution.finish({ ...first, receipt: accepted })),
              ProcessJobLeaseLost,
            )
            assert.isNull(
              yield* processService.claimJob({
                tenantId,
                workerId: "worker-f",
                jobType: ProcessCommunicationJobTypes.invoiceSend,
              }),
            )

            const query = { principal, tenantId, cursor: null, limit: 1 }

            artifactAvailable = false
            const page1 = yield* restarted.listRecovery(query)
            assert.lengthOf(page1.deliveries, 1)
            assert.isNotNull(page1.nextCursor)
            const page2 = yield* restarted.listRecovery({ ...query, cursor: page1.nextCursor })
            assert.lengthOf(page2.deliveries, 1)
            assert.notStrictEqual(page1.deliveries[0]?.deliveryId, page2.deliveries[0]?.deliveryId)
            const page3 = yield* restarted.listRecovery({ ...query, cursor: page2.nextCursor })
            assert.deepStrictEqual(page3, { deliveries: [], nextCursor: null })
            assert.deepStrictEqual(
              yield* restarted.listRecovery({ ...query, tenantId: foreignTenant }),
              { deliveries: [], nextCursor: null },
            )
            assert.instanceOf(
              yield* Effect.flip(restarted.listRecovery({ ...query, principal: noRead })),
              AuthorizationDenied,
            )
            assert.instanceOf(
              yield* Effect.flip(restarted.listRecovery({ ...query, principal: noBilling })),
              AuthorizationDenied,
            )
            assert.instanceOf(
              yield* Effect.flip(restarted.listRecovery({ ...query, principal: noParty })),
              AuthorizationDenied,
            )
            assert.instanceOf(
              yield* Effect.flip(restarted.listRecovery({ ...query, limit: 0 })),
              Schema.SchemaError,
            )
            artifactAvailable = true
          })

          yield* Effect.scoped(
            Effect.gen(function* () {
              const journalEntryId = uuidv7()
              const invoiceLineId = uuidv7()

              yield* Effect.promise(
                () => client`
                insert into party.parties (id, tenant_id, kind, name)
                values (${partyId}, ${tenantId}, 'organization', 'Customer')
              `,
              )
              yield* Effect.promise(
                () => client`
                insert into billing.invoices
                  (id, tenant_id, legal_entity_id, kind, party_id, number, invoice_date,
                   subtotal, tax_total, total, open_amount, journal_entry_id)
                values (${invoiceId}, ${tenantId}, ${fixture.legalEntityId}, 'customer_invoice',
                  ${partyId}, 'INV-001', '2026-11-04', 10, 1, 11, 11,
                  ${journalEntryId})
              `,
              )
              yield* Effect.promise(
                () => client`
                insert into billing.invoice_lines
                  (id, tenant_id, invoice_id, description, quantity, unit_price, net_amount, tax_amount)
                values (${invoiceLineId}, ${tenantId}, ${invoiceId}, 'Item', 1, 10, 10, 1)
              `,
              )

              const party = yield* makePartyService.pipe(
                Effect.provide(
                  Layer.mergeAll(
                    Layer.succeed(Database, database),
                    Layer.succeed(AuthorizationService, authorization),
                  ),
                ),
              )

              const durableContacts = yield* PartyContactService.pipe(
                Effect.provide(
                  PartyContactsLive.pipe(
                    Layer.provide(
                      Layer.mergeAll(
                        Layer.succeed(Database, database),
                        Layer.succeed(AuthorizationService, authorization),
                      ),
                    ),
                  ),
                ),
              )

              const billingDependencies = Layer.mergeAll(
                Layer.succeed(Database, database),
                Layer.succeed(AuthorizationService, authorization),
                Layer.succeed(PartyService, party),
              )

              const storedBilling = yield* makeInvoiceRenderEvaluationService.pipe(
                Effect.provide(Layer.merge(billingDependencies, standardInvoiceForms)),
              )

              const queue = yield* makeInvoiceRenderQueueEvaluationService.pipe(
                Effect.provide(
                  Layer.mergeAll(
                    Layer.succeed(Database, database),
                    Layer.succeed(InvoiceRenderEvaluationService, storedBilling),
                    Layer.succeed(DurableJobEnqueuer, jobs),
                  ),
                ),
              )

              const timeout = yield* Effect.flip(
                makeIsolatedInvoiceEvaluationRenderer(1).render({
                  context: documentContextFromSnapshot(snapshot),
                  ast,
                  request,
                  assets: [],
                }),
              )

              assert.instanceOf(timeout, DocumentRendererFailure)
              assert.strictEqual(timeout.operation, "isolated-timeout")

              const limit = yield* Effect.flip(
                makeIsolatedInvoiceEvaluationRenderer().render({
                  context: documentContextFromSnapshot(snapshot),
                  ast,
                  request: { ...request, pageCount: 10_001 },
                  assets: [],
                }),
              )

              assert.instanceOf(limit, DocumentRenderLimitExceeded)
              assert.strictEqual(limit.limit, "pages")

              const queuedRender = yield* queue.stageAndEnqueue({
                principal,
                tenantId,
                input: { snapshot, ast, request },
              })

              const completion = yield* makeInvoiceRenderCompletionService.pipe(
                Effect.provide(
                  Layer.mergeAll(
                    Layer.succeed(Database, database),
                    Layer.succeed(ProcessService, processService),
                  ),
                ),
              )

              const runRender = (renderer: DocumentRenderer) =>
                runInvoiceEvaluationOnce({
                  principal,
                  tenantId,
                  workerId: "render-evaluation",
                }).pipe(
                  Effect.provide(
                    Layer.mergeAll(
                      Layer.succeed(AuthorizationService, authorization),
                      Layer.succeed(ProcessService, processService),
                      Layer.succeed(InvoiceRenderEvaluationService, storedBilling),
                      Layer.succeed(InvoiceRenderCompletionService, completion),
                      Layer.succeed(InvoiceEvaluationRenderer, renderer),
                    ),
                  ),
                )

              const failedRender = yield* Effect.flip(
                runRender(makeIsolatedInvoiceEvaluationRenderer(1)),
              )

              assert.instanceOf(failedRender, DocumentRendererFailure)
              assert.strictEqual(failedRender.operation, "isolated-timeout")
              assert.isNull(yield* storedBilling.getArtifact({ principal, tenantId, invoiceId }))

              const [failedJob] = yield* Effect.promise(
                () => client<{ status: string; last_error: string }[]>`
                select status, last_error from process.jobs
                where tenant_id = ${tenantId} and id = ${queuedRender.jobId}
              `,
              )

              assert.strictEqual(failedJob?.status, "pending")
              assert.strictEqual(failedJob?.last_error, "invoice_render_evaluation_failed")
              yield* Effect.promise(
                () => client`
                update process.jobs set scheduled_at = now() - interval '1 second'
                where tenant_id = ${tenantId} and id = ${queuedRender.jobId}
              `,
              )

              const rendered = yield* runRender(makeIsolatedInvoiceEvaluationRenderer())

              assert.strictEqual(rendered.status, "completed")

              const reopenedBilling = yield* makeInvoiceRenderEvaluationService.pipe(
                Effect.provide(Layer.merge(billingDependencies, standardInvoiceForms)),
              )

              const storedArtifact = yield* reopenedBilling.getArtifact({
                principal,
                tenantId,
                invoiceId,
              })

              assert.isNotNull(storedArtifact)
              const storedPdf = storedArtifact!.content
              assert.strictEqual(storedArtifact!.contentHash, yield* sha256Hex(storedPdf))

              const reproduced = yield* makeIsolatedInvoiceEvaluationRenderer().render({
                context: documentContextFromSnapshot(snapshot),
                ast,
                request,
                assets: [],
              })

              assert.strictEqual(reproduced.metadata.renderFingerprint, request.renderFingerprint)
              assert.strictEqual(reproduced.metadata.contentHash, storedArtifact!.contentHash)
              assert.deepStrictEqual(reproduced.bytes, storedPdf)

              const invoiceRenderer = makeInvoiceEmailEvaluationRenderer()

              const communicationDependencies = Layer.mergeAll(
                Layer.succeed(Database, database),
                Layer.succeed(DurableJobEnqueuer, jobs),
                Layer.succeed(AuthorizationService, authorization),
                Layer.succeed(PartyContactService, durableContacts),
                Layer.succeed(InvoiceRenderEvaluationService, reopenedBilling),
                Layer.succeed(EmailRenderer, invoiceRenderer),
                Layer.succeed(CommunicationAttemptLog, attemptLog),
                Layer.succeed(CommunicationConfiguration, {
                  sender: { senderId: "billing", address: "issuer@example.test" },
                }),
              )

              const storedCommunication = yield* makeInvoiceCommunicationEvaluationService.pipe(
                Effect.provide(communicationDependencies),
              )

              const reopenedCommunication = yield* makeInvoiceCommunicationEvaluationService.pipe(
                Effect.provide(communicationDependencies),
              )

              const execution = yield* makeInvoiceDeliveryExecutionService.pipe(
                Effect.provide(
                  Layer.mergeAll(
                    Layer.succeed(Database, database),
                    Layer.succeed(AuthorizationService, authorization),
                    Layer.succeed(ProcessService, processService),
                    Layer.succeed(CommunicationAttemptLog, attemptLog),
                    Layer.succeed(InvoiceCommunicationEvaluationService, reopenedCommunication),
                    Layer.succeed(InvoicePreflightResumeEvidence, resumeEvidence),
                  ),
                ),
              )

              const smtp = yield* makeSmtpTestServer

              const transport = yield* makeSmtpInvoiceEvaluationTransport.pipe(
                Effect.provideService(SmtpInvoiceEvaluationConfiguration, {
                  host: "127.0.0.1",
                  port: smtp.port,
                  user: "test",
                  password: Redacted.make("test-only"),
                  timeoutMs: 5000,
                  ca: smtp.certificate,
                }),
              )

              const workerDependencies = Layer.mergeAll(
                Layer.succeed(AuthorizationService, authorization),
                Layer.succeed(ProcessService, processService),
                Layer.succeed(InvoiceCommunicationEvaluationService, storedCommunication),
                Layer.succeed(InvoiceDeliveryExecutionService, execution),
                Layer.succeed(InvoiceRenderEvaluationService, reopenedBilling),
                Layer.succeed(EmailTransport, transport),
              )

              const runWorker = () =>
                runInvoiceCommunicationEvaluationOnce({
                  principal,
                  tenantId,
                  workerId: "smtp-evaluation",
                }).pipe(Effect.provide(workerDependencies))

              const prepareDelivery = Effect.fn("test.prepareSmtpDelivery")(function* (
                email: string,
                idempotencyKey: string,
              ) {
                const contact = yield* durableContacts.addContact({
                  principal,
                  tenantId,
                  partyId,
                  name: "SMTP recipient",
                  email,
                })

                const preview = yield* storedCommunication.prepare({
                  ...input,
                  contactId: contact.id,
                  idempotencyKey,
                })

                assert.strictEqual(preview.documentArtifactId, storedArtifact!.artifactId)
                assert.strictEqual(preview.documentHash, storedArtifact!.contentHash)

                const send = {
                  principal,
                  tenantId,
                  communicationId: preview.communicationId,
                  previewedArtifactId: preview.snapshot.artifact.artifactId,
                }

                yield* storedCommunication.queueSend(send)

                return send
              })

              yield* TestClock.withLive(
                Effect.gen(function* () {
                  const contact = yield* durableContacts.addContact({
                    principal,
                    tenantId,
                    partyId,
                    name: "SMTP recipient",
                    email: "accepted@example.test",
                  })

                  const users = yield* makeUserAccountService.pipe(
                    Effect.provideService(Database, database),
                  )

                  const user = yield* users.create({ email: "invoice-http@example.test" })

                  const realAuthorization = yield* makeAuthorizationService.pipe(
                    Effect.provideService(Database, database),
                  )

                  yield* realAuthorization.addMember({ userAccountId: user.id, tenantId })
                  yield* Effect.forEach(
                    [
                      CommunicationCapabilities.communicationRead,
                      CommunicationCapabilities.communicationSend,
                      BillingCapabilities.documentRead,
                      PartyCapabilities.partyRead,
                    ],
                    (capability) =>
                      realAuthorization.grant({ userAccountId: user.id, tenantId, capability }),
                    { discard: true },
                  )

                  const realAuth = yield* makeAuthService.pipe(
                    Effect.provideService(Database, database),
                    Effect.provideService(UserAccountService, users),
                    Effect.provide(WebCryptoLive),
                  )

                  const session = yield* realAuth.issueSession({
                    userAccountId: user.id,
                    ttlSeconds: 600,
                  })

                  const realBase = Layer.mergeAll(
                    Layer.succeed(Database, database),
                    Layer.succeed(AuthorizationService, realAuthorization),
                  )

                  const realParty = yield* makePartyService.pipe(Effect.provide(realBase))

                  const realContacts = yield* PartyContactService.pipe(
                    Effect.provide(PartyContactsLive.pipe(Layer.provide(realBase))),
                  )

                  const realBilling = yield* makeInvoiceRenderEvaluationService.pipe(
                    Effect.provide(
                      Layer.mergeAll(
                        standardInvoiceForms,
                        realBase,
                        Layer.succeed(PartyService, realParty),
                      ),
                    ),
                  )

                  const realCommunication = yield* makeInvoiceCommunicationEvaluationService.pipe(
                    Effect.provide(
                      Layer.mergeAll(
                        realBase,
                        Layer.succeed(DurableJobEnqueuer, jobs),
                        Layer.succeed(PartyContactService, realContacts),
                        Layer.succeed(InvoiceRenderEvaluationService, realBilling),
                        Layer.succeed(EmailRenderer, invoiceRenderer),
                        Layer.succeed(CommunicationAttemptLog, attemptLog),
                        Layer.succeed(CommunicationConfiguration, {
                          sender: { senderId: "billing", address: "issuer@example.test" },
                        }),
                      ),
                    ),
                  )

                  const realEvidence = yield* makeInvoicePreflightResumeEvidence.pipe(
                    Effect.provide(realBase),
                  )

                  const realExecution = yield* makeInvoiceDeliveryExecutionService.pipe(
                    Effect.provide(
                      Layer.mergeAll(
                        realBase,
                        Layer.succeed(ProcessService, processService),
                        Layer.succeed(CommunicationAttemptLog, attemptLog),
                        Layer.succeed(InvoiceCommunicationEvaluationService, realCommunication),
                        Layer.succeed(InvoicePreflightResumeEvidence, realEvidence),
                      ),
                    ),
                  )

                  const bearer = BearerAuthLive.pipe(
                    Layer.provide(StepUpNotRequired),
                    Layer.provide(SecondFactorNotRequired),
                    Layer.provide(ApplicationRatesUnlimited),
                    Layer.provide(Layer.succeed(AuthService, realAuth)),
                  )

                  const bearerClient = HttpApiMiddleware.layerClient(
                    BearerAuth,
                    ({ request, next }) =>
                      next(HttpClientRequest.bearerToken(request, session.token)),
                  )

                  const communicationHandlers = CommunicationEvaluationHttpHandlers.pipe(
                    Layer.provide(bearer),
                    Layer.provide(
                      Layer.succeed(InvoiceCommunicationEvaluationService, realCommunication),
                    ),
                    Layer.provide(Layer.succeed(InvoiceDeliveryExecutionService, realExecution)),
                  )

                  const communicationClient = yield* HttpApiTest.groups(
                    CommunicationEvaluationHttpApi,
                    ["CommunicationEvaluation"],
                  ).pipe(
                    Effect.provide(Layer.mergeAll(communicationHandlers, bearerClient, bearer)),
                  )

                  const headers = { "x-tenant-id": tenantId }

                  const prepared = yield* communicationClient.CommunicationEvaluation.prepare({
                    headers,
                    payload: { invoiceId, contactId: contact.id, idempotencyKey: "smtp-accepted" },
                  })

                  const communicationId = prepared.body.communicationId

                  const preview = yield* communicationClient.CommunicationEvaluation.preview({
                    headers,
                    params: { id: communicationId },
                  })

                  const pdf = yield* verifyInvoiceArtifactHttp({
                    billing: realBilling,
                    auth: realAuth,
                    token: session.token,
                    tenantId,
                    invoiceId,
                  })

                  assert.strictEqual(preview.body.documentArtifactId, storedArtifact!.artifactId)
                  assert.strictEqual(preview.body.documentHash, storedArtifact!.contentHash)
                  assert.strictEqual(preview.body.subject, "Invoice INV-001")
                  assert.include(preview.body.html, "<h1>Invoice INV-001</h1>")
                  assert.include(
                    preview.body.text,
                    "Please find your invoice from Fixture Trading attached.",
                  )
                  assert.deepStrictEqual(pdf.body, storedPdf)
                  assert.strictEqual(pdf.headers["x-content-sha256"], storedArtifact!.contentHash)

                  const denied = yield* Effect.flip(
                    communicationClient.CommunicationEvaluation.preview({
                      headers: { "x-tenant-id": foreignTenant },
                      params: { id: communicationId },
                    }),
                  )

                  assert.strictEqual(denied._tag, "ApiForbidden")

                  const send = {
                    headers,
                    params: { id: communicationId },
                    payload: { previewedArtifactId: preview.body.previewedArtifactId },
                  }

                  const stale = yield* Effect.flip(
                    communicationClient.CommunicationEvaluation.send({
                      ...send,
                      payload: { previewedArtifactId: uuidv7() },
                    }),
                  )

                  assert.strictEqual(stale._tag, "ApiConflict")
                  yield* realAuthorization.suspendMember({ userAccountId: user.id, tenantId })

                  const suspended = yield* Effect.flip(
                    communicationClient.CommunicationEvaluation.send(send),
                  )

                  assert.strictEqual(suspended._tag, "ApiForbidden")
                  yield* realAuthorization.activateMember({ userAccountId: user.id, tenantId })

                  const beforeSend = yield* communicationClient.CommunicationEvaluation.delivery({
                    headers,
                    params: { id: communicationId },
                  })

                  assert.isNull(beforeSend.body)
                  const queued = yield* communicationClient.CommunicationEvaluation.send(send)
                  const replay = yield* communicationClient.CommunicationEvaluation.send(send)
                  assert.strictEqual(queued.body.deliveryId, replay.body.deliveryId)
                  assert.strictEqual((yield* runWorker()).status, "accepted")
                  const unfolded = smtp.getBody().replace(/=\r?\n/g, "")
                  assert.isTrue(unfolded.includes(preview.body.html))
                  assert.isTrue(unfolded.includes(preview.body.text))

                  const delivery = yield* communicationClient.CommunicationEvaluation.delivery({
                    headers,
                    params: { id: communicationId },
                  })

                  const attempts = yield* communicationClient.CommunicationEvaluation.attempts({
                    headers,
                    params: { id: communicationId },
                  })

                  assert.strictEqual(delivery.body?.status, "accepted")
                  assert.strictEqual(attempts.body[0]?.status, "accepted")
                  yield* realAuth.revoke(session.session.id)

                  const revoked = yield* Effect.flip(
                    communicationClient.CommunicationEvaluation.preview({
                      headers,
                      params: { id: communicationId },
                    }),
                  )

                  assert.strictEqual(revoked._tag, "ApiUnauthorized")
                }).pipe(
                  Effect.provide(
                    Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
                      Layer.provideMerge(FileSystem.layerNoop({})),
                    ),
                  ),
                ),
              )
              assert.include(smtp.commands, "RCPT TO:<accepted@example.test>")
              assert.include(
                smtp.getBody().replace(/\s/g, ""),
                Buffer.from(storedPdf).toString("base64"),
              )

              yield* Effect.gen(function* () {
                const crashServer = yield* makeSmtpTestServer
                const crashSend = yield* prepareDelivery("crash@example.test", "smtp-crash")

                const claimed = yield* processService.claimJob({
                  tenantId,
                  workerId: "crashed-sender",
                  jobType: ProcessCommunicationJobTypes.invoiceSend,
                })

                assert.isNotNull(claimed)

                const lease = {
                  principal,
                  tenantId,
                  jobId: claimed!.jobId,
                  workerId: "crashed-sender",
                  leaseToken: claimed!.leaseToken!,
                  leaseGeneration: claimed!.leaseGeneration,
                }

                const started = yield* execution.start(lease)
                assert.strictEqual(started.status, "submit")
                assert.isString(started.delivery.smtpMessageId)
                assert.strictEqual(
                  (yield* reopenedCommunication.getDelivery(crashSend))?.smtpMessageId,
                  started.delivery.smtpMessageId,
                )
                const preview = yield* storedCommunication.preview(crashSend)

                const accepted = yield* crashInvoiceSmtpSender({
                  port: crashServer.port,
                  certificate: crashServer.certificate,
                  submission: {
                    attemptId: started.delivery.attemptId!,
                    smtpMessageId: started.delivery.smtpMessageId!,
                    message: preview.snapshot.preparedEmail,
                    attachments: [
                      {
                        documentArtifactId: storedArtifact!.artifactId,
                        contentHash: storedArtifact!.contentHash,
                        content: storedPdf,
                      },
                    ],
                  },
                })

                assert.isTrue(accepted)
                assert.include(crashServer.commands, "RCPT TO:<crash@example.test>")
                assert.include(
                  crashServer.getBody().replace(/\s/g, ""),
                  Buffer.from(storedPdf).toString("base64"),
                )
                assert.strictEqual(
                  (yield* reopenedCommunication.getDelivery(crashSend))?.status,
                  "sending",
                )
                yield* Effect.promise(
                  () =>
                    client`update process.jobs set lease_until = now() - interval '1 second' where tenant_id = ${tenantId} and id = ${claimed!.jobId}`,
                )
                const commandsBeforeRecovery = crashServer.commands.length
                const otherCommandsBeforeRecovery = smtp.commands.length
                assert.strictEqual((yield* runWorker()).status, "reconciling")
                assert.strictEqual(
                  (yield* reopenedCommunication.getDelivery(crashSend))?.status,
                  "reconciling",
                )
                const [crashAttempt] = yield* reopenedCommunication.listAttempts(crashSend)

                assert.strictEqual(crashAttempt?.status, "unknown")
                assert.strictEqual(crashAttempt?.attemptId, started.delivery.attemptId)
                assert.strictEqual(crashAttempt?.smtpMessageId, started.delivery.smtpMessageId)
                assert.include(crashServer.getBody(), `Message-ID: ${crashAttempt?.smtpMessageId}`)
                assert.strictEqual((yield* runWorker()).status, "idle")
                assert.strictEqual(crashServer.commands.length, commandsBeforeRecovery)
                assert.strictEqual(smtp.commands.length, otherCommandsBeforeRecovery)
              })

              yield* Effect.gen(function* () {
                const crashServer = yield* makeSmtpTestServer

                const crashSend = yield* prepareDelivery(
                  "worker-crash@example.test",
                  "worker-crash",
                )

                const delivery = yield* reopenedCommunication.getDelivery(crashSend)
                assert.isNotNull(delivery)
                const restoredPreview = yield* reopenedCommunication.preview(crashSend)

                const users = yield* makeUserAccountService.pipe(
                  Effect.provideService(Database, database),
                )

                const workerUser = yield* users.create({ email: "invoice-worker@example.test" })

                const workerPrincipal = {
                  userAccountId: workerUser.id,
                  sessionId: "worker-session",
                }

                const durableAuthorization = yield* makeAuthorizationService.pipe(
                  Effect.provideService(Database, database),
                )

                yield* durableAuthorization.addMember({ userAccountId: workerUser.id, tenantId })
                yield* Effect.forEach(
                  [
                    CommunicationCapabilities.communicationRead,
                    CommunicationCapabilities.communicationSend,
                    BillingCapabilities.documentRead,
                    PartyCapabilities.partyRead,
                  ],
                  (capability) =>
                    durableAuthorization.grant({
                      userAccountId: workerUser.id,
                      tenantId,
                      capability,
                    }),
                  { discard: true },
                )

                const childInput = {
                  databaseUrl: temporaryDatabaseUrl,
                  tenantId,
                  principal: workerPrincipal,
                  partyId,
                  contactId: restoredPreview.contactId,
                  port: crashServer.port,
                  certificate: crashServer.certificate,
                }

                const killed = yield* runInvoiceWorkerChild({ ...childInput, mode: "crash" })
                assert.strictEqual(killed.status, "accepted")
                assert.include(crashServer.commands, "RCPT TO:<worker-crash@example.test>")
                assert.strictEqual(
                  (yield* reopenedCommunication.getDelivery(crashSend))?.status,
                  "sending",
                )
                yield* Effect.promise(
                  () =>
                    client`update process.jobs set lease_until = now() - interval '1 second' where tenant_id = ${tenantId} and id = ${delivery!.jobId}`,
                )
                const beforeRecovery = crashServer.commands.length
                yield* durableAuthorization.suspendMember({
                  userAccountId: workerUser.id,
                  tenantId,
                })
                assert.instanceOf(
                  yield* Effect.flip(
                    durableAuthorization.authorize({
                      principal: workerPrincipal,
                      tenantId,
                      capability: CommunicationCapabilities.communicationSend,
                    }),
                  ),
                  AuthorizationDenied,
                )

                const deniedRecovery = yield* runInvoiceWorkerChild({
                  ...childInput,
                  mode: "recover",
                })

                assert.strictEqual(deniedRecovery.status, "authorization-denied")
                assert.strictEqual(
                  (yield* reopenedCommunication.getDelivery(crashSend))?.status,
                  "sending",
                )
                assert.strictEqual(crashServer.commands.length, beforeRecovery)
                yield* durableAuthorization.activateMember({
                  userAccountId: workerUser.id,
                  tenantId,
                })
                const recovered = yield* runInvoiceWorkerChild({ ...childInput, mode: "recover" })
                assert.strictEqual(recovered.status, "reconciling")
                assert.strictEqual(recovered.exitCode, 0)
                assert.strictEqual(
                  (yield* reopenedCommunication.getDelivery(crashSend))?.status,
                  "reconciling",
                )
                assert.strictEqual(
                  (yield* reopenedCommunication.listAttempts(crashSend))[0]?.status,
                  "unknown",
                )
                assert.strictEqual(crashServer.commands.length, beforeRecovery)
              })

              const exercisePreflightRetry = Effect.fn("test.exercisePreflightRetry")(function* () {
                const missingBilling = partial<InvoiceRenderEvaluationService>()({
                  ...reopenedBilling,
                  getArtifact: () => Effect.succeed(null),
                })

                const preflightDependencies = Layer.mergeAll(
                  Layer.succeed(AuthorizationService, authorization),
                  Layer.succeed(ProcessService, processService),
                  Layer.succeed(InvoiceCommunicationEvaluationService, storedCommunication),
                  Layer.succeed(InvoiceDeliveryExecutionService, execution),
                  Layer.succeed(InvoiceRenderEvaluationService, missingBilling),
                  Layer.succeed(EmailTransport, transport),
                )

                const runPreflightFailure = () =>
                  runInvoiceCommunicationEvaluationOnce({
                    principal,
                    tenantId,
                    workerId: "smtp-preflight-evaluation",
                  }).pipe(Effect.provide(preflightDependencies))

                const retrySend = yield* prepareDelivery("retry@example.test", "preflight-retry")
                const retryJob = (yield* reopenedCommunication.getDelivery(retrySend))!.jobId
                const beforeRetry = smtp.commands.length
                assert.instanceOf(
                  yield* Effect.flip(runPreflightFailure()),
                  InvoiceCommunicationJobInvalid,
                )
                assert.strictEqual(smtp.commands.length, beforeRetry)
                yield* Effect.promise(
                  () => client`
                  update process.jobs set scheduled_at = now() - interval '1 second'
                  where tenant_id = ${tenantId} and id = ${retryJob}
                `,
                )
                assert.strictEqual((yield* runWorker()).status, "accepted")
                assert.strictEqual(
                  (yield* reopenedCommunication.getDelivery(retrySend))?.status,
                  "accepted",
                )
                assert.lengthOf(yield* reopenedCommunication.listAttempts(retrySend), 1)

                const preflightSend = yield* prepareDelivery("preflight@example.test", "preflight")

                const preflightJob = (yield* reopenedCommunication.getDelivery(preflightSend))!
                  .jobId

                const beforePreflight = smtp.commands.length

                for (let attempt = 1; attempt <= ProcessJobMaxAttempts; attempt += 1) {
                  assert.instanceOf(
                    yield* Effect.flip(runPreflightFailure()),
                    InvoiceCommunicationJobInvalid,
                  )

                  const [job] = yield* Effect.promise(
                    () => client<{ status: string; last_error: string; attempts: number }[]>`
                    select status, last_error, attempts from process.jobs
                    where tenant_id = ${tenantId} and id = ${preflightJob}
                  `,
                  )

                  assert.isDefined(job)
                  assert.strictEqual(job!.attempts, attempt)
                  assert.strictEqual(job!.last_error, "invoice_communication_preflight_failed")
                  assert.strictEqual(
                    job!.status,
                    attempt === ProcessJobMaxAttempts ? "manual_recovery" : "pending",
                  )

                  if (attempt < ProcessJobMaxAttempts)
                    yield* Effect.promise(
                      () => client`
                      update process.jobs set scheduled_at = now() - interval '1 second'
                      where tenant_id = ${tenantId} and id = ${preflightJob}
                    `,
                    )
                }

                assert.strictEqual(smtp.commands.length, beforePreflight)
                assert.strictEqual(
                  (yield* reopenedCommunication.getDelivery(preflightSend))?.status,
                  "queued",
                )
                assert.lengthOf(yield* reopenedCommunication.listAttempts(preflightSend), 0)

                const exerciseResume = Effect.fn("test.exercisePreflightResume")(function* () {
                  const progress = yield* execution.getProgress(preflightSend)
                  assert.isNotNull(progress)
                  assert.strictEqual(progress!.delivery.status, "queued")
                  assert.strictEqual(progress!.jobStatus, "manual_recovery")
                  assert.instanceOf(
                    yield* Effect.flip(
                      execution.getProgress({ ...preflightSend, principal: noRead }),
                    ),
                    AuthorizationDenied,
                  )

                  const summary = yield* processService.getJobSummary({
                    tenantId,
                    jobId: preflightJob,
                  })

                  assert.notProperty(summary!, "leaseToken")
                  assert.notProperty(summary!, "payload")
                  assert.isNull(
                    yield* processService.getJobSummary({
                      tenantId: foreignTenant,
                      jobId: preflightJob,
                    }),
                  )

                  const resume = {
                    ...preflightSend,
                    jobGeneration: progress!.jobGeneration,
                    idempotencyKey: "resume-preflight",
                    reason: "Artifact availability restored",
                  }

                  const directResume = {
                    principal,
                    tenantId,
                    jobId: preflightJob,
                    leaseGeneration: resume.jobGeneration,
                    resumeId: uuidv7(),
                  }

                  assert.instanceOf(
                    yield* Effect.flip(
                      database.withTransaction(
                        processService
                          .resumeInvoicePreflight(directResume)
                          .pipe(
                            Effect.provideService(InvoicePreflightResumeEvidence, resumeEvidence),
                          ),
                        "test.resume_without_evidence",
                      ),
                    ),
                    ProcessJobNotRecoverable,
                  )
                  assert.instanceOf(
                    yield* Effect.flip(
                      database.withTransaction(
                        processService
                          .resumeInvoicePreflight({ ...directResume, principal: processOnly })
                          .pipe(
                            Effect.provideService(InvoicePreflightResumeEvidence, resumeEvidence),
                          ),
                        "test.resume_without_owner_authorization",
                      ),
                    ),
                    AuthorizationDenied,
                  )
                  assert.instanceOf(
                    yield* Effect.flip(
                      processService.lockInvoicePreflightRecovery({
                        principal,
                        tenantId,
                        jobId: preflightJob,
                        leaseGeneration: resume.jobGeneration,
                      }),
                    ),
                    ProcessJobTransactionRequired,
                  )

                  const unauthorizedTransition = yield* Effect.flip(
                    Effect.tryPromise({
                      try: () =>
                        client`update process.jobs set status = 'pending' where tenant_id = ${tenantId} and id = ${preflightJob}`,
                      catch: (cause) => cause,
                    }),
                  )

                  assert.strictEqual(
                    postgresConstraint(unauthorizedTransition),
                    "process_jobs_state_transition_check",
                  )
                  assert.instanceOf(
                    yield* Effect.flip(execution.resumePreflight({ ...resume, principal: noSend })),
                    AuthorizationDenied,
                  )
                  assert.instanceOf(
                    yield* Effect.flip(
                      execution.resumePreflight({ ...resume, principal: noBilling }),
                    ),
                    AuthorizationDenied,
                  )
                  assert.instanceOf(
                    yield* Effect.flip(
                      execution.resumePreflight({ ...resume, principal: noProcess }),
                    ),
                    AuthorizationDenied,
                  )
                  assert.instanceOf(
                    yield* Effect.flip(
                      execution.resumePreflight({ ...resume, tenantId: foreignTenant }),
                    ),
                    CommunicationNotFound,
                  )
                  assert.instanceOf(
                    yield* Effect.flip(
                      execution.resumePreflight({ ...resume, jobGeneration: "1" }),
                    ),
                    CommunicationStateFailure,
                  )

                  const failingProcess = partial<ProcessService>()({
                    ...processService,
                    resumeInvoicePreflight: (
                      input: Parameters<ProcessService["resumeInvoicePreflight"]>[0],
                    ) =>
                      processService
                        .resumeInvoicePreflight(input)
                        .pipe(
                          Effect.andThen(
                            Effect.fail(
                              new DatabaseFailure({ operation: "test.resume", cause: null }),
                            ),
                          ),
                        ),
                  })

                  const failingResume = yield* makeInvoiceDeliveryExecutionService.pipe(
                    Effect.provide(
                      Layer.mergeAll(
                        Layer.succeed(Database, database),
                        Layer.succeed(AuthorizationService, authorization),
                        Layer.succeed(ProcessService, failingProcess),
                        Layer.succeed(CommunicationAttemptLog, attemptLog),
                        Layer.succeed(InvoiceCommunicationEvaluationService, reopenedCommunication),
                        Layer.succeed(InvoicePreflightResumeEvidence, resumeEvidence),
                      ),
                    ),
                  )

                  assert.instanceOf(
                    yield* Effect.flip(failingResume.resumePreflight(resume)),
                    DatabaseFailure,
                  )

                  const [rolledBack] = yield* Effect.promise(
                    () =>
                      client<
                        { count: number }[]
                      >`select count(*)::int as count from communication.invoice_preflight_resumes where tenant_id = ${tenantId} and idempotency_key = ${resume.idempotencyKey}`,
                  )

                  assert.strictEqual(rolledBack?.count, 0)

                  const [processRollback] = yield* Effect.promise(
                    () =>
                      client<
                        { count: number }[]
                      >`select count(*)::int as count from process.invoice_preflight_job_resumes where tenant_id = ${tenantId} and job_id = ${preflightJob}`,
                  )

                  assert.strictEqual(processRollback?.count, 0)
                  assert.strictEqual(
                    (yield* execution.getProgress(preflightSend))?.jobStatus,
                    "manual_recovery",
                  )

                  const pair = yield* Effect.all(
                    [execution.resumePreflight(resume), execution.resumePreflight(resume)],
                    { concurrency: "unbounded" },
                  )

                  assert.deepStrictEqual(pair[0], pair[1])
                  assert.strictEqual(
                    (yield* execution.getProgress(preflightSend))?.jobStatus,
                    "pending",
                  )
                  assert.instanceOf(
                    yield* Effect.flip(
                      execution.resumePreflight({ ...resume, idempotencyKey: "another-resume" }),
                    ),
                    CommunicationStateFailure,
                  )
                  assert.instanceOf(
                    yield* Effect.flip(execution.resumePreflight({ ...resume, reason: "changed" })),
                    CommunicationStateFailure,
                  )
                  assert.strictEqual((yield* runWorker()).status, "accepted")
                  assert.deepStrictEqual(yield* execution.resumePreflight(resume), pair[0])
                  assert.lengthOf(yield* reopenedCommunication.listAttempts(preflightSend), 1)

                  const immutable = yield* Effect.flip(
                    Effect.tryPromise({
                      try: () =>
                        client`delete from communication.invoice_preflight_resumes where id = ${pair[0]!.resumeId}`,
                      catch: (cause) => cause,
                    }),
                  )

                  assert.strictEqual(
                    postgresConstraint(immutable),
                    "invoice_preflight_resumes_immutable",
                  )

                  const processImmutable = yield* Effect.flip(
                    Effect.tryPromise({
                      try: () =>
                        client`delete from process.invoice_preflight_job_resumes where tenant_id = ${tenantId} and job_id = ${preflightJob}`,
                      catch: (cause) => cause,
                    }),
                  )

                  assert.strictEqual(
                    postgresConstraint(processImmutable),
                    "invoice_preflight_job_resumes_immutable",
                  )
                })

                yield* exerciseResume()
              })

              yield* exercisePreflightRetry()

              smtp.setMode("lost")
              const uncertainSend = yield* prepareDelivery("uncertain@example.test", "smtp-lost")
              assert.strictEqual((yield* runWorker()).status, "reconciling")
              assert.strictEqual(
                (yield* reopenedCommunication.getDelivery(uncertainSend))?.status,
                "reconciling",
              )
              assert.strictEqual(
                (yield* reopenedCommunication.listAttempts(uncertainSend))[0]?.status,
                "unknown",
              )
              const uncertainProgress = yield* execution.getProgress(uncertainSend)
              assert.isNotNull(uncertainProgress)
              assert.instanceOf(
                yield* Effect.flip(
                  execution.resumePreflight({
                    ...uncertainSend,
                    jobGeneration: uncertainProgress!.jobGeneration,
                    idempotencyKey: "reject-unknown-resume",
                    reason: "Not safe to retry",
                  }),
                ),
                CommunicationStateFailure,
              )
              assert.include(smtp.commands, "RCPT TO:<uncertain@example.test>")
              const commandCount = smtp.commands.length

              assert.strictEqual((yield* runWorker()).status, "idle")
              assert.strictEqual(smtp.commands.length, commandCount)

              const timeoutSmtp = yield* makeSmtpTestServer
              timeoutSmtp.setMode("stall")

              const timeoutTransport = yield* makeSmtpInvoiceEvaluationTransport.pipe(
                Effect.provideService(SmtpInvoiceEvaluationConfiguration, {
                  host: "127.0.0.1",
                  port: timeoutSmtp.port,
                  user: "test",
                  password: Redacted.make("test-only"),
                  timeoutMs: 1000,
                  ca: timeoutSmtp.certificate,
                }),
              )

              const timeoutSend = yield* prepareDelivery("timeout@example.test", "smtp-timeout")

              const timeoutDependencies = Layer.mergeAll(
                Layer.succeed(AuthorizationService, authorization),
                Layer.succeed(ProcessService, processService),
                Layer.succeed(InvoiceCommunicationEvaluationService, storedCommunication),
                Layer.succeed(InvoiceDeliveryExecutionService, execution),
                Layer.succeed(InvoiceRenderEvaluationService, reopenedBilling),
                Layer.succeed(EmailTransport, timeoutTransport),
              )

              const runTimeoutWorker = () =>
                runInvoiceCommunicationEvaluationOnce({
                  principal,
                  tenantId,
                  workerId: "smtp-timeout-evaluation",
                }).pipe(Effect.provide(timeoutDependencies))

              assert.strictEqual((yield* runTimeoutWorker()).status, "reconciling")
              yield* timeoutSmtp.waitForMessage.pipe(Effect.timeout("5 seconds"))
              yield* timeoutSmtp.waitForDisconnect.pipe(Effect.timeout("5 seconds"))
              assert.strictEqual(
                (yield* reopenedCommunication.getDelivery(timeoutSend))?.status,
                "reconciling",
              )
              assert.strictEqual(
                (yield* reopenedCommunication.listAttempts(timeoutSend))[0]?.status,
                "unknown",
              )
              const timeoutCommands = timeoutSmtp.commands.length
              assert.strictEqual((yield* runTimeoutWorker()).status, "idle")
              assert.strictEqual(timeoutSmtp.commands.length, timeoutCommands)

              yield* Effect.gen(function* () {
                const stalledSmtp = yield* makeSmtpTestServer

                stalledSmtp.setMode("stall")

                const stalledTransport = yield* makeSmtpInvoiceEvaluationTransport.pipe(
                  Effect.provideService(SmtpInvoiceEvaluationConfiguration, {
                    host: "127.0.0.1",
                    port: stalledSmtp.port,
                    user: "test",
                    password: Redacted.make("test-only"),
                    timeoutMs: 60_000,
                    ca: stalledSmtp.certificate,
                  }),
                )

                const stalledDependencies = Layer.mergeAll(
                  Layer.succeed(AuthorizationService, authorization),
                  Layer.succeed(ProcessService, processService),
                  Layer.succeed(InvoiceCommunicationEvaluationService, storedCommunication),
                  Layer.succeed(InvoiceDeliveryExecutionService, execution),
                  Layer.succeed(InvoiceRenderEvaluationService, reopenedBilling),
                  Layer.succeed(EmailTransport, stalledTransport),
                )

                const runStalledWorker = (workerId: string) =>
                  runInvoiceCommunicationEvaluationOnce({ principal, tenantId, workerId }).pipe(
                    Effect.provide(stalledDependencies),
                  )

                const staleSend = yield* prepareDelivery("stale@example.test", "smtp-active-lease")
                const oldWorker = yield* runStalledWorker("old-smtp-worker").pipe(Effect.forkChild)

                yield* stalledSmtp.waitForMessage
                const active = yield* reopenedCommunication.getDelivery(staleSend)

                assert.strictEqual(active?.status, "sending")
                assert.include(stalledSmtp.commands, "RCPT TO:<stale@example.test>")
                const beforeReclaim = stalledSmtp.commands.length

                yield* Effect.promise(
                  () => client`
                update process.jobs set lease_until = now() - interval '1 second'
                where tenant_id = ${tenantId} and id = ${active!.jobId}
              `,
                )

                assert.strictEqual(
                  (yield* runStalledWorker("replacement-smtp-worker")).status,
                  "reconciling",
                )
                assert.strictEqual(stalledSmtp.commands.length, beforeReclaim)
                assert.strictEqual(
                  (yield* reopenedCommunication.listAttempts(staleSend))[0]?.status,
                  "unknown",
                )

                stalledSmtp.acceptPending()
                assert.instanceOf(yield* Effect.flip(Fiber.join(oldWorker)), ProcessJobLeaseLost)
                assert.strictEqual(
                  (yield* reopenedCommunication.getDelivery(staleSend))?.status,
                  "reconciling",
                )
                assert.lengthOf(yield* reopenedCommunication.listAttempts(staleSend), 1)

                const replay = yield* storedCommunication.queueSend(staleSend)

                assert.strictEqual(replay.deliveryId, active?.deliveryId)
                assert.strictEqual(replay.status, "reconciling")
                assert.strictEqual((yield* runStalledWorker("third-smtp-worker")).status, "idle")
                assert.strictEqual(
                  stalledSmtp.commands.filter((line) => line.startsWith("RCPT TO:")).length,
                  1,
                )
              })

              yield* Effect.gen(function* () {
                const smtp = yield* makeSmtpTestServer
                smtp.setMode("stall")

                const transport = yield* makeSmtpInvoiceEvaluationTransport.pipe(
                  Effect.provideService(SmtpInvoiceEvaluationConfiguration, {
                    host: "127.0.0.1",
                    port: smtp.port,
                    user: "test",
                    password: Redacted.make("test-only"),
                    timeoutMs: 120_000,
                    ca: smtp.certificate,
                  }),
                )

                const workerDependencies = Layer.mergeAll(
                  Layer.succeed(AuthorizationService, authorization),
                  Layer.succeed(ProcessService, processService),
                  Layer.succeed(InvoiceCommunicationEvaluationService, storedCommunication),
                  Layer.succeed(InvoiceDeliveryExecutionService, execution),
                  Layer.succeed(InvoiceRenderEvaluationService, reopenedBilling),
                  Layer.succeed(EmailTransport, transport),
                )

                const runWorker = (workerId: string) =>
                  runInvoiceCommunicationEvaluationOnce({ principal, tenantId, workerId }).pipe(
                    Effect.provide(workerDependencies),
                  )

                const request = yield* prepareDelivery(
                  "heartbeat@example.test",
                  "smtp-heartbeat-lost",
                )

                const sending = yield* runWorker("heartbeat-old").pipe(Effect.forkChild)
                yield* TestClock.withLive(smtp.waitForMessage.pipe(Effect.timeout("10 seconds")))
                const active = yield* reopenedCommunication.getDelivery(request)
                assert.strictEqual(active?.status, "sending")
                yield* Effect.promise(
                  () => client`
                    update process.jobs set lease_until = now() - interval '1 second'
                    where tenant_id = ${tenantId} and id = ${active!.jobId}
                  `,
                )
                yield* TestClock.adjust("1 minute")
                assert.instanceOf(yield* Effect.flip(Fiber.join(sending)), ProcessJobLeaseLost)
                yield* TestClock.withLive(smtp.waitForDisconnect.pipe(Effect.timeout("10 seconds")))
                assert.strictEqual((yield* runWorker("heartbeat-recovery")).status, "reconciling")
                assert.strictEqual(
                  (yield* reopenedCommunication.listAttempts(request))[0]?.status,
                  "unknown",
                )
                assert.strictEqual(
                  smtp.commands.filter((line) => line.startsWith("RCPT TO:")).length,
                  1,
                )
              })
            }),
          )
        })

        yield* verifyDeliveryExecution
      }),
    ),
  { timeout: 120_000 },
)
