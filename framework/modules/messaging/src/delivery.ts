import { and, eq, gt, notExists, or, sql, type SQL } from "drizzle-orm"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

import { consumerReceipts, eventOutbox } from "../../../../db/schema/messaging.ts"
import {
  Database,
  DatabaseFailure,
  type DatabaseService,
  type DrizzleDatabase,
  Uuid,
} from "../../../foundation/mod.ts"
import { type EventEnvelope, MessagingService } from "./contract.ts"
import { EventDeliveryStateAhead } from "./errors.ts"

/** The one PgQue queue. The migration that installs PgQue creates it. */
const queue = "tumaata_events"

/** The wait before a failed event is tried again. After five retries it is a dead letter. */
const retryAfter = "1 minute"

/** One pass ends after this many batches, so no consumer keeps the others waiting. */
const maxBatches = 100

/**
 * A module's subscription to committed events. `handle` must be PostgreSQL-local: it commits with
 * its receipt, so a repeated delivery changes nothing. Consumers must not depend on event order.
 */
export interface EventConsumer<E, R> {
  /** Stable: it names the position in PgQue and the receipts. */
  readonly consumerId: string
  readonly events: ReadonlyArray<{ readonly id: string; readonly version: number }>
  /** How far back a first registration looks in the outbox for events without a receipt. */
  readonly replayWindowMs: number
  readonly handle: (event: EventEnvelope) => Effect.Effect<unknown, E, R>
}

// PgQue's reader role is not limited to a tenant, so an entry names an event and never describes it.
const Entry = Schema.fromJsonString(Schema.Struct({ tenantId: Uuid, eventId: Uuid }))

const BatchRows = Schema.Array(Schema.Struct({ batch: Schema.NullOr(Schema.String) }))

const EntryRows = Schema.Array(
  Schema.Struct({ id: Schema.String, type: Schema.String, data: Schema.String }),
)

const StatusRows = Schema.Array(
  Schema.Struct({
    tickAgeSeconds: Schema.Number,
    queueBytes: Schema.Number,
    deadLetters: Schema.Number,
    consumers: Schema.Array(
      Schema.Struct({
        consumerId: Schema.String,
        lagSeconds: Schema.Number,
        pendingEvents: Schema.Number,
      }),
    ),
  }),
)

const typeOf = (event: { readonly id: string; readonly version: number }) =>
  `${event.id}@${event.version}`

const failureName = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause)

  return Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag)
    ? error._tag
    : "Defect"
}

/** Sends the outbox rows that match to PgQue, in the caller's transaction. */
export const publishEvents = (
  database: DatabaseService,
  where: (db: DrizzleDatabase) => SQL | undefined,
) =>
  database
    .query(
      (db) =>
        db
          .select({
            sent: sql<string>`count(pgque.send(
              ${queue},
              ${eventOutbox.eventType} || '@' || ${eventOutbox.eventVersion},
              jsonb_build_object('tenantId', ${eventOutbox.tenantId}, 'eventId', ${eventOutbox.id})
            ))`,
          })
          .from(eventOutbox)
          .where(where(db)),
      "messaging.delivery.publish",
    )
    .pipe(Effect.map((rows) => Number(rows[0]?.sent ?? 0)))

/** Delivers committed events to their consumers through PgQue (ADR-0182). */
export const makeEventDeliveryService = Effect.gen(function* () {
  const database = yield* Database
  const messaging = yield* MessagingService

  const read = <S extends Schema.ConstraintDecoder<unknown>>(
    schema: S,
    query: SQL,
    operation: string,
  ) =>
    database
      .query((db) => db.execute(query), operation)
      .pipe(
        Effect.flatMap((rows) => Schema.decodeUnknownEffect(schema)([...rows])),
        Effect.catchTag("SchemaError", (cause) =>
          Effect.fail(new DatabaseFailure({ operation, cause })),
        ),
      )

  const run = (query: SQL, operation: string) =>
    database.query((db) => db.execute(query), operation).pipe(Effect.asVoid)

  /**
   * Refuses a database whose PgQue state comes from a server with higher transaction ids, as a
   * logical restore leaves it: PgQue would skip new events for good and report nothing.
   */
  const verify = Effect.fn("EventDeliveryService.verify")(function* () {
    const [state] = yield* read(
      Schema.Array(Schema.Struct({ ahead: Schema.Boolean })),
      sql`select coalesce(bool_or(pg_snapshot_xmax(tick_snapshot) > pg_current_xact_id()), false)
        as ahead from pgque.tick`,
      "messaging.delivery.verify",
    )

    if (state?.ahead !== false) return yield* Effect.fail(new EventDeliveryStateAhead({ queue }))
  })

  /**
   * Subscribes a consumer; again is a no-op. A new subscription starts at the current position, so
   * the events before it are sent again from the outbox. That also rebuilds PgQue after a restore.
   */
  const register = Effect.fn("EventDeliveryService.register")(function* <E, R>(
    consumer: EventConsumer<E, R>,
  ) {
    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [subscription] = yield* read(
          Schema.Array(Schema.Struct({ created: Schema.Number })),
          sql`select pgque.subscribe(${queue}, ${consumer.consumerId}) as created`,
          "messaging.delivery.subscribe",
        )

        if (subscription?.created !== 1) return { registered: false, replayed: 0 }

        const since = sql`now() - ${consumer.replayWindowMs} * interval '1 millisecond'`

        const replayed = yield* publishEvents(database, (db) =>
          and(
            or(
              ...consumer.events.map((event) =>
                and(
                  eq(eventOutbox.eventType, event.id),
                  eq(eventOutbox.eventVersion, event.version),
                ),
              ),
            ),
            gt(eventOutbox.occurredAt, since),
            notExists(
              db
                .select({ one: sql`1` })
                .from(consumerReceipts)
                .where(
                  and(
                    eq(consumerReceipts.tenantId, eventOutbox.tenantId),
                    eq(consumerReceipts.eventId, eventOutbox.id),
                    eq(consumerReceipts.consumerId, consumer.consumerId),
                  ),
                ),
            ),
          ),
        )

        return { registered: true, replayed }
      }),
      "messaging.delivery.register",
    )
  })

  /** Runs one entry; the name of the failure when it must be tried again. */
  const consume = <E, R>(
    consumer: EventConsumer<E, R>,
    entry: { readonly type: string; readonly data: string },
  ) =>
    Effect.gen(function* () {
      if (!consumer.events.some((event) => typeOf(event) === entry.type)) return null

      const { tenantId, eventId } = yield* Schema.decodeUnknownEffect(Entry)(entry.data)
      const event = yield* messaging.getEvent({ tenantId, eventId })

      // The tenant was deleted with its outbox: there is nothing left to do.
      if (event === undefined) return null

      yield* messaging.consumeOnce(
        { tenantId, eventId, consumerId: consumer.consumerId },
        consumer.handle(event),
      )

      return null
    }).pipe(Effect.catchCause((cause) => Effect.succeed(failureName(cause))))

  /** One worker at a time opens or closes a consumer's batch, so none reads a closed one. */
  const withBatchLock = <A, E, R>(
    consumerId: string,
    operation: string,
    use: Effect.Effect<A, E, R>,
  ) =>
    database.withTransaction(
      run(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${queue}:${consumerId}`}, 0))`,
        "messaging.delivery.lock",
      ).pipe(Effect.andThen(use)),
      operation,
    )

  const openBatch = (consumerId: string) =>
    withBatchLock(
      consumerId,
      "messaging.delivery.open",
      Effect.gen(function* () {
        const [next] = yield* read(
          BatchRows,
          sql`select pgque.next_batch(${queue}, ${consumerId})::text as batch`,
          "messaging.delivery.next",
        )

        const batch = next?.batch ?? null

        if (batch === null) return null

        const entries = yield* read(
          EntryRows,
          sql`select ev_id::text as id, ev_type as type, ev_data as data
            from pgque.get_batch_events(${batch}::bigint) order by ev_id`,
          "messaging.delivery.batch",
        )

        return { batch, entries }
      }),
    )

  const closeBatch = (
    consumerId: string,
    batch: string,
    failures: ReadonlyArray<{ readonly id: string; readonly reason: string }>,
  ) =>
    withBatchLock(
      consumerId,
      "messaging.delivery.finish",
      Effect.gen(function* () {
        const open = yield* read(
          Schema.Array(Schema.Struct({ queue: Schema.String })),
          sql`select queue_name as queue from pgque.get_batch_info(${batch}::bigint)
            where queue_name is not null`,
          "messaging.delivery.open-batch",
        )

        // Another worker had the same batch and closed it, with the retries that it needed.
        if (open.length === 0) return

        for (const { id, reason } of failures) {
          yield* run(
            sql`select pgque.nack(
              ${batch}::bigint,
              jsonb_populate_record(null::pgque.message, jsonb_build_object('msg_id', ${id}::text)),
              ${retryAfter}::interval,
              ${reason}
            )`,
            "messaging.delivery.retry",
          )
        }

        yield* run(
          sql`select pgque.finish_batch(${batch}::bigint)`,
          "messaging.delivery.acknowledge",
        )
      }),
    )

  /**
   * Delivers the waiting batches of one consumer. Each event commits on its own; the batch is then
   * acknowledged together with the retries of the events that failed. A worker that dies before
   * that gets the batch again, and so may a second worker, which the receipts make harmless.
   */
  const deliver = Effect.fn("EventDeliveryService.deliver")(function* <E, R>(
    consumer: EventConsumer<E, R>,
  ) {
    let delivered = 0
    let failed = 0

    for (let pass = 0; pass < maxBatches; pass += 1) {
      const open = yield* openBatch(consumer.consumerId)

      if (open === null) break

      const { batch, entries } = open
      const failures: Array<{ readonly id: string; readonly reason: string }> = []

      for (const entry of entries) {
        const reason = yield* consume(consumer, entry)

        if (reason === null) continue
        failures.push({ id: entry.id, reason })
        yield* Effect.logError("event consumer failed", consumer.consumerId, entry.data, reason)
      }

      yield* closeBatch(consumer.consumerId, batch, failures)

      delivered += entries.length - failures.length
      failed += failures.length
    }

    return { delivered, failed }
  })

  // Several workers may call these; the lock lets one of them work and the others pass.
  const alone = (call: SQL, operation: string) =>
    read(
      Schema.Array(Schema.Struct({ result: Schema.NullOr(Schema.String) })),
      sql`select case when pg_try_advisory_xact_lock(hashtextextended(${queue}, 0))
        then ${call} end::text as result`,
      operation,
    ).pipe(Effect.map((rows) => Number(rows[0]?.result ?? 0)))

  /** Closes the current batch, so that consumers see the events before it. */
  const tick = alone(sql`pgque.ticker()`, "messaging.delivery.tick").pipe(Effect.asVoid)

  /** Brings due retries back and rotates the event tables. */
  const maintain = Effect.gen(function* () {
    // PgQue moves at most ten retries a call.
    for (let moved = 1, pass = 0; moved > 0 && pass < maxBatches; pass += 1) {
      moved = yield* alone(sql`pgque.maint_retry_events()`, "messaging.delivery.requeue")
    }

    yield* alone(sql`pgque.maint()`, "messaging.delivery.maintain")
    // The second step must see the first one committed.
    yield* alone(sql`pgque.maint_rotate_tables_step2()`, "messaging.delivery.rotate")
  })

  /** What an operator watches. A consumer that stopped keeps its lag growing and blocks rotation. */
  const status = read(
    StatusRows,
    sql`select
      coalesce((
        select extract(epoch from now() - max(tick_time))
        from pgque.tick join pgque.queue on queue_id = tick_queue where queue_name = ${queue}
      ), 0)::float8 as "tickAgeSeconds",
      (
        select coalesce(sum(pg_total_relation_size(oid)), 0)
        from pg_class where relnamespace = 'pgque'::regnamespace and relkind = 'r'
      )::float8 as "queueBytes",
      (select count(*) from pgque.dead_letter)::int as "deadLetters",
      (
        select coalesce(jsonb_agg(jsonb_build_object(
          'consumerId', consumer_name,
          'lagSeconds', extract(epoch from coalesce(lag, interval '0')),
          'pendingEvents', coalesce(pending_events, 0)
        ) order by consumer_name), '[]')
        from pgque.get_consumer_info(${queue})
      ) as consumers`,
    "messaging.delivery.status",
  ).pipe(Effect.map((rows) => rows[0]!))

  return { verify, register, deliver, tick, maintain, status }
})

export type EventDeliveryService = Effect.Success<typeof makeEventDeliveryService>

export const EventDeliveryService = Context.Service<EventDeliveryService>(
  "tumaata/EventDeliveryService",
)

export const EventDeliveryLive = Layer.effect(EventDeliveryService, makeEventDeliveryService)
