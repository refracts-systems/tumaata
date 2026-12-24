import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { Sql } from "postgres"

import { Database, type DatabaseService, uuidv7 } from "../../../framework/foundation/mod.ts"
import {
  type EventConsumer,
  EventDeliveryLive,
  EventDeliveryService,
  type EventEnvelopeContract,
  MessagingLive,
  MessagingService,
} from "../../../framework/modules/messaging/mod.ts"
import { makePostgresDatabase, runMigrations } from "../../../framework/platform/mod.ts"
import { withTemporaryDatabase } from "../../../tests/support/postgres-database.ts"
import { rebuildEventDelivery } from "../migrator/rebuild-event-delivery.ts"

const databaseUrl = process.env["DATABASE_URL"]
const hour = 60 * 60 * 1_000

const rows = <Row extends object>(query: PromiseLike<ReadonlyArray<Row>>) =>
  Effect.promise(async () => await query)

const addTenant = (client: Sql) =>
  rows(client<{ id: string }[]>`
    insert into auth.tenants (slug) values (${uuidv7()}) returning id
  `).pipe(Effect.map(([tenant]) => tenant!.id))

const eventOf = (tenantId: string, occurredAt = new Date()) => ({
  eventId: uuidv7(),
  eventType: "test.thing.happened",
  eventVersion: 1,
  tenantId,
  aggregateType: "test.thing",
  aggregateId: uuidv7(),
  commandId: uuidv7(),
  correlationId: uuidv7(),
  causationId: null,
  idempotencyKey: uuidv7(),
  actorPrincipalId: "user-1",
  occurredAt: occurredAt.toISOString(),
  payload: { secret: "a tenant's business" },
})

/** A consumer that remembers the events it handled, and fails for those it is told to. */
const makeConsumer = (consumerId: string, failing: ReadonlySet<string> = new Set()) => {
  const handled: Array<string> = []

  const consumer: EventConsumer<"refused", never> = {
    consumerId,
    events: [{ id: "test.thing.happened", version: 1 }],
    replayWindowMs: 24 * hour,
    handle: (event: EventEnvelopeContract) =>
      failing.has(event.eventId)
        ? Effect.fail("refused" as const)
        : Effect.sync(() => handled.push(event.eventId)),
  }

  return { handled, consumer }
}

const withDelivery = <A, E>(
  use: (
    client: Sql,
    close: Effect.Effect<void, unknown, EventDeliveryService>,
  ) => Effect.Effect<A, E, EventDeliveryService | MessagingService | DatabaseService>,
) =>
  withTemporaryDatabase(databaseUrl!, (client) =>
    Effect.gen(function* () {
      yield* runMigrations(client)

      const database = Layer.succeed(Database, makePostgresDatabase(client))
      const messaging = MessagingLive.pipe(Layer.provideMerge(database))
      const services = EventDeliveryLive.pipe(Layer.provideMerge(messaging))

      /** Closes the batch now, without waiting for the next tick to fall due. */
      const close = Effect.suspend(() =>
        rows(client`select pgque.force_next_tick('tumaata_events')`),
      ).pipe(Effect.andThen(Effect.flatMap(EventDeliveryService, (delivery) => delivery.tick)))

      return yield* use(client, close).pipe(Effect.provide(services))
    }),
  )

it.effect.skipIf(databaseUrl === undefined)(
  "delivers a committed event once per consumer, and a rolled back one never",
  () =>
    withDelivery((client, close) =>
      Effect.gen(function* () {
        const tenantId = yield* addTenant(client)
        const delivery = yield* EventDeliveryService
        const messaging = yield* MessagingService
        const database = yield* Database
        const [first, second] = [makeConsumer("test.first"), makeConsumer("test.second")]

        yield* delivery.register(first.consumer)
        yield* delivery.register(second.consumer)

        const event = eventOf(tenantId)
        const appended = yield* messaging.append(event)
        assert.isNotNull(appended.publishedAt)
        yield* messaging.append(event)

        yield* database
          .withTransaction(
            messaging.append(eventOf(tenantId)).pipe(Effect.andThen(Effect.fail("rolled back"))),
          )
          .pipe(Effect.flip)

        // The queue names the event; it never carries a tenant's business.
        const entries = yield* rows(client<{ data: string }[]>`
          select ev_data as data from pgque.event_template
        `)

        assert.deepStrictEqual(
          entries.map((entry) => JSON.parse(entry.data)),
          [{ tenantId, eventId: event.eventId }],
        )

        // One worker stopped after the effect and before the acknowledgement.
        yield* messaging.consumeOnce(
          { tenantId, eventId: event.eventId, consumerId: "test.first" },
          first.consumer.handle(appended),
        )

        yield* close
        yield* Effect.all([delivery.tick, delivery.tick], { concurrency: "unbounded" })
        // Two workers deliver to the same consumer at once.
        yield* Effect.all(
          [
            delivery.deliver(first.consumer),
            delivery.deliver(second.consumer),
            delivery.deliver(second.consumer),
          ],
          { concurrency: "unbounded" },
        )
        yield* close
        yield* delivery.deliver(second.consumer)

        assert.deepStrictEqual(first.handled, [event.eventId])
        assert.deepStrictEqual([...new Set(second.handled)], [event.eventId])

        const [receipts] = yield* rows(client<{ count: number }[]>`
          select count(*)::int as count from messaging.consumer_receipts
        `)

        assert.strictEqual(receipts!.count, 2)
      }),
    ),
  60_000,
)

it.effect.skipIf(databaseUrl === undefined)(
  "sets a failing event aside after its retries while later events go on",
  () =>
    withDelivery((client, close) =>
      Effect.gen(function* () {
        const tenantId = yield* addTenant(client)
        const delivery = yield* EventDeliveryService
        const messaging = yield* MessagingService
        const [bad, good] = [eventOf(tenantId), eventOf(tenantId)]
        const { consumer, handled } = makeConsumer("test.picky", new Set([bad.eventId]))

        yield* delivery.register(consumer)
        yield* messaging.append(bad)
        yield* messaging.append(good)
        yield* close

        assert.deepStrictEqual(yield* delivery.deliver(consumer), { delivered: 1, failed: 1 })
        assert.deepStrictEqual(handled, [good.eventId])

        for (let retry = 1; retry <= 5; retry += 1) {
          assert.strictEqual((yield* delivery.status).deadLetters, 0)
          yield* rows(client`update pgque.retry_queue set ev_retry_after = now() returning ev_id`)
          yield* delivery.maintain
          yield* close
          assert.strictEqual((yield* delivery.deliver(consumer)).failed, 1)
        }

        const status = yield* delivery.status
        assert.strictEqual(status.deadLetters, 1)
        assert.deepStrictEqual(
          status.consumers.map((found) => [found.consumerId, found.pendingEvents]),
          [["test.picky", 0]],
        )
        assert.deepStrictEqual(handled, [good.eventId])

        // ---- An operator gives the event up, then the consumer. Both are recorded, and stay so.
        const [dead] = yield* rows(client<{ id: string }[]>`
          select dl_id::text as id from pgque.dead_letter
        `)

        const refused = (query: PromiseLike<unknown>) =>
          Effect.tryPromise({ try: async () => await query, catch: String }).pipe(Effect.flip)

        const closeLetter = (id: string, reason: string) =>
          client`select messaging.close_dead_letter(${id}, 'Siti', ${reason})`

        const remove = (consumerId: string) =>
          client`select messaging.remove_event_consumer(${consumerId}, 'Siti', 'Retired')`

        assert.include(yield* refused(remove("test.picky")), "still has dead letters")
        assert.include(yield* refused(closeLetter(dead!.id, " ")), "reason_check")
        assert.strictEqual((yield* delivery.status).deadLetters, 1)

        yield* rows(closeLetter(dead!.id, "Sent by hand"))
        assert.strictEqual((yield* delivery.status).deadLetters, 0)
        assert.include(yield* refused(closeLetter(dead!.id, "Again")), "does not exist")

        yield* rows(remove("test.picky"))
        assert.deepStrictEqual((yield* delivery.status).consumers, [])
        assert.include(yield* refused(remove("test.picky")), "does not exist")

        const actions = yield* rows(client<
          { action: string; consumer: string; entry: string | null; reason: string }[]
        >`
          select action, consumer_id as consumer, entry, reason
          from messaging.delivery_operator_actions order by id
        `)

        assert.deepStrictEqual(
          actions.map(({ entry, ...action }) => ({
            ...action,
            entry: entry === null ? null : JSON.parse(entry),
          })),
          [
            {
              action: "dead_letter_closed",
              consumer: "test.picky",
              entry: { tenantId, eventId: bad.eventId },
              reason: "Sent by hand",
            },
            { action: "consumer_removed", consumer: "test.picky", entry: null, reason: "Retired" },
          ],
        )

        for (const change of [
          client`update messaging.delivery_operator_actions set reason = 'Other'`,
          client`delete from messaging.delivery_operator_actions`,
          client`truncate messaging.delivery_operator_actions`,
        ]) {
          assert.include(yield* refused(change), "append-only")
        }
      }),
    ),
  60_000,
)

it.effect.skipIf(databaseUrl === undefined)(
  "reads an event only in the tenant its entry names",
  () =>
    withDelivery((client, close) =>
      Effect.gen(function* () {
        const [tenantId, otherTenantId] = [yield* addTenant(client), yield* addTenant(client)]
        const delivery = yield* EventDeliveryService
        const event = eventOf(tenantId)

        yield* (yield* MessagingService).append(event)
        const { consumer, handled } = makeConsumer("test.other")
        yield* delivery.register({ ...consumer, replayWindowMs: 0 })

        const forged = JSON.stringify({ tenantId: otherTenantId, eventId: event.eventId })
        yield* rows(client`
          select pgque.send('tumaata_events', 'test.thing.happened@1', ${forged}::text)
        `)
        yield* close
        yield* delivery.deliver(consumer)

        // Only the real entry was handled.
        assert.deepStrictEqual(handled, [event.eventId])

        const receipts = yield* rows(client`
          select 1 from messaging.consumer_receipts where tenant_id = ${otherTenantId}
        `)

        assert.strictEqual(receipts.length, 0)
      }),
    ),
  60_000,
)

it.effect.skipIf(databaseUrl === undefined)(
  "refuses a restored queue, and after a rebuild sends every event without a receipt",
  () =>
    withDelivery((client, close) =>
      Effect.gen(function* () {
        const tenantId = yield* addTenant(client)
        const delivery = yield* EventDeliveryService
        const messaging = yield* MessagingService
        const { consumer, handled } = makeConsumer("test.restored")
        const [done, waiting] = [eventOf(tenantId), eventOf(tenantId)]
        const old = eventOf(tenantId, new Date(Date.now() - 48 * hour))

        yield* delivery.register(consumer)
        assert.deepStrictEqual(yield* delivery.register(consumer), {
          registered: false,
          replayed: 0,
        })

        yield* messaging.append(done)
        yield* close
        yield* delivery.deliver(consumer)
        yield* messaging.append(waiting)
        yield* messaging.append(old)
        yield* delivery.verify()

        // What a dump from a busier server leaves in a new one.
        yield* rows(client`
          update pgque.tick set tick_snapshot = '900000000:900000000:' returning tick_id
        `)
        assert.strictEqual(
          (yield* delivery.verify().pipe(Effect.flip))._tag,
          "EventDeliveryStateAhead",
        )

        yield* rebuildEventDelivery(client)
        yield* delivery.verify()
        assert.deepStrictEqual(yield* delivery.register(consumer), {
          registered: true,
          replayed: 1,
        })
        yield* close
        yield* delivery.deliver(consumer)

        assert.deepStrictEqual(handled, [done.eventId, waiting.eventId])
      }),
    ),
  60_000,
)
