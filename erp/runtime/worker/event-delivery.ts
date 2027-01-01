import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import type * as Schema from "effect/Schema"

import type { DatabaseFailure } from "../../../framework/foundation/mod.ts"

import {
  type EventConsumer,
  EventDeliveryService,
} from "../../../framework/modules/messaging/mod.ts"
import {
  ApplicationDeliveryService,
  applicationEventConsumer,
  webhookSignerOf,
  WebhookKeyInvalid,
  type WebhookSigner,
} from "../../../framework/modules/integrations/mod.ts"
import { eventsForApplications } from "../application-events.ts"
import type { RuntimeEnvironment, TumaataRuntimeConfiguration } from "../config.ts"
import {
  escalationEmailConsumer,
  type EscalationEmailService,
} from "../../modules/communication/mod.ts"

type ConsumerFailure = DatabaseFailure | Schema.SchemaError

/** Every consumer of committed events. A module adds its own here. */
const consumers: ReadonlyArray<
  EventConsumer<ConsumerFailure, EscalationEmailService | ApplicationDeliveryService>
> = [escalationEmailConsumer, applicationEventConsumer(eventsForApplications)]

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
  yield* Effect.flatMap(ApplicationDeliveryService, ({ forgetFinished }) => forgetFinished)

  const status = yield* delivery.status

  const needsOperator =
    status.deadLetters > 0 ||
    status.tickAgeSeconds > alertLagSeconds ||
    status.consumers.some((consumer) => consumer.lagSeconds > alertLagSeconds)

  yield* needsOperator
    ? Effect.logWarning("event delivery needs an operator", status)
    : Effect.logInfo("event delivery", status)
})

/**
 * The signer of a deployment that tells applications of events, and undefined for one that does not. A public
 * key without its secret, or the other way around, is a mistake: applications could then check nothing.
 */
export const readApplicationEventSigner = Effect.fnUntraced(function* (
  environment: RuntimeEnvironment,
  { applicationEventKeys = [] }: TumaataRuntimeConfiguration,
) {
  const secrets = (environment.get("TUMAATA_APPLICATION_EVENTS_SECRET_KEYS") ?? "")
    .split(/\s+/)
    .filter((secret) => secret !== "")

  if (secrets.length === 0 && applicationEventKeys.length === 0) return undefined

  const signer = yield* webhookSignerOf(secrets.map((secret) => Redacted.make(secret)))

  return signer.publicKeys.every((key) => applicationEventKeys.includes(key))
    ? signer
    : yield* Effect.fail(new WebhookKeyInvalid())
})

/** Sends what is due to applications, until nothing is. */
export const sendApplicationEventsOnce = Effect.fn("EventDelivery.sendToApplications")(function* (
  signer: WebhookSigner,
) {
  const deliveries = yield* ApplicationDeliveryService
  let sent = yield* deliveries.sendDue(signer)

  while (sent > 0) sent = yield* deliveries.sendDue(signer)
})
