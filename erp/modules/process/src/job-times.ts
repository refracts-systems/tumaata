import { and, eq, max, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { processJobs } from "../../../../db/schema/process.ts"
import {
  Database,
  type DatabaseFailure,
  InstantString,
  Uuid,
} from "../../../../framework/foundation/mod.ts"
import { ProcessJobType } from "./contract.ts"

export const JobTimesInput = Schema.Struct({
  tenantId: Uuid,
  jobType: ProcessJobType,
  /** The start of the idempotency keys of one recurring job. */
  keyPrefix: Schema.String.check(Schema.isPattern(/\S/)),
})

/** Null when the job never completed, or when no run of it waits. */
export const JobTimes = Schema.Struct({
  lastCompletedAt: Schema.NullOr(InstantString),
  nextScheduledAt: Schema.NullOr(InstantString),
})

export type JobTimes = Schema.Schema.Type<typeof JobTimes>

/** When a recurring job last completed and runs next. The module that owns the job authorizes. */
export interface ProcessJobTimes {
  readonly read: (
    input: Schema.Codec.Encoded<typeof JobTimesInput>,
  ) => Effect.Effect<JobTimes, DatabaseFailure | Schema.SchemaError>
}

export const ProcessJobTimes = Context.Service<ProcessJobTimes>("tumaata/ProcessJobTimes")

export const ProcessJobTimesLive = Layer.effect(
  ProcessJobTimes,
  Effect.gen(function* () {
    const database = yield* Database

    const read = Effect.fn("ProcessJobTimes.read")(function* (
      input: Schema.Codec.Encoded<typeof JobTimesInput>,
    ) {
      const decoded = yield* Schema.decodeUnknownEffect(JobTimesInput)(input)

      const [row] = yield* database.query(
        (db) =>
          db
            .select({
              last: max(processJobs.completedAt),
              next: sql<Date | null>`min(${processJobs.scheduledAt}) filter (where ${processJobs.status} = 'pending')`.mapWith(
                processJobs.scheduledAt,
              ),
            })
            .from(processJobs)
            .where(
              and(
                eq(processJobs.tenantId, decoded.tenantId),
                eq(processJobs.jobType, decoded.jobType),
                sql`starts_with(${processJobs.idempotencyKey}, ${decoded.keyPrefix})`,
              ),
            ),
        "process.job.times",
      )

      return {
        lastCompletedAt: row?.last?.toISOString() ?? null,
        nextScheduledAt: row?.next?.toISOString() ?? null,
      } satisfies JobTimes
    })

    return { read } satisfies ProcessJobTimes
  }),
)
