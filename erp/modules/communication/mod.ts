export { CommunicationAttemptLog, CommunicationAttemptLogLive } from "./src/attempt-log.ts"

export { CommunicationCapabilities } from "./src/capabilities.ts"

export {
  CommunicationConfiguration,
  CommunicationPolicy,
  CommunicationPreview,
  CommunicationProcessingResult,
  CommunicationQueryInput,
  CommunicationService,
  CommunicationTestTransport,
  HistoricalDispatchOutcome,
  HistoricalDispatchResult,
  HistoricalDocumentRef,
  ProcessPurchaseOrderConfirmedInput,
  RecordHistoricalDispatchInput,
  RetryCommunicationInput,
  SendCommunicationInput,
} from "./src/contract.ts"

export type {
  CommunicationConfiguration as CommunicationConfigurationContract,
  CommunicationProcessingResult as CommunicationProcessingResultContract,
  CommunicationService as CommunicationServiceContract,
} from "./src/contract.ts"

export {
  CommunicationNotFound,
  CommunicationPreviewStale,
  CommunicationStateFailure,
  EscalationAlreadyResolved,
  EscalationNotWaiting,
  UnsupportedCommunicationEvent,
} from "./src/errors.ts"

export type { CommunicationTestLayerOptions } from "./src/layers.ts"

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
  EscalationAttemptInput,
  EscalationEmail,
  EscalationEmailPage,
  EscalationEmailStatus,
  EscalationFinishInput,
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

export { CommunicationModule } from "./manifest.ts"
