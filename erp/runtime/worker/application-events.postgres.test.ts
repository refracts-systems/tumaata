import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"

import { uuidv7 } from "../../../framework/foundation/mod.ts"
import { AuthorizationCapabilities } from "../../../framework/modules/authorization/mod.ts"
import { makeWebhookKey, WebhookTransport } from "../../../framework/modules/integrations/mod.ts"
import { MessagingService } from "../../../framework/modules/messaging/mod.ts"
import { accessFixture } from "../../../tests/support/access-fixture.ts"
import { makeKey } from "../../../tests/support/application-key.ts"
import { withTemporaryDatabase } from "../../../tests/support/postgres-database.ts"
import type { TumaataRuntimeConfiguration } from "../config.ts"
import { serviceLayers } from "../layers.ts"
import {
  maintainEventDelivery,
  prepareEventDelivery,
  readApplicationEventSigner,
  runEventDeliveryOnce,
  sendApplicationEventsOnce,
} from "./event-delivery.ts"

const databaseUrl = process.env["DATABASE_URL"]

const configurationWith = (...applicationEventKeys: string[]): TumaataRuntimeConfiguration => ({
  deploymentProfile: "entry",
  authentication: { profile: "transitional-local" },
  applicationEventKeys,
})

const secretsOf = (value: string | undefined) => ({
  get: (name: string) => (name === "TUMAATA_APPLICATION_EVENTS_SECRET_KEYS" ? value : undefined),
})

// ADR-0312, decision 5: applications would otherwise get what they cannot check.
it.effect("sends nothing without keys, and does not start with half a pair", () =>
  Effect.gen(function* () {
    const { secret, publicKey } = yield* makeWebhookKey
    const other = yield* makeWebhookKey
    const text = Redacted.value(secret)

    assert.isUndefined(yield* readApplicationEventSigner(secretsOf(""), configurationWith()))

    for (const [value, configuration] of [
      [undefined, configurationWith(publicKey)],
      [text, configurationWith()],
      [text, configurationWith(other.publicKey)],
    ] as const) {
      const error = yield* Effect.flip(readApplicationEventSigner(secretsOf(value), configuration))
      assert.strictEqual(error._tag, "WebhookKeyInvalid")
    }

    // The next key is published before it signs.
    const signer = yield* readApplicationEventSigner(
      secretsOf(text),
      configurationWith(publicKey, other.publicKey),
    )

    assert.deepStrictEqual(signer?.publicKeys, [publicKey])
  }),
)

it.live.skipIf(databaseUrl === undefined)("brings a committed event to an application", () =>
  withTemporaryDatabase(databaseUrl!, (client) =>
    Effect.gen(function* () {
      const { applications, allow, as, people, tenantId } = yield* accessFixture(client, ["admin"])
      yield* allow(people.admin, [AuthorizationCapabilities.capabilityGrant])
      const key = yield* makeKey("a")

      yield* applications.install({
        ...as(people.admin),
        manifest: {
          id: "kurir_cepat",
          version: "1.0.0",
          name: "Kurir Cepat",
          scopes: ["sales.order.read"],
          keys: [key.published],
          listens: ["sales.delivery.shipped@1"],
          deliverTo: "https://kurir.example.com/events",
        },
        approvedScopes: [],
        legalEntityIds: null,
        reason: "Kurir untuk pengiriman",
      })

      const { secret, publicKey } = yield* makeWebhookKey
      const configuration = configurationWith(publicKey)

      const signer = (yield* readApplicationEventSigner(
        secretsOf(Redacted.value(secret)),
        configuration,
      ))!

      const posted: Array<string> = []

      yield* Effect.gen(function* () {
        yield* prepareEventDelivery()
        const messaging = yield* MessagingService
        const eventId = uuidv7()

        yield* messaging.append({
          eventId,
          eventType: "sales.delivery.shipped",
          eventVersion: 1,
          tenantId,
          aggregateType: "sales.delivery",
          aggregateId: uuidv7(),
          commandId: "test",
          correlationId: "test",
          causationId: null,
          idempotencyKey: eventId,
          actorPrincipalId: people.admin,
          occurredAt: new Date().toISOString(),
          payload: {},
        })

        yield* Effect.promise(() => client`select pgque.force_next_tick('tumaata_events')`)
        yield* runEventDeliveryOnce()
        yield* sendApplicationEventsOnce(signer)
        yield* maintainEventDelivery()
        assert.deepStrictEqual(posted, [eventId])
      }).pipe(
        Effect.provideService(WebhookTransport, {
          post: ({ headers }) =>
            Effect.sync(() => {
              posted.push(headers["webhook-id"]!)

              return { kind: "status", status: 204, retryAfterSeconds: null }
            }),
        }),
        Effect.provide(serviceLayers(client, configuration)),
      )
    }),
  ),
)
