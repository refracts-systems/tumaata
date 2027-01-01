import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  type DeliveryAttempt,
  isDatabaseConstraint,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { erpChainLayers } from "../../../../tests/support/erp-layers.ts"
import { seedErpFixture } from "../../../../tests/support/erp-fixture.ts"
import { postgresConstraint } from "../../../../tests/support/postgres-error.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { CommunicationAttemptLog, CommunicationAttemptLogLive } from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

// ADR-0138: attempts are appended, read back per tenant in order, and never changed.
it.effect.skipIf(databaseUrl === undefined)(
  "keeps delivery attempts append-only and scoped to their tenant",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId } = yield* seedErpFixture(client)
        const communicationId = uuidv7()

        const attempt = (attemptNumber: number): DeliveryAttempt => ({
          attemptId: uuidv7(),
          communicationId,
          tenantId,
          attemptNumber,
          providerId: "test-transport",
          status: attemptNumber === 1 ? "unknown" : "accepted",
          providerMessageId: attemptNumber === 1 ? null : "message-2",
          providerEvidenceId: null,
          failureCode: attemptNumber === 1 ? "provider-unknown" : null,
          startedAt: "2026-11-29T01:00:00.000Z",
          completedAt: "2026-11-29T01:00:01.000Z",
        })

        const [first, second] = [attempt(1), attempt(2)]

        yield* Effect.gen(function* () {
          const log = yield* CommunicationAttemptLog

          yield* log.append(second)
          yield* log.append(first)

          assert.deepStrictEqual(yield* log.list(tenantId, communicationId), [first, second])
          assert.lengthOf(yield* log.list(uuidv7(), communicationId), 0)

          const repeated = yield* Effect.flip(log.append(attempt(2)))
          assert.isTrue(isDatabaseConstraint(repeated, "delivery_attempts_number_key"))
        }).pipe(
          Effect.provide(
            CommunicationAttemptLogLive.pipe(Layer.provide(erpChainLayers(client, []))),
          ),
        )

        const changed = yield* Effect.flip(
          Effect.tryPromise({
            try: () => client`
              update communication.delivery_attempts set status = 'failed' where tenant_id = ${tenantId}
            `,
            catch: (cause) => cause,
          }),
        )

        assert.strictEqual(postgresConstraint(changed), "delivery_attempts_append_only")
      }),
    ),
)
