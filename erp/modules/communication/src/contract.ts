import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  Communication,
  CommunicationSubject,
  DatabaseFailure,
  DeliveryAttempt,
  InstantString,
  RecipientMailbox,
  SenderIdentity,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import { CommunicationNotFound, CommunicationStateFailure } from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())
const NonEmptyString = Schema.String.check(Schema.isPattern(/\S/))
const Sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))

/** Reads the delivery attempts of one communication. */
export const CommunicationQueryInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  communicationId: Uuid,
})

export type CommunicationQueryInput = Schema.Schema.Type<typeof CommunicationQueryInput>

/**
 * A dispatch that happened before cutover, recorded from the source system's evidence. It is an
 * outcome only: recording never renders, resolves recipients, or calls the transport, and the
 * record can never be sent or retried.
 */
export const HistoricalDispatchOutcome = Schema.Literals(["sent", "failed", "unknown"])

export type HistoricalDispatchOutcome = Schema.Schema.Type<typeof HistoricalDispatchOutcome>

/** The retained source bytes the dispatch carried; the document's owner stores the bytes. */
export const HistoricalDocumentRef = Schema.Struct({
  documentArtifactId: Uuid,
  contentHash: Sha256,
  filename: NonEmptyString,
  mediaType: NonEmptyString,
})

export type HistoricalDocumentRef = Schema.Schema.Type<typeof HistoricalDocumentRef>

export const RecordHistoricalDispatchInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  sourceSystem: CommunicationSubject.fields.owner,
  sourceReference: NonEmptyString,
  subject: CommunicationSubject,
  document: HistoricalDocumentRef,
  recipients: Schema.Array(RecipientMailbox),
  outcome: HistoricalDispatchOutcome,
  providerId: DeliveryAttempt.fields.providerId,
  providerMessageId: DeliveryAttempt.fields.providerMessageId,
  failureCode: DeliveryAttempt.fields.failureCode,
  observedAt: InstantString,
}).check(
  Schema.makeFilter((input) => input.outcome !== "sent" || input.failureCode === null, {
    expected: "a sent historical dispatch without a failure code",
  }),
)

export type RecordHistoricalDispatchInput = Schema.Schema.Type<typeof RecordHistoricalDispatchInput>

export const HistoricalDispatchResult = Schema.Struct({
  duplicate: Schema.Boolean,
  communication: Communication,
  attempt: DeliveryAttempt,
  document: HistoricalDocumentRef,
})

export type HistoricalDispatchResult = Schema.Schema.Type<typeof HistoricalDispatchResult>

export interface CommunicationConfiguration {
  readonly sender: SenderIdentity
}

export const CommunicationConfiguration = Context.Service<CommunicationConfiguration>(
  "tumaata/CommunicationConfiguration",
)

export interface CommunicationService {
  readonly recordHistoricalDispatch: (
    input: Schema.Codec.Encoded<typeof RecordHistoricalDispatchInput>,
  ) => Effect.Effect<
    HistoricalDispatchResult,
    AuthorizationDenied | CommunicationStateFailure | DatabaseFailure | Schema.SchemaError
  >
  /** The delivery attempts so far, oldest first. Attempts are only ever appended. */
  readonly listAttempts: (
    input: Schema.Codec.Encoded<typeof CommunicationQueryInput>,
  ) => Effect.Effect<
    ReadonlyArray<DeliveryAttempt>,
    AuthorizationDenied | CommunicationNotFound | DatabaseFailure | Schema.SchemaError
  >
}

export const CommunicationService = Context.Service<CommunicationService>(
  "tumaata/CommunicationService",
)
