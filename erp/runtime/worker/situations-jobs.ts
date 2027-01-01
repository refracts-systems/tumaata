import { sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { Database, DurableJobEnqueuer, Uuid } from "../../../framework/foundation/mod.ts"
import { Principal } from "../../../framework/modules/auth/mod.ts"
import { AccountingService } from "../../modules/accounting/mod.ts"
import { ProcessService, ProcessSituationJobTypes } from "../../modules/process/mod.ts"
import {
  detectorKey,
  LegalEntitySituationTypes,
  SituationsService,
  SituationType,
  TenantSituationTypes,
} from "../../modules/situations/mod.ts"

export const SituationsJobsInput = Schema.Struct({
  tenantId: Uuid,
  workerId: Schema.String.check(Schema.isPattern(/\S/)),
  /** A service account granted the detect capability, and read access in each owning module. */
  principal: Principal,
  /** Omitted, every legal entity with accounting configured, which the principal must read. */
  legalEntityIds: Schema.optionalKey(Schema.Array(Uuid).check(Schema.isMinLength(1))),
  /** How often each detector runs. */
  windowMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1_000)),
})

type Input = Schema.Schema.Type<typeof SituationsJobsInput>

const DetectPayload = Schema.Struct({
  legalEntityId: Schema.NullOr(Uuid),
  type: SituationType,
  window: Schema.Int,
})

const EscalatePayload = Schema.Struct({ situationId: Uuid, level: Schema.Int })

type Detector = {
  readonly legalEntityId: string | null
  readonly type: Schema.Schema.Type<typeof SituationType>
}

const ClockRows = Schema.Array(Schema.Struct({ ms: Schema.String }))

/** The database clock decides job timing (ADR-0126). */
const databaseNow = Effect.gen(function* () {
  const database = yield* Database

  const rows = yield* database.query(
    (db) => db.execute(sql`select (extract(epoch from now()) * 1000)::bigint::text as ms`),
    "situations.jobs.now",
  )

  const [row] = yield* Schema.decodeUnknownEffect(ClockRows)(rows)

  return Number(row!.ms)
})

/** One detector run of a type and place per window; enqueuing it again is a no-op. */
const enqueueDetector = (input: Input, detector: Detector, window: number) =>
  Effect.gen(function* () {
    const jobs = yield* DurableJobEnqueuer
    const key = `${detectorKey(detector.type, detector.legalEntityId)}${window}`

    yield* jobs.enqueue({
      tenantId: input.tenantId,
      jobType: ProcessSituationJobTypes.detect,
      idempotencyKey: key,
      priority: 0,
      payload: { ...detector, window },
      correlationId: key,
      scheduledAt: new Date(window * input.windowMs).toISOString(),
    })
  })

/** Detects, then schedules the detector's next window. */
const runDetector = (input: Input, payload: Schema.Json) =>
  Effect.gen(function* () {
    const { legalEntityId, type, window } =
      yield* Schema.decodeUnknownEffect(DetectPayload)(payload)

    const situations = yield* SituationsService

    const { outcomes } = yield* situations.detect({
      principal: input.principal,
      tenantId: input.tenantId,
      legalEntityId,
      type,
    })

    if (outcomes.some(({ status }) => status === "denied")) {
      yield* Effect.logWarning("situations worker may not read this type", type)
    }

    // A worker that was away skips the windows it missed.
    const current = Math.floor((yield* databaseNow) / input.windowMs)
    yield* enqueueDetector(input, { legalEntityId, type }, Math.max(window, current) + 1)
  })

const runEscalation = (input: Input, payload: Schema.Json) =>
  Effect.gen(function* () {
    const step = yield* Schema.decodeUnknownEffect(EscalatePayload)(payload)
    const situations = yield* SituationsService

    yield* situations.advanceSituation({
      principal: input.principal,
      tenantId: input.tenantId,
      ...step,
    })
  })

/** Claims one job of a type and runs it; false when none is due. */
const runNext = (input: Input, jobType: string) =>
  Effect.gen(function* () {
    const process = yield* ProcessService

    const job = yield* process.claimJob({
      tenantId: input.tenantId,
      workerId: input.workerId,
      jobType: yield* Schema.decodeUnknownEffect(
        Schema.Literals([ProcessSituationJobTypes.detect, ProcessSituationJobTypes.escalate]),
      )(jobType),
    })

    if (job === null) return false

    const lease = {
      tenantId: input.tenantId,
      workerId: input.workerId,
      jobId: job.jobId,
      leaseToken: job.leaseToken!,
      leaseGeneration: job.leaseGeneration,
    }

    const run =
      job.jobType === ProcessSituationJobTypes.detect
        ? runDetector(input, job.payload)
        : runEscalation(input, job.payload)

    const outcome = yield* Effect.result(run)

    if (Result.isSuccess(outcome)) {
      yield* process.completeJob(lease)
    } else {
      yield* Effect.logError("situations job failed", outcome.failure._tag)
      yield* process.failJob({ ...lease, error: outcome.failure._tag, retryAfterMs: 5_000 })
    }

    return true
  })

/**
 * One pass of the situations worker (ADR-0129): makes sure each detector has its job for the
 * current window, then runs the due detector jobs and escalation steps. Every job is leased and
 * keyed, so several workers or a repeated pass do no work twice.
 */
export const runSituationsJobsOnce = Effect.fn("SituationsJobs.runOnce")(function* (
  raw: Schema.Codec.Encoded<typeof SituationsJobsInput>,
) {
  const input = yield* Schema.decodeUnknownEffect(SituationsJobsInput)(raw)

  const legalEntityIds =
    input.legalEntityIds ??
    (yield* (yield* AccountingService).listAccountingConfigurations({
      principal: input.principal,
      tenantId: input.tenantId,
      limit: 200,
    })).map((configuration) => configuration.legalEntityId)

  const window = Math.floor((yield* databaseNow) / input.windowMs)

  const detectors: ReadonlyArray<Detector> = [
    ...TenantSituationTypes.map((type) => ({ legalEntityId: null, type })),
    ...legalEntityIds.flatMap((legalEntityId) =>
      LegalEntitySituationTypes.map((type) => ({ legalEntityId, type })),
    ),
  ]

  for (const detector of detectors) yield* enqueueDetector(input, detector, window)

  let ran = 0

  for (const jobType of [ProcessSituationJobTypes.detect, ProcessSituationJobTypes.escalate]) {
    // Bounded, so one pass always ends and the next picks up the rest.
    while (ran < 500 && (yield* runNext(input, jobType))) ran += 1
  }

  return { ran }
})
