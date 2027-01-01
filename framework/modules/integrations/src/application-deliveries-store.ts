import { and, desc, eq, lt, sql } from "drizzle-orm"
import type { PgUpdateSetSource } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"

import { applicationDeliveries } from "../../../../db/schema/integration.ts"
import { Database } from "../../../foundation/mod.ts"

/** A worker that dies holds its deliveries this long. Longer than any request may take. */
const claimSeconds = 120

/** At most this many of one application at a time, so that a slow one does not hold up the others. */
const atOnceForOne = 5
const atOnce = 50

/** Finished deliveries are looked at when something went wrong, and that is not after months. */
const keepDays = 90

export type ApplicationDeliveryRow = typeof applicationDeliveries.$inferSelect

/** Where deliveries to applications are kept. Who may hear of what is decided by its caller. */
export const makeApplicationDeliveryStore = Effect.gen(function* () {
  const database = yield* Database

  const add = (rows: Array<typeof applicationDeliveries.$inferInsert>) =>
    database
      .query(
        (db) => db.insert(applicationDeliveries).values(rows).onConflictDoNothing(),
        "integration.application_delivery.queue",
      )
      .pipe(Effect.asVoid)

  /** Takes what is due, of every tenant. A claim counts as an attempt, so that none is made without end. */
  const claim = database.query((db) => {
    const due = sql`${applicationDeliveries.status} = 'waiting' and ${applicationDeliveries.nextAttemptAt} <= now()`

    return db
      .update(applicationDeliveries)
      .set({
        attempts: sql`${applicationDeliveries.attempts} + 1`,
        nextAttemptAt: sql`now() + ${claimSeconds} * interval '1 second'`,
      })
      .where(
        sql`${applicationDeliveries.id} in (
            select id from ${applicationDeliveries}
            where ${due} and id in (
              select id from (
                select id, next_attempt_at, row_number() over (
                  partition by application_id order by next_attempt_at, id
                ) as place
                from ${applicationDeliveries} where ${due}
              ) as ranked
              where place <= ${atOnceForOne} order by next_attempt_at, id limit ${atOnce}
            )
            for update skip locked
          )`,
      )
      .returning()
  }, "integration.application_delivery.claim")

  /** Writes what came of an attempt, unless another worker has made a later one. */
  const write = (
    { id, attempts }: ApplicationDeliveryRow,
    values: PgUpdateSetSource<typeof applicationDeliveries>,
  ) =>
    database
      .query(
        (db) =>
          db
            .update(applicationDeliveries)
            .set(values)
            .where(
              and(
                eq(applicationDeliveries.id, id),
                eq(applicationDeliveries.attempts, attempts),
                eq(applicationDeliveries.status, "waiting"),
              ),
            ),
        "integration.application_delivery.finish",
      )
      .pipe(Effect.asVoid)

  const finish = (
    row: ApplicationDeliveryRow,
    status: ApplicationDeliveryRow["status"],
    lastFailure: string | null,
  ) => write(row, { status, finishedAt: sql`now()`, lastFailure })

  const retry = (row: ApplicationDeliveryRow, seconds: number, lastFailure: string) =>
    write(row, { nextAttemptAt: sql`now() + ${seconds} * interval '1 second'`, lastFailure })

  const forgetFinished = database
    .query(
      (db) =>
        db
          .delete(applicationDeliveries)
          .where(lt(applicationDeliveries.finishedAt, sql`now() - ${keepDays} * interval '1 day'`)),
      "integration.application_delivery.forget",
    )
    .pipe(Effect.asVoid)

  const list = ({
    tenantId,
    applicationId,
    status,
  }: {
    readonly tenantId: string
    readonly applicationId: string
    readonly status?: string | undefined
  }) =>
    database.query(
      (db) =>
        db
          .select()
          .from(applicationDeliveries)
          .where(
            and(
              eq(applicationDeliveries.tenantId, tenantId),
              eq(applicationDeliveries.applicationId, applicationId),
              status === undefined ? undefined : eq(applicationDeliveries.status, status),
            ),
          )
          .orderBy(desc(applicationDeliveries.id))
          .limit(100),
      "integration.application_delivery.list",
    )

  /** Starts one that was given up over. False when there is none. */
  const repeat = (tenantId: string, deliveryId: string) =>
    database
      .query(
        (db) =>
          db
            .update(applicationDeliveries)
            .set({ status: "waiting", attempts: 0, finishedAt: null, nextAttemptAt: sql`now()` })
            .where(
              and(
                eq(applicationDeliveries.tenantId, tenantId),
                eq(applicationDeliveries.id, deliveryId),
                eq(applicationDeliveries.status, "given_up"),
              ),
            )
            .returning({ id: applicationDeliveries.id }),
        "integration.application_delivery.repeat",
      )
      .pipe(Effect.map((rows) => rows.length > 0))

  return { add, claim, finish, retry, forgetFinished, list, repeat }
})
