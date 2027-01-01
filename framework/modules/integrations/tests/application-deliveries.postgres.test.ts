import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { applicationEvents } from "../../../../erp/runtime/application-events.ts"
import { accessFixture } from "../../../../tests/support/access-fixture.ts"
import { makeKey } from "../../../../tests/support/application-key.ts"
import { seedLegalEntity } from "../../../../tests/support/erp-fixture.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { Database, uuidv7 } from "../../../foundation/mod.ts"
import {
  ApplicationEvents,
  ApplicationListenersLive,
  AuthorizationCapabilities,
  AuthorizationService,
  type CapabilityType,
} from "../../authorization/mod.ts"
import { EventEnvelope } from "../../messaging/mod.ts"
import {
  ApplicationDeliveriesLive,
  ApplicationDeliveryService,
  makeWebhookKey,
  webhookSignerOf,
  type WebhookAnswer,
  WebhookTransport,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

const confirmed = "sales.order.confirmed@1"

const answered = (status: number, retryAfterSeconds: number | null = null): WebhookAnswer => ({
  kind: "status",
  status,
  retryAfterSeconds,
})

const Body = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    type: Schema.String,
    subject: Schema.String,
    source: Schema.String,
    data: Schema.Struct({
      tenantId: Schema.String,
      legalEntityId: Schema.NullOr(Schema.String),
    }),
  }),
)

/** A tenant with an administrator who installs applications, and a server that answers as told. */
const fixture = Effect.fnUntraced(function* (client: Parameters<typeof accessFixture>[0]) {
  const { database, authorization, people, allow, as, applications, tenantId } =
    yield* accessFixture(client, ["admin", "clerk"])

  yield* allow(people.admin, [
    AuthorizationCapabilities.capabilityGrant,
    AuthorizationCapabilities.tenantMembershipRead,
  ])

  const admin = as(people.admin)
  const key = yield* makeKey("a")

  const manifestOf = (
    id: string,
    scopes: ReadonlyArray<CapabilityType> = ["sales.order.read"],
  ) => ({
    id,
    version: "1.0.0",
    name: id,
    scopes,
    keys: [key.published],
    listens: [confirmed],
    deliverTo: `https://${id.replaceAll("_", "-")}.example.com/events`,
  })

  const approval = { ...admin, approvedScopes: [], legalEntityIds: null, reason: "Kurir" }

  const install = (id: string, legalEntityIds: ReadonlyArray<string> | null = null) =>
    applications.install({ ...approval, legalEntityIds, manifest: manifestOf(id) })

  const deliveries = yield* ApplicationDeliveryService.pipe(
    Effect.provide(
      ApplicationDeliveriesLive.pipe(
        Layer.provide(ApplicationListenersLive),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(Database, database),
            Layer.succeed(AuthorizationService, authorization),
            Layer.succeed(ApplicationEvents, { offered: applicationEvents, sending: true }),
          ),
        ),
      ),
    ),
  )

  const signer = yield* webhookSignerOf([(yield* makeWebhookKey).secret])
  const posted: Array<{ url: string; headers: Readonly<Record<string, string>>; body: string }> = []
  const server = { answer: answered(204) }

  /** Everything that waits is due now, whatever it waits for. */
  const send = Effect.promise(
    () =>
      client`update integration.application_deliveries set next_attempt_at = now() - interval '1 second'`,
  ).pipe(
    Effect.andThen(deliveries.sendDue(signer)),
    Effect.provideService(WebhookTransport, {
      post: (message) =>
        Effect.sync(() => {
          posted.push(message)

          return server.answer
        }),
    }),
  )

  const happen = (legalEntityId: string | null, event = "sales.order.confirmed", of = tenantId) =>
    Schema.decodeUnknownEffect(EventEnvelope)({
      eventId: uuidv7(),
      eventType: event,
      eventVersion: 1,
      tenantId: of,
      aggregateType: "sales.order",
      aggregateId: uuidv7(),
      commandId: "test",
      correlationId: "test",
      causationId: null,
      idempotencyKey: uuidv7(),
      actorPrincipalId: people.clerk,
      occurredAt: new Date().toISOString(),
      payload: { total: "125.00" },
      legalEntityId,
      publishedAt: null,
      attempts: 0,
    }).pipe(Effect.tap(deliveries.queue))

  const stored = (applicationId: string) => deliveries.list({ ...admin, applicationId })

  return {
    client,
    tenantId,
    admin,
    clerk: as(people.clerk),
    applications,
    approval,
    manifestOf,
    install,
    deliveries,
    server,
    posted,
    send,
    happen,
    stored,
  }
})

type Fixture = Effect.Success<ReturnType<typeof fixture>>

const live = <E>(name: string, test: (given: Fixture) => Effect.Effect<void, E>) =>
  it.live.skipIf(databaseUrl === undefined)(name, () =>
    withTemporaryDatabase(databaseUrl!, (client) => Effect.flatMap(fixture(client), test)),
  )

// ADR-0312: an application hears what it asked for and may read, in its own tenant and legal entities.
live(
  "tells each application only what it may know",
  ({ client, tenantId, install, happen, send, posted, stored, applications, admin, deliveries }) =>
    Effect.gen(function* () {
      const place = (name: string) =>
        Effect.promise(async () => (await seedLegalEntity(client, tenantId, name)).legalEntityId)

      const jakarta = yield* place("Jakarta")
      const medan = yield* place("Medan")

      const everywhere = yield* install("kurir_cepat")
      const onlyJakarta = yield* install("kurir_jakarta", [jakarta])

      const there = yield* happen(medan)
      yield* happen(null, "party.created")
      yield* happen(medan, "sales.order.confirmed", uuidv7())
      assert.strictEqual(yield* send, 1)

      const { url, headers, body } = posted[0]!
      assert.strictEqual(url, "https://kurir-cepat.example.com/events")
      assert.strictEqual(headers["webhook-id"], there.eventId)
      assert.match(headers["webhook-signature"]!, /^v2a,/)
      assert.deepStrictEqual(yield* Schema.decodeUnknownEffect(Body)(body), {
        id: there.eventId,
        type: confirmed,
        subject: `sales.order/${there.aggregateId}`,
        source: `urn:tumaata:tenant:${tenantId}`,
        data: { tenantId, legalEntityId: medan },
      })
      // The amount is for whoever reads the order with the rights of the application.
      assert.notInclude(body, "125.00")
      assert.deepStrictEqual(yield* stored(onlyJakarta.id), [])

      // One of Jakarta is for both, and the same event twice is one delivery.
      const here = yield* happen(jakarta)
      yield* deliveries.queue(here)
      assert.strictEqual(yield* send, 2)
      assert.strictEqual((yield* stored(onlyJakarta.id))[0]?.eventId, here.eventId)

      // Removed between the event and the attempt: nothing leaves.
      yield* happen(jakarta)
      yield* applications.remove({ ...admin, applicationId: everywhere.id, reason: "Ganti kurir" })
      posted.length = 0
      assert.strictEqual(yield* send, 2)
      assert.deepStrictEqual(
        posted.map(({ url: to }) => to),
        ["https://kurir-jakarta.example.com/events"],
      )
      assert.strictEqual((yield* stored(everywhere.id))[0]?.status, "ended")
      yield* happen(jakarta)
      assert.strictEqual((yield* stored(everywhere.id)).length, 3)
    }),
)

live(
  "tries again, gives up in the end, and starts over when asked",
  ({ install, happen, send, server, stored, deliveries, admin, clerk, posted }) =>
    Effect.gen(function* () {
      const { id } = yield* install("kurir_cepat")
      yield* happen(null)
      const now = Effect.map(stored(id), ([delivery]) => delivery!)

      server.answer = answered(503, 7_200)
      yield* send
      const waiting = yield* now
      assert.strictEqual(waiting.status, "waiting")
      assert.strictEqual(waiting.lastFailure, "http_503")
      // The server asked for two hours, which is longer than our first wait.
      assert.isAbove(Date.parse(waiting.nextAttemptAt!) - Date.now(), 7_000_000)

      server.answer = { kind: "unreachable", reason: "no_answer" }
      yield* Effect.repeat(send, { times: 7 })
      assert.strictEqual((yield* now).status, "waiting")
      yield* send
      const { status, attempts, lastFailure } = yield* now
      assert.deepStrictEqual([status, attempts, lastFailure], ["given_up", 10, "no_answer"])
      assert.strictEqual(yield* send, 0)

      const { id: deliveryId } = yield* now
      const refused = yield* Effect.flip(deliveries.repeat({ ...clerk, deliveryId }))
      assert.strictEqual(refused._tag, "AuthorizationDenied")

      yield* deliveries.repeat({ ...admin, deliveryId })
      server.answer = answered(200)
      posted.length = 0
      yield* send
      assert.strictEqual((yield* now).status, "delivered")
      assert.strictEqual(posted[0]?.headers["webhook-id"], (yield* now).eventId)

      const again = yield* Effect.flip(deliveries.repeat({ ...admin, deliveryId }))
      assert.strictEqual(again._tag, "ApplicationDeliveryNotGivenUp")

      // The server wants no more.
      yield* happen(null)
      server.answer = answered(410)
      yield* send
      assert.strictEqual((yield* now).status, "given_up")
    }),
)

live(
  "holds a slow application back, and forgets what is long finished",
  ({ client, install, happen, send, deliveries, stored }) =>
    Effect.gen(function* () {
      const { id } = yield* install("kurir_cepat")
      yield* Effect.repeat(
        Effect.suspend(() => happen(null)),
        { times: 6 },
      )

      assert.strictEqual(yield* send, 5)
      assert.strictEqual(yield* send, 2)
      yield* deliveries.forgetFinished
      assert.strictEqual((yield* stored(id)).length, 7)

      yield* Effect.promise(
        () =>
          client`update integration.application_deliveries set finished_at = now() - interval '91 days'`,
      )
      yield* deliveries.forgetFinished
      assert.deepStrictEqual(yield* stored(id), [])
    }),
)

live(
  "takes no manifest that listens to what it may not",
  ({ applications, approval, manifestOf }) =>
    Effect.gen(function* () {
      const reasonOf = (changes: { listens?: string[]; deliverTo?: string | undefined }) =>
        applications
          .install({ ...approval, manifest: { ...manifestOf("kurir_cepat"), ...changes } })
          .pipe(
            Effect.as("installed"),
            Effect.catchTag("ApplicationRefused", ({ reason }) => Effect.succeed(reason)),
            Effect.catchTag("SchemaError", () => Effect.succeed("SchemaError")),
          )

      assert.strictEqual(
        yield* reasonOf({ listens: ["inventory.stock.corrected@1"] }),
        "ApplicationEventNotOffered",
      )
      assert.strictEqual(
        yield* reasonOf({ listens: ["party.created@1"] }),
        "ApplicationEventNeedsScope",
      )

      for (const deliverTo of [
        undefined,
        "http://kurir.example.com/",
        "https://localhost/",
        "https://10.0.0.1/",
        "https://kurir.example.com:8443/",
        "https://a:b@kurir.example.com/",
      ]) {
        assert.strictEqual(yield* reasonOf({ deliverTo }), "SchemaError", deliverTo)
      }
    }),
)
