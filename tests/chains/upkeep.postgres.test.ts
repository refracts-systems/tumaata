import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import type { TumaataRuntimeConfiguration } from "../../erp/runtime/config.ts"
import { serviceLayers } from "../../erp/runtime/layers.ts"
import { checkUpkeepOnce } from "../../erp/runtime/worker/upkeep.ts"
import {
  AuthorizationCapabilities,
  UpkeepRecorderLive,
  UpkeepService,
} from "../../framework/modules/authorization/mod.ts"
import { PostgresDatabaseLive } from "../../framework/platform/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { issuerAt } from "../support/oidc-issuer.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const configuration: TumaataRuntimeConfiguration = {
  deploymentProfile: "entry",
  authentication: { profile: "oidc", ...issuerAt("login.example.test") },
}

const patched = {
  html_url: "https://github.com/zitadel/zitadel/security/advisories/GHSA-p245-g2qx-8h8p",
  severity: "high",
  published_at: "2026-12-01T10:00:00Z",
  vulnerabilities: [{ patched_versions: "4.23.2" }],
}

/** Answers for GitHub until the scope ends. */
const publishAdvisories = Effect.acquireRelease(
  Effect.sync(() => {
    const originalFetch = globalThis.fetch
    const github = { status: 200, asked: Array<string>() }

    // SAFETY: the check asks one address and gives it as text.
    globalThis.fetch = (async (address: string) => {
      github.asked.push(new URL(address).host)

      return Response.json([patched], { status: github.status })
    }) as typeof fetch

    return { github, originalFetch }
  }),
  ({ originalFetch }) => Effect.sync(() => (globalThis.fetch = originalFetch)),
).pipe(Effect.map(({ github }) => github))

// ADR-0243.
it.live.skipIf(databaseUrl === undefined)(
  "tells of a flaw in ZITADEL and an old secret until they are gone",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, people, allow, as } = yield* accessFixture(client, [
          "admin",
          "helper",
        ])

        const admin = as(people.admin)

        yield* allow(people.admin, [
          AuthorizationCapabilities.upkeepRead,
          ...Object.values(SituationsCapabilities),
        ])

        const github = yield* publishAdvisories

        yield* Effect.gen(function* () {
          const upkeep = yield* UpkeepService
          const situations = yield* SituationsService
          const now = new Date()

          const check = (version: readonly [number, number, number], database: string) =>
            checkUpkeepOnce(
              { zitadelVersion: version, secretDates: new Map([["database", database]]) },
              now,
            )

          const open = Effect.fnUntraced(function* (at: Date) {
            yield* situations.detect({ ...admin, legalEntityId: null, at: at.toISOString() })
            const found = yield* situations.list({ ...admin, status: "open" })

            return found.map(({ type, severity }) => [type, severity])
          })

          const today = now.toISOString().slice(0, 10)

          // ---- A deployment that never reached GitHub does not look as if all were well.
          github.status = 503
          yield* check([4, 23, 1], today).pipe(Effect.flip)
          assert.deepStrictEqual(yield* open(now), [["upkeep_due", "medium"]])
          github.status = 200

          yield* check([4, 23, 1], "2020-01-01")
          assert.deepStrictEqual(
            (yield* upkeep.read(admin)).checks.map(
              ({ subject, state, current, wanted, reference }) => [
                subject,
                state,
                current,
                wanted,
                reference,
              ],
            ),
            [
              ["identity_provider", "now", "4.23.1", "4.23.2", patched.html_url],
              ["secret:database", "now", "2020-01-01", "2020-12-31", null],
            ],
          )
          assert.deepStrictEqual(yield* open(now), [
            ["upkeep_due", "high"],
            ["upkeep_due", "high"],
          ])
          assert.strictEqual(
            (yield* upkeep.read(as(people.helper)).pipe(Effect.flip))._tag,
            "AuthorizationDenied",
          )

          // ---- GitHub does not answer: the secret is checked, and the old answer about ZITADEL stays.
          github.status = 503
          const failed = yield* check([4, 23, 2], today).pipe(Effect.flip)
          assert.strictEqual(failed._tag, "ExternalProviderUnavailable")
          assert.deepStrictEqual(
            (yield* upkeep.read(admin)).checks.map(({ state }) => state),
            ["now", "fine"],
          )

          // ---- After the upgrade nothing is left, until the check itself stops for some days.
          github.status = 200
          yield* check([4, 23, 2], today)
          assert.deepStrictEqual(yield* open(now), [])
          assert.strictEqual((yield* open(new Date(now.getTime() + 4 * 86_400_000))).length, 2)
          assert.deepStrictEqual(new Set(github.asked), new Set(["api.github.com"]))

          // ---- With a second tenant it is the operator's alone.
          const otherId = "01980000-0000-7000-8000-000000000001"
          yield* Effect.promise(
            () => client`insert into auth.tenants (id, slug) values (${otherId}, 'other')`,
          )
          yield* authorization.addMember({ tenantId: otherId, userAccountId: people.helper })
          assert.deepStrictEqual(yield* upkeep.read(admin), {
            sharedWithOtherTenants: true,
            checks: [],
          })
        }).pipe(
          Effect.provide(
            Layer.merge(
              serviceLayers(client, configuration),
              UpkeepRecorderLive.pipe(Layer.provide(PostgresDatabaseLive(client))),
            ),
          ),
        )
      }),
    ),
  { timeout: 120_000 },
)
