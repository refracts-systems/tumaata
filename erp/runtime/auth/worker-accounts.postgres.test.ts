import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"

import { AuthorizationService } from "../../../framework/modules/authorization/mod.ts"
import { layerSmtpEmailTransport } from "../../../framework/modules/integrations/mod.ts"
import { withTemporaryDatabase } from "../../../tests/support/postgres-database.ts"
import { makeSmtpTestServer } from "../../../tests/support/smtp-test-server.ts"
import {
  LegalEntitySituationTypes,
  SituationsService,
  TenantSituationTypes,
} from "../../modules/situations/mod.ts"
import { bootstrapTenant } from "../api/bootstrap.ts"
import { serviceLayers } from "../layers.ts"
import { runAllMigrations } from "../migrator/extensions.ts"
import { runAllEmailsOnce } from "../worker/email-main.ts"
import { expireQuotationsOnce } from "../worker/quotation-expiry.ts"
import {
  findOrCreateAccount,
  provisionWorkerAccounts,
  writeWorkerSettings,
} from "./worker-accounts.ts"

const databaseUrl = process.env["DATABASE_URL"]

it.live.skipIf(databaseUrl === undefined)(
  "gives each worker an account that may do all of its work, and keeps it on a second run",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runAllMigrations(client)
        const relay = yield* makeSmtpTestServer

        yield* Effect.gen(function* () {
          const administrator = yield* findOrCreateAccount("admin@example.test")

          const { tenant, legalEntity } = yield* bootstrapTenant({
            principal: { userAccountId: administrator.id, sessionId: "bootstrap" },
            slug: "first",
            organizationName: "First",
            branchName: "Main",
            warehouseName: "Main",
            baseCurrency: "IDR",
            precision: 2,
            fiscalYearStartMonth: 1,
            postingEnabled: false,
          })

          const settings = yield* provisionWorkerAccounts(tenant)
          const tenantId = settings.WORKER_TENANT_ID
          assert.strictEqual(tenantId, tenant.id)

          const sweeper = {
            userAccountId: settings.SITUATIONS_SWEEP_USER_ID,
            sessionId: "situations-worker",
          }

          const situations = yield* SituationsService

          const places = yield* Effect.forEach([null, legalEntity.id], (legalEntityId) =>
            situations.detect({ principal: sweeper, tenantId, legalEntityId }),
          )

          const outcomes = places.flatMap((place) => place.outcomes)

          assert.sameMembers(
            outcomes.map(({ type }) => type),
            [...TenantSituationTypes, ...LegalEntitySituationTypes],
          )
          assert.deepStrictEqual(
            outcomes.filter(({ status }) => status === "denied"),
            [],
          )

          yield* expireQuotationsOnce({ principal: sweeper, tenantId })

          // Nothing waits, so this asks for the rights and sends nothing.
          yield* runAllEmailsOnce({
            tenantId,
            workerId: "email-worker",
            principal: {
              userAccountId: settings.TUMAATA_EMAIL_WORKER_USER_ID,
              sessionId: "email-worker",
            },
            sender: { senderId: "tumaata", address: "erp@example.test" },
          })

          const authorization = yield* AuthorizationService
          yield* authorization.suspendMember({ userAccountId: sweeper.userAccountId, tenantId })
          assert.deepStrictEqual(yield* provisionWorkerAccounts(tenant), settings)

          const member = { userAccountId: sweeper.userAccountId, tenantId }
          assert.strictEqual((yield* authorization.getMember(member)).status, "active")
        }).pipe(
          Effect.provide(
            layerSmtpEmailTransport({
              host: "127.0.0.1",
              port: relay.port,
              security: "tls",
              user: "test",
              password: Redacted.make("test-only"),
              timeoutMs: 5000,
              ca: relay.certificate,
            }),
          ),
          Effect.provide(serviceLayers(client, { deploymentProfile: "entry" })),
        )
      }).pipe(Effect.scoped),
    ),
  60_000,
)

it.effect("writes settings that a shell can read", () =>
  Effect.acquireUseRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "tumaata-workers-"))),
    (folder) =>
      Effect.gen(function* () {
        const path = join(folder, "workers.env")
        yield* writeWorkerSettings(path, { WORKER_TENANT_ID: "a", OTHER: "b" })

        const written = yield* Effect.promise(() => readFile(path, "utf8"))
        assert.strictEqual(written, "WORKER_TENANT_ID=a\nOTHER=b\n")
      }),
    (folder) => Effect.promise(() => rm(folder, { recursive: true })),
  ),
)

it("starts every worker in the entry profile", async () => {
  const manifest = await readFile("package.json", "utf8")
  const workers = Array.from(manifest.matchAll(/"((?:[a-z]+-)?worker)": "/g), ([, name]) => name)
  const compose = await readFile("deploy/entry/compose.yaml", "utf8")

  assert.includeMembers(workers, ["worker", "event-worker"])

  for (const name of workers) {
    assert.match(compose, new RegExp(`(?:node --run |tenant-worker\\.sh", ")${name}"`))
  }
})
