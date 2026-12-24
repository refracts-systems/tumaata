import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import type { DeliveryAttempt } from "../../../../framework/foundation/mod.ts"
import { CommunicationAttemptLog } from "./attempt-log.ts"
import { CommunicationService } from "./contract.ts"
import { makeCommunicationService } from "./service.ts"

export const makeMemoryAttemptLogLayer = () => {
  const attempts: DeliveryAttempt[] = []
  const invoiceIds = new Set<string>()

  const key = (tenantId: string, communicationId: string) => `${tenantId}:${communicationId}`

  const list = (tenantId: string, communicationId: string) =>
    Effect.sync(() =>
      attempts.filter(
        (attempt) => attempt.tenantId === tenantId && attempt.communicationId === communicationId,
      ),
    )

  return Layer.succeed(CommunicationAttemptLog, {
    append: (attempt) => Effect.sync(() => void attempts.push(attempt)),
    appendInvoice: (attempt) =>
      Effect.sync(() => {
        invoiceIds.add(key(attempt.tenantId, attempt.communicationId))
        attempts.push(attempt)
      }),
    list,
    listNonInvoice: (tenantId, communicationId) =>
      Effect.suspend(() =>
        invoiceIds.has(key(tenantId, communicationId))
          ? Effect.succeed([])
          : list(tenantId, communicationId),
      ),
  })
}

/** Records historical dispatches in memory; nothing here sends. */
export const makeCommunicationTestLayer = (
  options: {
    readonly attemptLog?: CommunicationAttemptLog
  } = {},
) =>
  Layer.effect(CommunicationService, makeCommunicationService).pipe(
    Layer.provide(
      options.attemptLog === undefined
        ? makeMemoryAttemptLogLayer()
        : Layer.succeed(CommunicationAttemptLog, options.attemptLog),
    ),
  )
