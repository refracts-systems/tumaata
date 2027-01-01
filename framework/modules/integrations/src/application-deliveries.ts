import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"

import { type DatabaseFailure, InstantString, Uuid } from "../../../foundation/mod.ts"
import { Principal } from "../../auth/mod.ts"
import {
  ApplicationListeners,
  AuthorizationCapabilities,
  type AuthorizationDenied,
  AuthorizationService,
  eventName,
  scopedCommand,
} from "../../authorization/mod.ts"
import type { EventConsumer, EventEnvelopeContract } from "../../messaging/mod.ts"
import {
  type ApplicationDeliveryRow,
  makeApplicationDeliveryStore,
} from "./application-deliveries-store.ts"
import type { WebhookSigner } from "./webhook-signature.ts"
import { type WebhookAnswer, WebhookTransport } from "./webhook-transport.ts"

/** The wait after each attempt, as Standard Webhooks proposes. The tenth attempt is the last, after three days. */
const waitsInSeconds = [5, 300, 1800, 7200, 18_000, 36_000, 50_400, 72_000, 86_400]

export const ApplicationDeliveryStatus = Schema.Literals([
  "waiting",
  "delivered",
  "given_up",
  "ended",
])

export const ApplicationDelivery = Schema.Struct({
  id: Uuid,
  applicationId: Uuid,
  eventId: Uuid,
  event: Schema.String,
  object: Schema.String,
  objectId: Uuid,
  legalEntityId: Schema.NullOr(Uuid),
  occurredAt: InstantString,
  status: ApplicationDeliveryStatus,
  attempts: Schema.Int,
  /** Null when it is finished. */
  nextAttemptAt: Schema.NullOr(InstantString),
  lastFailure: Schema.NullOr(Schema.String),
})

export type ApplicationDelivery = Schema.Schema.Type<typeof ApplicationDelivery>

const Scoped = { principal: Principal, tenantId: Uuid }

export const ListApplicationDeliveriesInput = Schema.Struct({
  ...Scoped,
  applicationId: Uuid,
  status: Schema.optionalKey(ApplicationDeliveryStatus),
})

export const RepeatApplicationDeliveryInput = Schema.Struct({ ...Scoped, deliveryId: Uuid })

/** There is none with this id that has been given up. */
export class ApplicationDeliveryNotGivenUp extends Schema.TaggedError<ApplicationDeliveryNotGivenUp>()(
  "ApplicationDeliveryNotGivenUp",
  { tenantId: Schema.String, deliveryId: Schema.String },
) {}

/** What an application is sent: which event, about what, and nothing of the content, which it reads itself. */
const bodyOf = (row: ApplicationDeliveryRow) =>
  JSON.stringify({
    specversion: "1.0",
    id: row.eventId,
    source: `urn:tumaata:tenant:${row.tenantId}`,
    type: row.event,
    subject: `${row.object}/${row.objectId}`,
    time: row.occurredAt.toISOString(),
    datacontenttype: "application/json",
    data: { tenantId: row.tenantId, legalEntityId: row.legalEntityId },
  })

/** What an answer means: taken, wrong for good, or worth another try. */
const failureOf = (answer: WebhookAnswer) => {
  if (answer.kind === "unreachable") return { failure: answer.reason, lasting: false, wait: 0 }

  if (answer.status >= 200 && answer.status < 300) return undefined

  return {
    failure: `http_${answer.status}`,
    // 410 is how a server says that it wants no more of this.
    lasting: answer.status === 410,
    wait: answer.retryAfterSeconds ?? 0,
  }
}

const makeApplicationDeliveryService = Effect.gen(function* () {
  const store = yield* makeApplicationDeliveryStore
  const listeners = yield* ApplicationListeners
  const authorized = scopedCommand(yield* AuthorizationService)
  const offered = new Map(listeners.offered.map((event) => [event.name, event]))

  /** Keeps a delivery for each application that hears of the event, in the transaction of the consumer. */
  const queue = Effect.fn("ApplicationDeliveryService.queue")(function* (
    event: EventEnvelopeContract,
  ) {
    const { tenantId, eventId, legalEntityId } = event
    const name = eventName({ id: event.eventType, version: event.eventVersion })
    const about = offered.get(name)

    if (about === undefined) return

    const told = yield* listeners.listening({ tenantId, event: name, legalEntityId })

    if (told.length === 0) return

    yield* store.add(
      told.map(({ applicationId }) => ({
        tenantId,
        applicationId,
        eventId,
        event: name,
        object: about.object,
        objectId: event.aggregateId,
        legalEntityId,
        occurredAt: new Date(event.occurredAt),
      })),
    )
  })

  const attempt = Effect.fnUntraced(function* (signer: WebhookSigner, row: ApplicationDeliveryRow) {
    const { applicationId, attempts } = row

    // Removed or changed since the event: what it may no longer hear does not leave.
    const [told] = yield* listeners.listening(row, applicationId)

    if (told === undefined) return yield* store.finish(row, "ended", null)

    const body = bodyOf(row)

    const signature = yield* signer.sign({
      endpointId: applicationId,
      messageId: row.eventId,
      timestamp: Math.floor((yield* Clock.currentTimeMillis) / 1_000),
      body,
    })

    const transport = yield* WebhookTransport

    const answer = yield* transport.post({
      url: told.deliverTo,
      headers: { ...signature, "content-type": "application/cloudevents+json" },
      body,
    })

    const failed = failureOf(answer)

    if (failed === undefined) return yield* store.finish(row, "delivered", null)

    const wait = waitsInSeconds[attempts - 1]

    if (failed.lasting || wait === undefined) {
      return yield* store.finish(row, "given_up", failed.failure)
    }

    // A tenth more or less, so that what failed together does not come back together.
    const spread = wait * (yield* Random.nextBetween(0.9, 1.1))
    const seconds = Math.ceil(Math.max(spread, Math.min(failed.wait, 86_400)))

    yield* store.retry(row, seconds, failed.failure)
  })

  /** Sends what is due once, for every tenant. Tells how many it tried. */
  const sendDue = Effect.fn("ApplicationDeliveryService.sendDue")(function* (
    signer: WebhookSigner,
  ) {
    const claimed = yield* store.claim

    yield* Effect.forEach(
      claimed,
      (row) =>
        attempt(signer, row).pipe(
          // It is due again when the claim runs out.
          Effect.catch((error) =>
            Effect.logError("application delivery failed", row.id, error._tag),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    )

    return claimed.length
  })

  const list = Effect.fn("ApplicationDeliveryService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListApplicationDeliveriesInput>,
  ) {
    const decoded = yield* authorized(
      ListApplicationDeliveriesInput,
      AuthorizationCapabilities.tenantMembershipRead,
    )(input)

    const rows = yield* store.list(decoded)

    return yield* Schema.decodeUnknownEffect(Schema.Array(ApplicationDelivery))(
      rows.map((row) => ({
        ...row,
        occurredAt: row.occurredAt.toISOString(),
        nextAttemptAt: row.status === "waiting" ? row.nextAttemptAt.toISOString() : null,
      })),
    )
  })

  /** Tries one that was given up again, from the first wait on. */
  const repeat = Effect.fn("ApplicationDeliveryService.repeat")(function* (
    input: Schema.Codec.Encoded<typeof RepeatApplicationDeliveryInput>,
  ) {
    const { tenantId, deliveryId } = yield* authorized(
      RepeatApplicationDeliveryInput,
      AuthorizationCapabilities.capabilityGrant,
    )(input)

    if (!(yield* store.repeat(tenantId, deliveryId))) {
      return yield* Effect.fail(new ApplicationDeliveryNotGivenUp({ tenantId, deliveryId }))
    }
  })

  return { queue, sendDue, forgetFinished: store.forgetFinished, list, repeat }
})

export type ApplicationDeliveryService = Effect.Success<typeof makeApplicationDeliveryService>

export type ApplicationDeliveryFailure =
  | ApplicationDeliveryNotGivenUp
  | AuthorizationDenied
  | DatabaseFailure
  | Schema.SchemaError

export const ApplicationDeliveryService = Context.Service<ApplicationDeliveryService>(
  "tumaata/ApplicationDeliveryService",
)

/** Hears the offered events for all applications. What is older than an hour at its first start is left. */
export const applicationEventConsumer = (
  events: EventConsumer<unknown, ApplicationDeliveryService>["events"],
) =>
  ({
    consumerId: "integrations.application-events.v1",
    events,
    replayWindowMs: 60 * 60 * 1_000,
    handle: (event) =>
      Effect.flatMap(ApplicationDeliveryService, (deliveries) => deliveries.queue(event)),
  }) satisfies EventConsumer<unknown, ApplicationDeliveryService>

export const ApplicationDeliveriesLive = Layer.effect(
  ApplicationDeliveryService,
  makeApplicationDeliveryService,
)
