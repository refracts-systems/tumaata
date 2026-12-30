export { CommunicationAttemptLog, CommunicationAttemptLogLive } from "./src/attempt-log.ts"

export { CommunicationCapabilities } from "./src/capabilities.ts"

export {
  CommunicationConfiguration,
  CommunicationQueryInput,
  CommunicationService,
  HistoricalDispatchOutcome,
  HistoricalDispatchResult,
  HistoricalDocumentRef,
  RecordHistoricalDispatchInput,
} from "./src/contract.ts"

export {
  CommunicationNotFound,
  CommunicationPreviewStale,
  CommunicationStateFailure,
  EmailSendingInactive,
  EscalationAlreadyResolved,
  EscalationNotWaiting,
  PurchaseOrderEmailChanged,
  PurchaseOrderEmailIdInUse,
  PurchaseOrderEmailInProgress,
  PurchaseOrderEmailUnconfirmed,
  PurchaseOrderNotSendable,
  ReminderHoldNotFound,
  ReminderRunIdInUse,
  ReminderRunNotFound,
  ReminderSubjectNotFound,
  SupplierContactUnavailable,
} from "./src/errors.ts"

export { EmailSending } from "./src/email-delivery-contract.ts"

export { makeCommunicationTestLayer } from "./src/layers.ts"

export { makeMemoryAttemptLogLayer } from "./src/memory.ts"

export {
  InvoiceCommunicationConflict,
  InvoiceCommunicationEvaluationService,
  InvoiceCommunicationPreview,
  InvoiceCommunicationSnapshot,
  InvoiceCommunicationUnavailable,
  InvoiceDelivery,
  InvoiceRecoveryPage,
  InvoiceRecoveryObservation,
  InvoiceRecoveryObservationConflict,
  InvoiceRecoveryObservationKind,
  InvoiceRecoveryObservationsPage,
  ListInvoiceRecoveryInput,
  ListInvoiceRecoveryObservationsInput,
  RecordInvoiceRecoveryObservationInput,
  PrepareInvoiceCommunicationInput,
  QueueInvoiceCommunicationInput,
  ReadInvoiceCommunicationInput,
} from "./src/invoice-contract.ts"

export {
  InvoiceCommunicationEvaluationLive,
  makeInvoiceCommunicationEvaluationService,
} from "./src/invoice-service.ts"

export {
  InvoiceEmailEvaluationRendererLive,
  makeInvoiceEmailEvaluationRenderer,
} from "./src/invoice-email-renderer.ts"

export {
  InvoiceDeliveryExecutionLive,
  InvoiceDeliveryExecutionService,
  InvoiceDeliveryFinishInput,
  InvoiceDeliveryLeaseInput,
  ResumeInvoicePreflightInput,
  makeInvoiceDeliveryExecutionService,
  makeInvoicePreflightResumeEvidence,
} from "./src/invoice-execution.ts"

export {
  EscalationEmail,
  EscalationEmailPage,
  EscalationEmailStatus,
  EscalationResolution,
  EscalationResolutionKind,
  ListEscalationEmailsInput,
  ResolveEscalationEmailInput,
} from "./src/escalation-contract.ts"

export {
  escalationEmailConsumer,
  EscalationEmailLive,
  EscalationEmailService,
} from "./src/escalation-service.ts"

export {
  ListPurchaseOrderEmailsInput,
  PreviewPurchaseOrderEmailInput,
  PurchaseOrderEmail,
  PurchaseOrderEmailPreview,
  PurchaseOrderEmailStatus,
  SendPurchaseOrderEmailInput,
} from "./src/purchase-order-email-contract.ts"

export {
  PurchaseOrderEmailLive,
  PurchaseOrderEmailService,
} from "./src/purchase-order-email-service.ts"

export {
  EmailKind,
  EmailPreference,
  EmailRequirement,
  EmailSeverity,
  SetEmailRequirementInput,
  SetMyEmailPreferenceInput,
} from "./src/email-preference-contract.ts"

export { EmailPreferenceLive, EmailPreferenceService } from "./src/email-preferences.ts"

export { CommunicationModule } from "./manifest.ts"

export {
  HoldRemindersInput,
  ReminderHold,
  ReminderPolicy,
  SetReminderPolicyPayload,
  ReminderProposal,
  ReminderRun,
  ReminderRunSummary,
  StartReminderRunInput,
} from "./src/reminder-contract.ts"

export { BrokenPromise, PaymentPromiseLive, PaymentPromiseService } from "./src/payment-promises.ts"

export { ReminderLive, ReminderService } from "./src/reminder-service.ts"
