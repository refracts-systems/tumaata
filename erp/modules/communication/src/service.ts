import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { Communication, DeliveryAttempt, uuidv7 } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { CommunicationAttemptLog } from "./attempt-log.ts"
import { CommunicationCapabilities } from "./capabilities.ts"
import {
  CommunicationQueryInput,
  CommunicationService,
  HistoricalDispatchOutcome,
  HistoricalDispatchResult,
  RecordHistoricalDispatchInput,
} from "./contract.ts"
import { CommunicationNotFound, CommunicationStateFailure } from "./errors.ts"

const historicalIntentType = "historical-document-dispatch"

const historicalStatuses = {
  sent: { attempt: "accepted", communication: "accepted" },
  failed: { attempt: "failed", communication: "failed" },
  unknown: { attempt: "unknown", communication: "reconciling" },
} as const satisfies Record<
  HistoricalDispatchOutcome,
  { attempt: DeliveryAttempt["status"]; communication: Communication["status"] }
>

const historicalFailureCodes = {
  sent: null,
  failed: "historical-delivery-failed",
  unknown: "historical-delivery-unknown",
} as const satisfies Record<HistoricalDispatchOutcome, string | null>

export const makeCommunicationService = Effect.gen(function* () {
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)
  const attemptLog = yield* CommunicationAttemptLog

  const historicalByKey = new Map<
    string,
    { readonly input: RecordHistoricalDispatchInput; readonly result: HistoricalDispatchResult }
  >()

  const recordHistoricalDispatch = Effect.fn("CommunicationService.recordHistoricalDispatch")(
    function* (input: Schema.Codec.Encoded<typeof RecordHistoricalDispatchInput>) {
      const decoded = yield* authorized(
        RecordHistoricalDispatchInput,
        CommunicationCapabilities.historicalDispatchRecord,
      )(input)

      const key = `${decoded.tenantId}:${decoded.sourceSystem}:${decoded.sourceReference}`
      const existing = historicalByKey.get(key)

      if (existing !== undefined) {
        if (JSON.stringify(existing.input) !== JSON.stringify(decoded)) {
          return yield* Effect.fail(
            new CommunicationStateFailure({
              reason: "historical dispatch was already recorded with different evidence",
            }),
          )
        }

        return { ...existing.result, duplicate: true }
      }

      const statuses = historicalStatuses[decoded.outcome]
      const communicationId = uuidv7()
      const subject = decoded.subject

      const communication: Communication = {
        communicationId,
        tenantId: decoded.tenantId,
        intentType: historicalIntentType,
        subject,
        audience: { type: "historical-recipients", subject },
        channels: ["email"],
        status: statuses.communication,
        recipientSnapshot:
          decoded.recipients.length === 0
            ? null
            : {
                audience: { type: "historical-recipients", subject },
                to: decoded.recipients,
                cc: [],
                bcc: [],
                resolverId: "historical-import",
                resolverVersion: 1,
                resolvedAt: decoded.observedAt,
              },
        template: null,
        artifactId: null,
        createdAt: new Date().toISOString(),
      }

      const attempt: DeliveryAttempt = {
        attemptId: uuidv7(),
        communicationId,
        tenantId: decoded.tenantId,
        attemptNumber: 1,
        providerId: decoded.providerId,
        status: statuses.attempt,
        providerMessageId: decoded.providerMessageId,
        providerEvidenceId: null,
        failureCode: decoded.failureCode ?? historicalFailureCodes[decoded.outcome],
        startedAt: decoded.observedAt,
        completedAt: decoded.observedAt,
      }

      const result: HistoricalDispatchResult = {
        duplicate: false,
        communication,
        attempt,
        document: decoded.document,
      }

      yield* attemptLog.append(attempt)
      historicalByKey.set(key, { input: decoded, result })

      return result
    },
  )

  const listAttempts = Effect.fn("CommunicationService.listAttempts")(function* (
    input: Schema.Codec.Encoded<typeof CommunicationQueryInput>,
  ) {
    const decoded = yield* authorized(
      CommunicationQueryInput,
      CommunicationCapabilities.communicationRead,
    )(input)

    const attempts = yield* attemptLog.listNonInvoice(decoded.tenantId, decoded.communicationId)

    if (attempts.length === 0) {
      return yield* Effect.fail(
        new CommunicationNotFound({ communicationId: decoded.communicationId }),
      )
    }

    // Copies, frozen: a reader cannot rewrite the log.
    return attempts.map((attempt) => Object.freeze({ ...attempt }))
  })

  const service: CommunicationService = {
    recordHistoricalDispatch,
    listAttempts,
  }

  return service
})
