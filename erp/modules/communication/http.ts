import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  DeliveryAttempt,
  RecipientMailbox,
  SenderIdentity,
} from "../../../framework/foundation/mod.ts"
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
  EmailKind,
  EmailPreference,
  EmailPreferenceService,
  EmailRequirement,
  EmailSending,
  EmailSendingInactive,
  EmailSeverity,
  EscalationEmail,
  EscalationEmailService,
  EscalationEmailStatus,
  EscalationResolution,
  EscalationResolutionKind,
  InvoiceCommunicationEvaluationService,
  InvoiceCommunicationPreview,
  InvoiceDelivery,
  InvoiceDeliveryExecutionService,
  InvoiceRecoveryObservation,
  InvoiceRecoveryObservationKind,
  ListInvoiceRecoveryInput,
  PrepareInvoiceCommunicationInput,
  PurchaseOrderEmail,
  PurchaseOrderEmailPreview,
  HoldRemindersInput,
  PurchaseOrderEmailService,
  ReminderHold,
  BrokenPromise,
  PaymentPromiseService,
  ReminderPolicy,
  SetReminderPolicyPayload,
  ReminderProposal,
  ReminderRun,
  ReminderRunSummary,
  ReminderService,
  SendPurchaseOrderEmailInput,
  StartReminderRunInput,
  RecordInvoiceRecoveryObservationInput,
  ResumeInvoicePreflightInput,
} from "./mod.ts"
import { ProcessJobStatus, ProcessJobSummary } from "../process/mod.ts"

const Preview = Schema.Struct({
  communicationId: Uuid,
  invoiceId: Uuid,
  documentArtifactId: Uuid,
  documentHash: InvoiceCommunicationPreview.fields.documentHash,
  previewedArtifactId: Uuid,
  sender: SenderIdentity,
  to: Schema.Array(RecipientMailbox),
  subject: Schema.String,
  html: Schema.String,
  text: Schema.String,
})

const Delivery = Schema.Struct({
  deliveryId: Uuid,
  communicationId: Uuid,
  status: InvoiceDelivery.fields.status,
  smtpMessageId: InvoiceDelivery.fields.smtpMessageId,
})

const Attempt = Schema.Struct({
  attemptId: Uuid,
  smtpMessageId: InvoiceDelivery.fields.smtpMessageId,
  status: DeliveryAttempt.fields.status,
  startedAt: DeliveryAttempt.fields.startedAt,
  completedAt: DeliveryAttempt.fields.completedAt,
  failureCode: DeliveryAttempt.fields.failureCode,
})

const RecoveryPage = Schema.Struct({
  deliveries: Schema.Array(Delivery),
  nextCursor: Schema.NullOr(Uuid),
})

const Observation = Schema.Struct({
  observationId: Uuid,
  deliveryId: Uuid,
  attemptId: Uuid,
  observerId: InvoiceRecoveryObservation.fields.observerId,
  observation: InvoiceRecoveryObservationKind,
  referenceId: Schema.NullOr(Uuid),
  createdAt: InvoiceRecoveryObservation.fields.createdAt,
})

const ObservationsPage = Schema.Struct({
  observations: Schema.Array(Observation),
  nextCursor: Schema.NullOr(Uuid),
})

const pageQuery = {
  cursor: Schema.optionalKey(Uuid),
  limit: Schema.optionalKey(
    Schema.NumberFromString.pipe(
      Schema.check(Schema.isInt()),
      Schema.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
    ),
  ),
}

const noStore = { "cache-control": Schema.Literal("no-store") }
const NoStorePreview = HttpApiSchema.WithHeaders(Preview, noStore)

const NoStoreDelivery = HttpApiSchema.WithHeaders(
  Schema.NullOr(
    Schema.Struct({
      ...Delivery.fields,
      jobStatus: ProcessJobStatus,
      jobGeneration: ProcessJobSummary.fields.leaseGeneration,
    }),
  ),
  noStore,
)

const NoStoreAttempts = HttpApiSchema.WithHeaders(Schema.Array(Attempt), noStore)

const EscalationView = Schema.Struct({
  communicationId: Uuid,
  situationId: Uuid,
  escalationLevel: EscalationEmail.fields.escalationLevel,
  recipientId: EscalationEmail.fields.recipientId,
  status: EscalationEmailStatus,
  reason: EscalationEmail.fields.reason,
  escalatedAt: EscalationEmail.fields.escalatedAt,
  attempts: Schema.Array(Attempt),
  resolution: EscalationEmail.fields.resolution,
})

const PurchaseOrderEmailView = Schema.Struct({
  emailId: Uuid,
  contactId: Uuid,
  to: PurchaseOrderEmail.fields.to,
  subject: PurchaseOrderEmail.fields.subject,
  status: PurchaseOrderEmail.fields.status,
  reason: PurchaseOrderEmail.fields.reason,
  resend: PurchaseOrderEmail.fields.resend,
  requestedBy: PurchaseOrderEmail.fields.requestedBy,
  requestedAt: PurchaseOrderEmail.fields.requestedAt,
  attempts: Schema.Array(Attempt),
})

/**
 * What became of situation escalation e-mails, with an operator's decision on those that failed, and
 * the e-mails of a purchase order, and payment reminders. Sending an order or starting a run answers
 * `service_unavailable` until the deployment sends e-mail (ADR-0204).
 */
export const CommunicationHttpGroup = HttpApiGroup.make("Communication").add(
  HttpApiEndpoint.get("proposeReminders", "/communication/reminders/proposal", {
    query: { legalEntityId: Uuid },
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(ReminderProposal, noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listReminderRuns", "/communication/reminder-runs", {
    query: { legalEntityId: Uuid, ...pageQuery },
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(Schema.Array(ReminderRunSummary), noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("startReminderRun", "/communication/reminder-runs", {
    payload: Schema.Struct({
      legalEntityId: Uuid,
      runId: Uuid,
      messages: StartReminderRunInput.fields.messages,
    }),
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(ReminderRun, noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("withdrawReminderRun", "/communication/reminder-runs/:id/withdraw", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(ReminderRun, noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getReminderRun", "/communication/reminder-runs/:id", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(ReminderRun, noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("getReminderPolicy", "/communication/reminder-policy", {
    query: { legalEntityId: Uuid },
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(ReminderPolicy, noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setReminderPolicy", "/communication/reminder-policy", {
    payload: SetReminderPolicyPayload,
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(ReminderPolicy, noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listReminderHolds", "/communication/reminder-holds", {
    query: { legalEntityId: Uuid },
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(Schema.Array(ReminderHold), noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listBrokenPromises", "/communication/broken-promises", {
    query: { legalEntityId: Uuid, asOf: CalendarDate },
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(Schema.Array(BrokenPromise), noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("holdReminders", "/communication/reminder-holds", {
    payload: Schema.Struct({
      legalEntityId: Uuid,
      partyId: Uuid,
      invoiceId: HoldRemindersInput.fields.invoiceId,
      kind: HoldRemindersInput.fields.kind,
      until: HoldRemindersInput.fields.until,
      reason: HoldRemindersInput.fields.reason,
    }),
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(ReminderHold, noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("releaseReminderHold", "/communication/reminder-holds/:id/release", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(ReminderHold, noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listMyEmailPreferences", "/communication/my-email-preferences", {
    headers: TenantHeaders,
    success: Schema.Array(EmailPreference),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setMyEmailPreference", "/communication/my-email-preferences", {
    headers: TenantHeaders,
    payload: Schema.Struct({ kind: EmailKind, wanted: Schema.Boolean }),
    success: Schema.Array(EmailPreference),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.put("setEmailRequirement", "/communication/email-requirements", {
    headers: TenantHeaders,
    payload: Schema.Struct({ kind: EmailKind, requiredFrom: Schema.NullOr(EmailSeverity) }),
    success: EmailRequirement,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get(
    "previewPurchaseOrderEmail",
    "/communication/purchase-orders/:id/email-preview",
    {
      params: { id: Uuid },
      headers: TenantHeaders,
      query: { contactId: Uuid },
      success: HttpApiSchema.WithHeaders(PurchaseOrderEmailPreview, noStore),
      error: ApiErrors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.post("sendPurchaseOrderEmail", "/communication/purchase-orders/:id/emails", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      emailId: Uuid,
      contactId: Uuid,
      previewedContentHash: SendPurchaseOrderEmailInput.fields.previewedContentHash,
      resend: SendPurchaseOrderEmailInput.fields.resend,
    }),
    success: HttpApiSchema.WithHeaders(PurchaseOrderEmailView, noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listPurchaseOrderEmails", "/communication/purchase-orders/:id/emails", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: HttpApiSchema.WithHeaders(Schema.Array(PurchaseOrderEmailView), noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("listEscalationEmails", "/communication/escalation-emails", {
    headers: TenantHeaders,
    query: {
      ...pageQuery,
      situationId: Schema.optionalKey(Uuid),
      status: Schema.optionalKey(EscalationEmailStatus),
      waiting: Schema.optionalKey(Schema.Literals(["true", "false"])),
    },
    success: HttpApiSchema.WithHeaders(
      Schema.Struct({
        emails: Schema.Array(EscalationView),
        nextCursor: Schema.NullOr(Uuid),
        waitingCount: Schema.Int,
      }),
      noStore,
    ),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post(
    "resolveEscalationEmail",
    "/communication/escalation-emails/:id/resolution",
    {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({ resolution: EscalationResolutionKind }),
      success: HttpApiSchema.WithHeaders(EscalationResolution, noStore),
      error: ApiErrors,
    },
  ).middleware(BearerAuth),
)

/** Evaluation only: this group is not registered in the production manifest. */
export const CommunicationEvaluationHttpGroup = HttpApiGroup.make("CommunicationEvaluation").add(
  HttpApiEndpoint.post("prepare", "/communication/invoice-previews", {
    headers: TenantHeaders,
    payload: Schema.Struct({
      invoiceId: Uuid,
      contactId: Uuid,
      idempotencyKey: PrepareInvoiceCommunicationInput.fields.idempotencyKey,
    }),
    success: NoStorePreview,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("preview", "/communication/invoice-previews/:id", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: NoStorePreview,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("send", "/communication/invoice-previews/:id/send", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({ previewedArtifactId: Uuid }),
    success: HttpApiSchema.WithHeaders(Delivery, noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("delivery", "/communication/invoice-previews/:id/delivery", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: NoStoreDelivery,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post("resumePreflight", "/communication/invoice-previews/:id/resume-preflight", {
    params: { id: Uuid },
    headers: TenantHeaders,
    payload: Schema.Struct({
      jobGeneration: ResumeInvoicePreflightInput.fields.jobGeneration,
      idempotencyKey: ResumeInvoicePreflightInput.fields.idempotencyKey,
      reason: ResumeInvoicePreflightInput.fields.reason,
    }),
    success: HttpApiSchema.WithHeaders(
      Schema.Struct({
        resumeId: Uuid,
        deliveryId: Uuid,
        jobGeneration: ProcessJobSummary.fields.leaseGeneration,
      }),
      noStore,
    ),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("attempts", "/communication/invoice-previews/:id/attempts", {
    params: { id: Uuid },
    headers: TenantHeaders,
    success: NoStoreAttempts,
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.get("recovery", "/communication/invoice-recovery", {
    headers: TenantHeaders,
    query: pageQuery,
    success: HttpApiSchema.WithHeaders(RecoveryPage, noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
  HttpApiEndpoint.post(
    "recordObservation",
    "/communication/invoice-previews/:id/recovery-observations",
    {
      params: { id: Uuid },
      headers: TenantHeaders,
      payload: Schema.Struct({
        idempotencyKey: RecordInvoiceRecoveryObservationInput.fields.idempotencyKey,
        observation: InvoiceRecoveryObservationKind,
        referenceId: Schema.NullOr(Uuid),
      }),
      success: HttpApiSchema.WithHeaders(Observation, noStore),
      error: ApiErrors,
    },
  ).middleware(BearerAuth),
  HttpApiEndpoint.get("observations", "/communication/invoice-previews/:id/recovery-observations", {
    params: { id: Uuid },
    headers: TenantHeaders,
    query: pageQuery,
    success: HttpApiSchema.WithHeaders(ObservationsPage, noStore),
    error: ApiErrors,
  }).middleware(BearerAuth),
)

export const CommunicationEvaluationHttpApi = moduleApi(CommunicationEvaluationHttpGroup)

const CommunicationHttpApi = moduleApi(CommunicationHttpGroup)

const escalationErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  CommunicationNotFound: "not_found",
  EscalationAlreadyResolved: "conflict",
  EscalationNotWaiting: "conflict",
})

const preferenceErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  TenantMembershipNotActive: "not_found",
  TenantMembershipNotFound: "not_found",
})

const reminderErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  DocumentHashFailure: "service_unavailable",
  EmailSendingInactive: "service_unavailable",
  LegalEntityNotFound: "not_found",
  ReminderHoldNotFound: "not_found",
  ReminderRunIdInUse: "conflict",
  ReminderRunNotFound: "not_found",
  ReminderSubjectNotFound: "not_found",
  TenantTimeZoneUnknown: "service_unavailable",
})

const purchaseOrderErrors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  CommunicationNotFound: "not_found",
  DocumentHashFailure: "service_unavailable",
  EmailSendingInactive: "service_unavailable",
  PartyNotFound: "not_found",
  PartyRelationshipNotFound: "not_found",
  PurchaseOrderEmailChanged: "conflict",
  PurchaseOrderEmailIdInUse: "conflict",
  PurchaseOrderEmailInProgress: "conflict",
  PurchaseOrderEmailUnconfirmed: "conflict",
  PurchaseOrderNotFound: "not_found",
  PurchaseOrderNotSendable: "conflict",
  SupplierContactUnavailable: "conflict",
  TaxCodeNotFound: "not_found",
  TenantTimeZoneUnknown: "service_unavailable",
})

const errors = apiErrorMapping({
  ...BaseApiErrorPolicy,
  CommunicationNotFound: "not_found",
  CommunicationPreviewStale: "conflict",
  CommunicationRenderFailure: "service_unavailable",
  CommunicationStateFailure: "conflict",
  DocumentHashFailure: "service_unavailable",
  InvoiceCommunicationConflict: "conflict",
  InvoiceCommunicationUnavailable: "conflict",
  InvoiceRecoveryObservationConflict: "conflict",
})

const view = (preview: Schema.Schema.Type<typeof InvoiceCommunicationPreview>) => ({
  communicationId: preview.communicationId,
  invoiceId: preview.invoiceId,
  documentArtifactId: preview.documentArtifactId,
  documentHash: preview.documentHash,
  previewedArtifactId: preview.snapshot.preparedEmail.artifactId,
  sender: preview.snapshot.preparedEmail.sender,
  to: preview.snapshot.preparedEmail.to,
  subject: preview.snapshot.preparedEmail.subject,
  html: preview.snapshot.preparedEmail.html,
  text: preview.snapshot.preparedEmail.text,
})

const deliveryView = (delivery: Schema.Schema.Type<typeof InvoiceDelivery>) => ({
  deliveryId: delivery.deliveryId,
  communicationId: delivery.communicationId,
  status: delivery.status,
  smtpMessageId: delivery.smtpMessageId,
})

const attemptView = (attempt: Schema.Schema.Type<typeof DeliveryAttempt>) => ({
  attemptId: attempt.attemptId,
  smtpMessageId: attempt.smtpMessageId ?? null,
  status: attempt.status,
  startedAt: attempt.startedAt,
  completedAt: attempt.completedAt,
  failureCode: attempt.failureCode,
})

const observationView = (observation: Schema.Schema.Type<typeof InvoiceRecoveryObservation>) => ({
  observationId: observation.observationId,
  deliveryId: observation.deliveryId,
  attemptId: observation.attemptId,
  observerId: observation.observerId,
  observation: observation.observation,
  referenceId: observation.referenceId,
  createdAt: observation.createdAt,
})

const headers = { "cache-control": "no-store" } as const

const escalationView = (email: EscalationEmail) => ({
  communicationId: email.communicationId,
  situationId: email.situationId,
  escalationLevel: email.escalationLevel,
  recipientId: email.recipientId,
  status: email.status,
  reason: email.reason,
  escalatedAt: email.escalatedAt,
  attempts: email.attempts.map(attemptView),
  resolution: email.resolution,
})

const orderEmailView = ({
  tenantId: _tenantId,
  purchaseOrderId: _purchaseOrderId,
  attempts,
  ...email
}: PurchaseOrderEmail) => ({ ...email, attempts: attempts.map(attemptView) })

export const CommunicationHttpHandlers = HttpApiBuilder.group(
  CommunicationHttpApi,
  "Communication",
  (handlers) =>
    Effect.gen(function* () {
      const escalations = yield* EscalationEmailService
      const orderEmails = yield* PurchaseOrderEmailService
      const preferences = yield* EmailPreferenceService
      const reminders = yield* ReminderService
      const promises = yield* PaymentPromiseService

      // A request nobody delivers would only wait, so it is refused before it is stored.
      const whenSending = (yield* EmailSending)
        ? Effect.void
        : Effect.fail(new EmailSendingInactive())

      return handlers
        .handle(
          "startReminderRun",
          Effect.fn("Http.Communication.startReminderRun")(function* ({
            headers: requestHeaders,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            const body = yield* reminderErrors.apiEffect(
              Effect.andThen(
                whenSending,
                reminders.startRun({
                  principal,
                  tenantId: requestHeaders["x-tenant-id"],
                  ...payload,
                }),
              ),
            )

            return HttpApiSchema.withHeaders({ body, headers })
          }),
        )
        .handle(
          "withdrawReminderRun",
          Effect.fn("Http.Communication.withdrawReminderRun")(function* ({
            headers: requestHeaders,
            params,
          }) {
            const principal = yield* CurrentPrincipal

            const body = yield* reminderErrors.apiEffect(
              reminders.withdrawRun({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                runId: params.id,
              }),
            )

            return HttpApiSchema.withHeaders({ body, headers })
          }),
        )
        .handle(
          "sendPurchaseOrderEmail",
          Effect.fn("Http.Communication.sendPurchaseOrder")(function* ({
            headers: requestHeaders,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            const email = yield* purchaseOrderErrors.apiEffect(
              Effect.andThen(
                whenSending,
                orderEmails.send({
                  principal,
                  tenantId: requestHeaders["x-tenant-id"],
                  purchaseOrderId: params.id,
                  ...payload,
                }),
              ),
            )

            return HttpApiSchema.withHeaders({ body: orderEmailView(email), headers })
          }),
        )
        .handle(
          "proposeReminders",
          Effect.fn("Http.Communication.proposeReminders")(function* ({
            headers: requestHeaders,
            query,
          }) {
            const principal = yield* CurrentPrincipal

            const body = yield* reminderErrors.apiEffect(
              reminders.propose({ principal, tenantId: requestHeaders["x-tenant-id"], ...query }),
            )

            return HttpApiSchema.withHeaders({ body, headers })
          }),
        )
        .handle(
          "listReminderRuns",
          Effect.fn("Http.Communication.listReminderRuns")(function* ({
            headers: requestHeaders,
            query,
          }) {
            const principal = yield* CurrentPrincipal

            const body = yield* reminderErrors.apiEffect(
              reminders.listRuns({ principal, tenantId: requestHeaders["x-tenant-id"], ...query }),
            )

            return HttpApiSchema.withHeaders({ body, headers })
          }),
        )
        .handle(
          "getReminderRun",
          Effect.fn("Http.Communication.getReminderRun")(function* ({
            headers: requestHeaders,
            params,
          }) {
            const principal = yield* CurrentPrincipal

            const body = yield* reminderErrors.apiEffect(
              reminders.getRun({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                runId: params.id,
              }),
            )

            return HttpApiSchema.withHeaders({ body, headers })
          }),
        )
        .handle(
          "getReminderPolicy",
          Effect.fn("Http.Communication.getReminderPolicy")(function* ({
            headers: requestHeaders,
            query,
          }) {
            const principal = yield* CurrentPrincipal

            const body = yield* reminderErrors.apiEffect(
              reminders.getPolicy({ principal, tenantId: requestHeaders["x-tenant-id"], ...query }),
            )

            return HttpApiSchema.withHeaders({ body, headers })
          }),
        )
        .handle(
          "setReminderPolicy",
          Effect.fn("Http.Communication.setReminderPolicy")(function* ({
            headers: requestHeaders,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            const body = yield* reminderErrors.apiEffect(
              reminders.setPolicy({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                ...payload,
              }),
            )

            return HttpApiSchema.withHeaders({ body, headers })
          }),
        )
        .handle(
          "listReminderHolds",
          Effect.fn("Http.Communication.listReminderHolds")(function* ({
            headers: requestHeaders,
            query,
          }) {
            const principal = yield* CurrentPrincipal

            const body = yield* reminderErrors.apiEffect(
              reminders.listHolds({ principal, tenantId: requestHeaders["x-tenant-id"], ...query }),
            )

            return HttpApiSchema.withHeaders({ body, headers })
          }),
        )
        .handle(
          "listBrokenPromises",
          Effect.fn("Http.Communication.listBrokenPromises")(function* ({
            headers: requestHeaders,
            query,
          }) {
            const principal = yield* CurrentPrincipal

            const body = yield* reminderErrors.apiEffect(
              promises.listBroken({ principal, tenantId: requestHeaders["x-tenant-id"], ...query }),
            )

            return HttpApiSchema.withHeaders({ body, headers })
          }),
        )
        .handle(
          "holdReminders",
          Effect.fn("Http.Communication.holdReminders")(function* ({
            headers: requestHeaders,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            const body = yield* reminderErrors.apiEffect(
              reminders.hold({ principal, tenantId: requestHeaders["x-tenant-id"], ...payload }),
            )

            return HttpApiSchema.withHeaders({ body, headers })
          }),
        )
        .handle(
          "releaseReminderHold",
          Effect.fn("Http.Communication.releaseReminderHold")(function* ({
            headers: requestHeaders,
            params,
          }) {
            const principal = yield* CurrentPrincipal

            const body = yield* reminderErrors.apiEffect(
              reminders.releaseHold({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                holdId: params.id,
              }),
            )

            return HttpApiSchema.withHeaders({ body, headers })
          }),
        )
        .handle(
          "listMyEmailPreferences",
          Effect.fn("Http.Communication.listMyEmailPreferences")(function* ({
            headers: requestHeaders,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* preferenceErrors.apiEffect(
              preferences.listMine({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
              }),
            )
          }),
        )
        .handle(
          "setMyEmailPreference",
          Effect.fn("Http.Communication.setMyEmailPreference")(function* ({
            headers: requestHeaders,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* preferenceErrors.apiEffect(
              preferences.setMine({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "setEmailRequirement",
          Effect.fn("Http.Communication.setEmailRequirement")(function* ({
            headers: requestHeaders,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            return yield* preferenceErrors.apiEffect(
              preferences.setRequirement({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                ...payload,
              }),
            )
          }),
        )
        .handle(
          "previewPurchaseOrderEmail",
          Effect.fn("Http.Communication.previewPurchaseOrder")(function* ({
            headers: requestHeaders,
            params,
            query,
          }) {
            const principal = yield* CurrentPrincipal

            const preview = yield* purchaseOrderErrors.apiEffect(
              orderEmails.preview({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                purchaseOrderId: params.id,
                contactId: query.contactId,
              }),
            )

            return HttpApiSchema.withHeaders({ body: preview, headers })
          }),
        )
        .handle(
          "listPurchaseOrderEmails",
          Effect.fn("Http.Communication.listPurchaseOrder")(function* ({
            headers: requestHeaders,
            params,
          }) {
            const principal = yield* CurrentPrincipal

            const emails = yield* purchaseOrderErrors.apiEffect(
              orderEmails.list({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                purchaseOrderId: params.id,
              }),
            )

            return HttpApiSchema.withHeaders({
              body: emails.map(orderEmailView),
              headers,
            })
          }),
        )
        .handle(
          "listEscalationEmails",
          Effect.fn("Http.Communication.list")(function* ({
            headers: requestHeaders,
            query: { waiting, ...query },
          }) {
            const principal = yield* CurrentPrincipal

            const page = yield* escalationErrors.apiEffect(
              escalations.list({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                ...query,
                waiting: waiting === "true",
              }),
            )

            return HttpApiSchema.withHeaders({
              body: { ...page, emails: page.emails.map(escalationView) },
              headers,
            })
          }),
        )
        .handle(
          "resolveEscalationEmail",
          Effect.fn("Http.Communication.resolve")(function* ({
            headers: requestHeaders,
            params,
            payload,
          }) {
            const principal = yield* CurrentPrincipal

            const resolution = yield* escalationErrors.apiEffect(
              escalations.resolve({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                communicationId: params.id,
                ...payload,
              }),
            )

            return HttpApiSchema.withHeaders({ body: resolution, headers })
          }),
        )
    }),
)

export const CommunicationEvaluationHttpHandlers = HttpApiBuilder.group(
  CommunicationEvaluationHttpApi,
  "CommunicationEvaluation",
  (handlers) =>
    Effect.gen(function* () {
      const communication = yield* InvoiceCommunicationEvaluationService
      const execution = yield* InvoiceDeliveryExecutionService

      return handlers
        .handle("prepare", ({ headers: requestHeaders, payload }) =>
          Effect.gen(function* () {
            const principal = yield* CurrentPrincipal

            const preview = yield* errors.apiEffect(
              communication.prepare({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                ...payload,
              }),
            )

            return HttpApiSchema.withHeaders({ body: view(preview), headers })
          }),
        )
        .handle("preview", ({ headers: requestHeaders, params }) =>
          Effect.gen(function* () {
            const principal = yield* CurrentPrincipal

            const preview = yield* errors.apiEffect(
              communication.preview({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                communicationId: params.id,
              }),
            )

            return HttpApiSchema.withHeaders({ body: view(preview), headers })
          }),
        )
        .handle("send", ({ headers: requestHeaders, params, payload }) =>
          Effect.gen(function* () {
            const principal = yield* CurrentPrincipal

            const delivery = yield* errors.apiEffect(
              communication.queueSend({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                communicationId: params.id,
                ...payload,
              }),
            )

            return HttpApiSchema.withHeaders({ body: deliveryView(delivery), headers })
          }),
        )
        .handle("delivery", ({ headers: requestHeaders, params }) =>
          Effect.gen(function* () {
            const principal = yield* CurrentPrincipal

            const progress = yield* errors.apiEffect(
              execution.getProgress({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                communicationId: params.id,
              }),
            )

            return HttpApiSchema.withHeaders({
              body:
                progress === null
                  ? null
                  : {
                      ...deliveryView(progress.delivery),
                      jobStatus: progress.jobStatus,
                      jobGeneration: progress.jobGeneration,
                    },
              headers,
            })
          }),
        )
        .handle("resumePreflight", ({ headers: requestHeaders, params, payload }) =>
          Effect.gen(function* () {
            const principal = yield* CurrentPrincipal

            const result = yield* errors.apiEffect(
              execution.resumePreflight({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                communicationId: params.id,
                ...payload,
              }),
            )

            return HttpApiSchema.withHeaders({ body: result, headers })
          }),
        )
        .handle("attempts", ({ headers: requestHeaders, params }) =>
          Effect.gen(function* () {
            const principal = yield* CurrentPrincipal

            const attempts = yield* errors.apiEffect(
              communication.listAttempts({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                communicationId: params.id,
              }),
            )

            return HttpApiSchema.withHeaders({ body: attempts.map(attemptView), headers })
          }),
        )
        .handle("recovery", ({ headers: requestHeaders, query }) =>
          Effect.gen(function* () {
            const principal = yield* CurrentPrincipal

            const page = yield* errors.apiEffect(
              communication.listRecovery({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                cursor: query.cursor ?? null,
                limit: query.limit ?? 50,
              } satisfies Schema.Codec.Encoded<typeof ListInvoiceRecoveryInput>),
            )

            return HttpApiSchema.withHeaders({
              body: { deliveries: page.deliveries.map(deliveryView), nextCursor: page.nextCursor },
              headers,
            })
          }),
        )
        .handle("recordObservation", ({ headers: requestHeaders, params, payload }) =>
          Effect.gen(function* () {
            const principal = yield* CurrentPrincipal

            const observation = yield* errors.apiEffect(
              communication.recordRecoveryObservation({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                communicationId: params.id,
                ...payload,
              }),
            )

            return HttpApiSchema.withHeaders({ body: observationView(observation), headers })
          }),
        )
        .handle("observations", ({ headers: requestHeaders, params, query }) =>
          Effect.gen(function* () {
            const principal = yield* CurrentPrincipal

            const page = yield* errors.apiEffect(
              communication.listRecoveryObservations({
                principal,
                tenantId: requestHeaders["x-tenant-id"],
                communicationId: params.id,
                cursor: query.cursor ?? null,
                limit: query.limit ?? 50,
              }),
            )

            return HttpApiSchema.withHeaders({
              body: {
                observations: page.observations.map(observationView),
                nextCursor: page.nextCursor,
              },
              headers,
            })
          }),
        )
    }),
)
