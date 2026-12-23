import * as Effect from "effect/Effect"

import { EventDeliveryService } from "../../../framework/modules/messaging/mod.ts"
import { escalationEmailConsumer } from "../../modules/communication/mod.ts"

/** Every consumer of committed events. A module adds its own here. */
const consumers = [escalationEmailConsumer] as const

const alertLagSeconds = 300

/** Refuses a restored PgQue, then subscribes every consumer; a new one catches up from the outbox. */
export const prepareEventDelivery = Effect.fn("EventDelivery.prepare")(function* () {
  const delivery = yield* EventDeliveryService

  yield* delivery.verify()

  for (const consumer of consumers) {
    const { registered, replayed } = yield* delivery.register(consumer)

    if (registered) {
      yield* Effect.logInfo("event consumer registered", {
        consumer: consumer.consumerId,
        replayed,
      })
    }
  }
})

/** One pass: closes a batch and delivers what waits. One failing consumer does not stop another. */
export const runEventDeliveryOnce = Effect.fn("EventDelivery.runOnce")(function* () {
  const delivery = yield* EventDeliveryService

  yield* delivery.tick

  for (const consumer of consumers) {
    yield* delivery
      .deliver(consumer)
      .pipe(
        Effect.catch((error) =>
          Effect.logError("event delivery failed", consumer.consumerId, error._tag),
        ),
      )
  }
})

/** Brings retries back, rotates the tables, and reports what an operator watches. */
export const maintainEventDelivery = Effect.fn("EventDelivery.maintain")(function* () {
  const delivery = yield* EventDeliveryService

  yield* delivery.maintain

  const status = yield* delivery.status

  const needsOperator =
    status.deadLetters > 0 ||
    status.tickAgeSeconds > alertLagSeconds ||
    status.consumers.some((consumer) => consumer.lagSeconds > alertLagSeconds)

  yield* needsOperator
    ? Effect.logWarning("event delivery needs an operator", status)
    : Effect.logInfo("event delivery", status)
})
