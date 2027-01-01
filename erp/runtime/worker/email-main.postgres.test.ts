import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Redacted from "effect/Redacted"

import { uuidv7 } from "../../../framework/foundation/mod.ts"
import { accessFixture } from "../../../tests/support/access-fixture.ts"
import { withTemporaryDatabase } from "../../../tests/support/postgres-database.ts"
import { makeSmtpTestServer } from "../../../tests/support/smtp-test-server.ts"
import { AccountingCapabilities } from "../../modules/accounting/mod.ts"
import { BillingCapabilities } from "../../modules/billing/mod.ts"
import { CommunicationCapabilities } from "../../modules/communication/mod.ts"
import { PartyCapabilities } from "../../modules/party/mod.ts"
import { ProcurementCapabilities } from "../../modules/procurement/mod.ts"
import { SettlementCapabilities } from "../../modules/settlement/mod.ts"
import { SituationsCapabilities, SituationsService } from "../../modules/situations/mod.ts"
import { serviceLayers } from "../layers.ts"
import { startEmailWorker } from "./email-main.ts"
import { startEventDeliveryWorker } from "./event-delivery-main.ts"

const databaseUrl = process.env["DATABASE_URL"]
const configuration = { deploymentProfile: "entry" as const }

it.live.skipIf(databaseUrl === undefined)(
  "carries an escalation from the event worker through the relay, as the processes are composed",
  () =>
    withTemporaryDatabase(databaseUrl!, (client, url) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { allow, as, people, tenantId, addLegalEntity } = yield* accessFixture(client, [
            "owner",
            "sweeper",
            "mailer",
          ])

          yield* allow(people.owner, [SituationsCapabilities.flowOwn])
          yield* allow(people.sweeper, [
            SituationsCapabilities.situationDetect,
            SituationsCapabilities.situationRead,
          ])
          yield* allow(people.mailer, [CommunicationCapabilities.communicationSend])

          const server = yield* makeSmtpTestServer

          const work = startEmailWorker(
            url,
            {
              host: "127.0.0.1",
              port: server.port,
              security: "tls",
              user: "test",
              password: Redacted.make("test-only"),
              timeoutMs: 5000,
              ca: server.certificate,
            },
            {
              ...as(people.mailer),
              workerId: "email-test",
              sender: { senderId: "tumaata", address: "erp@example.test" },
            },
            configuration,
            100,
          )

          // An account that misses a right stops the start instead of leaving messages waiting.
          const refused = yield* Effect.flip(work)
          assert.include(String(refused), "AuthorizationDenied")

          yield* allow(people.mailer, [
            ProcurementCapabilities.purchaseOrderRead,
            SettlementCapabilities.reportRead,
            BillingCapabilities.documentRead,
            AccountingCapabilities.legalEntityRead,
            PartyCapabilities.partyRead,
          ])

          const situationId = uuidv7()
          const legalEntityId = yield* addLegalEntity
          yield* Effect.promise(
            async () =>
              await client`insert into situations.situations
              (id, tenant_id, legal_entity_id, type, flow, subject_type, subject_id, severity,
                escalation_due_at)
              values (${situationId}, ${tenantId}, ${legalEntityId}, 'receivable_overdue', 'order_to_cash',
                'billing.customer_invoice', ${uuidv7()}, 'high', now() - interval '10 days')`,
          )

          const events = yield* Effect.forkChild(
            startEventDeliveryWorker(url, configuration, undefined, 50, 60_000),
          )

          const emails = yield* Effect.forkChild(work)

          yield* Effect.flatMap(SituationsService, (situations) =>
            situations.advanceSituation({ ...as(people.sweeper), situationId, level: 0 }),
          ).pipe(Effect.provide(serviceLayers(client, configuration)))

          yield* server.waitForMessage.pipe(Effect.timeout("30 seconds"))
          assert.include(server.commands, "RCPT TO:<owner@access.test>")

          const status = Effect.promise(
            async () => (await client`select status from communication.escalation_messages`)[0],
          )

          while ((yield* status)?.["status"] !== "accepted") yield* Effect.sleep("50 millis")

          yield* Fiber.interrupt(emails)
          yield* Fiber.interrupt(events)
        }),
      ),
    ),
  { timeout: 90_000 },
)
