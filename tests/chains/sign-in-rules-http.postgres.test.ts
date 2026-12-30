import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Etag, HttpPlatform } from "effect/http"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"

import { makeApiRoutes } from "../../erp/runtime/api/mod.ts"
import type { TumaataRuntimeConfiguration } from "../../erp/runtime/config.ts"
import { omitUndefined } from "../../framework/foundation/mod.ts"
import { AuthorizationCapabilities } from "../../framework/modules/authorization/mod.ts"
import { ApiSecondFactorRequired } from "../../framework/modules/http/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { issuerAt, publishIssuer } from "../support/oidc-issuer.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { publishZitadelAdmin } from "../support/zitadel-admin.ts"

const databaseUrl = process.env["DATABASE_URL"]

const issuer = issuerAt("login.example.test")

const HttpServices = Layer.mergeAll(Path.layer, Etag.layerWeak, HttpPlatform.layer).pipe(
  Layer.provideMerge(FileSystem.layerNoop({})),
)

const rules = (
  requiredFor: string,
  chosen: Partial<Record<"teamIds" | "roleIds" | "trustedNetworks", ReadonlyArray<string>>> = {},
) => ({
  secondFactor: { requiredFor, teamIds: [], roleIds: [], trustedNetworks: [], ...chosen },
  failedAttempts: { pauseAfter: 10, lockAfter: 35 },
})

/** The rules as they are sent, together with why (ADR-0277). */
const because = (body: Schema.Json) =>
  JSON.stringify(Object.assign({ reason: "Audit asks for it" }, body))

const SignInRulesBody = Schema.Struct({
  fixedBecause: Schema.NullOr(Schema.String),
  rules: Schema.Json,
  lastChange: Schema.NullOr(Schema.Struct({ changedBy: Schema.String })),
})

// ADR-0241.
it.live.skipIf(databaseUrl === undefined)(
  "lets an administrator decide on the second factor while the deployment has one tenant",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, tenantId, people, allow } = yield* accessFixture(client, [
          "admin",
          "helper",
        ])

        yield* allow(people.admin, [AuthorizationCapabilities.signInRulesConfigure])

        for (const name of ["admin", "helper"] as const) {
          yield* Effect.promise(
            () => client`insert into identity.external_subject_mappings
              (issuer, subject, user_account_id)
              values (${issuer.issuerUrl}, ${name}, ${people[name]})`,
          )
        }

        const signToken = yield* publishIssuer(issuer)
        const zitadel = yield* publishZitadelAdmin(issuer.issuerUrl)

        const serve = (zitadelRulesKey?: string) => {
          const configuration: TumaataRuntimeConfiguration = {
            deploymentProfile: "entry",
            authentication: { profile: "oidc", ...issuer, ...omitUndefined({ zitadelRulesKey }) },
          }

          return Effect.acquireRelease(
            Effect.sync(() =>
              HttpRouter.toWebHandler(
                makeApiRoutes(client, configuration).pipe(Layer.provide(HttpServices)),
                { disableLogger: true },
              ),
            ),
            ({ dispose }) => Effect.promise(dispose),
          )
        }

        const beside = yield* serve(zitadel.key)
        const elsewhere = yield* serve()

        const send = Effect.fnUntraced(function* (
          { handler }: typeof beside,
          sub: string,
          body?: Schema.Json,
        ) {
          const token = yield* signToken({ sub })

          return yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/sign-in-rules", {
                method: body === undefined ? "GET" : "PUT",
                headers: {
                  authorization: `Bearer ${token}`,
                  "x-tenant-id": tenantId,
                  "content-type": "application/json",
                },
                body: body === undefined ? null : because(body),
              }),
            ),
          )
        })

        const bodyOf = (response: Response) =>
          Effect.promise(() => response.json()).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(SignInRulesBody)),
          )

        const before = {
          fixedBecause: null,
          rules: { ...rules("nobody"), sessionHours: 8 },
          lastChange: null,
        }

        assert.deepStrictEqual(yield* bodyOf(yield* send(beside, "admin")), before)

        // ---- On, and what the change does not name stays as it was in ZITADEL.
        const on = rules("everyone")
        const changed = yield* bodyOf(yield* send(beside, "admin", on))
        assert.deepStrictEqual(changed, {
          fixedBecause: null,
          rules: { ...on, sessionHours: 8 },
          lastChange: { changedBy: people.admin },
        })
        assert.deepStrictEqual(zitadel.policies.login, {
          allowUsernamePassword: true,
          forceMfa: true,
          passwordCheckLifetime: "28800s",
        })

        // ---- Off again, and no lock at all.
        const off = { ...rules("nobody"), failedAttempts: null }
        const open = yield* bodyOf(yield* send(beside, "admin", off))
        assert.deepStrictEqual(open.rules, { ...off, sessionHours: 8 })
        assert.strictEqual((yield* send(beside, "admin", off)).status, 200)

        // ---- Not without the capability, and not to a number that locks everybody out.
        const statusOf = (body: Schema.Json, sub = "admin") =>
          Effect.map(send(beside, sub, body), ({ status }) => status)

        assert.strictEqual(yield* statusOf(on, "helper"), 403)

        for (const failedAttempts of [
          { pauseAfter: 1, lockAfter: 35 },
          { pauseAfter: 10, lockAfter: 9 },
        ]) {
          assert.notStrictEqual(yield* statusOf({ ...on, failedAttempts }), 200)
        }

        // ---- A rule for some people names somebody, and only what exists.
        for (const chosen of [
          {},
          { teamIds: [tenantId] },
          { roleIds: [tenantId] },
          { trustedNetworks: ["203.0.113.9/24"] },
        ]) {
          assert.strictEqual(yield* statusOf(rules("some", chosen)), 409)
        }

        // ---- Nobody turns it on while sign-ins are not copied: it would shut them out themselves.
        const some = rules("some", { trustedNetworks: ["203.0.113.0/24"] })
        assert.strictEqual(yield* statusOf(some), 409)

        // ---- A change that ZITADEL did not take is not in the record.
        const changes = Effect.promise(
          () => client`select id from "authorization".sign_in_rule_changes`,
        )

        const reasons = Effect.promise(
          () => client`select reason, before -> 'secondFactor' ->> 'requiredFor' before,
              after -> 'secondFactor' ->> 'requiredFor' after
            from "authorization".rule_changes order by id`,
        )

        // Turning off twice changed nothing the second time.
        assert.deepStrictEqual(
          [...(yield* reasons)],
          [
            { reason: "Audit asks for it", before: "nobody", after: "everyone" },
            { reason: "Audit asks for it", before: "everyone", after: "nobody" },
          ],
        )

        const recorded = (yield* changes).length
        zitadel.setDown(true)
        assert.strictEqual(yield* statusOf(on), 503)
        assert.strictEqual((yield* changes).length, recorded)
        assert.lengthOf(yield* reasons, 2)
        zitadel.setDown(false)

        // ---- The customer's own provider keeps its rules itself.
        const own = yield* bodyOf(yield* send(elsewhere, "admin"))
        assert.deepStrictEqual([own.fixedBecause, own.rules], ["own_provider", null])
        assert.strictEqual((yield* send(elsewhere, "admin", on)).status, 409)

        // ---- A second tenant signs in by the same rules, so neither may change them for the other.
        const otherId = "01980000-0000-7000-8000-000000000001"
        yield* Effect.promise(
          () => client`insert into auth.tenants (id, slug) values (${otherId}, 'other')`,
        )
        yield* authorization.addMember({ tenantId: otherId, userAccountId: people.helper })
        const shared = yield* bodyOf(yield* send(beside, "admin"))
        assert.strictEqual(shared.fixedBecause, "shared_with_other_tenants")
        assert.strictEqual(yield* statusOf(on), 409)
        assert.strictEqual(zitadel.policies.login["forceMfa"], undefined)
      }),
    ),
  { timeout: 120_000 },
)

// ADR-0244.
it.live.skipIf(databaseUrl === undefined)(
  "asks a second factor of chosen teams, roles, and places",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { tenantId, people, allow, as, teams, roles } = yield* accessFixture(client, [
          "admin",
          "cashier",
          "helper",
        ])

        const admin = as(people.admin)
        yield* allow(people.admin, Object.values(AuthorizationCapabilities))

        const signToken = yield* publishIssuer(issuer)
        const zitadel = yield* publishZitadelAdmin(issuer.issuerUrl)

        const { handler } = yield* Effect.acquireRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              makeApiRoutes(client, {
                deploymentProfile: "entry",
                authentication: { profile: "oidc", ...issuer, zitadelRulesKey: zitadel.key },
              }).pipe(Layer.provide(HttpServices)),
              { disableLogger: true },
            ),
          ),
          ({ dispose }) => Effect.promise(dispose),
        )

        /** Somebody signs in at an address, as the copy of the provider's events records it. */
        let signIns = 0

        const signIn = Effect.fnUntraced(function* (
          sub: keyof typeof people,
          address: string,
          secondFactor = false,
        ) {
          const id = `V2_${(signIns += 1)}`
          yield* Effect.promise(async () => {
            await client`insert into identity.external_subject_mappings
              (issuer, subject, user_account_id)
              values (${issuer.issuerUrl}, ${sub}, ${people[sub]}) on conflict do nothing`
            await client`insert into "authorization".sign_in_sessions
              (id, provider_session_id, second_factor, ip_address, signed_in_at)
              values (${id}, 'session', ${secondFactor}, ${address}, now())`
          })

          return yield* signToken({ sub, jti: `${id}-at_1` })
        })

        const send = (path: string, token: string, options?: RequestInit) =>
          Effect.promise(() =>
            handler(
              new Request(`http://localhost/${path}`, {
                ...options,
                headers: {
                  authorization: `Bearer ${token}`,
                  "x-tenant-id": tenantId,
                  "content-type": "application/json",
                },
              }),
            ),
          )

        const statusOfRules = (body: ReturnType<typeof rules>) =>
          Effect.map(
            send("sign-in-rules", adminToken, { method: "PUT", body: because(body) }),
            ({ status }) => status,
          )

        const answer = (token: string) =>
          Effect.gen(function* () {
            const response = yield* send("access-requests/roles", token)
            const body = yield* Effect.promise(() => response.text())

            return body.includes("second_factor_required") ? "second factor" : response.status
          })

        const [office, home] = ["203.0.113.7", "198.51.100.7"] as const
        const adminToken = yield* signIn("admin", home, true)

        const choose = (chosen: Parameters<typeof rules>[1]) =>
          Effect.map(statusOfRules(rules("some", chosen)), (status) =>
            assert.strictEqual(status, 200),
          )

        const team = yield* teams.create({ ...admin, name: "Kas", owner: people.admin })
        yield* teams.addMember({ ...admin, teamId: team.id, userAccountId: people.cashier })
        const role = yield* roles.create({ ...admin, name: "Kasir", capabilities: [] })

        const cashier = yield* signIn("cashier", office)
        const helper = yield* signIn("helper", office)
        const allowed = yield* answer(cashier)

        // ---- A team: its members, wherever they are.
        yield* choose({ teamIds: [team.id] })
        assert.strictEqual(yield* answer(cashier), "second factor")
        assert.strictEqual(yield* answer(helper), allowed)
        assert.strictEqual(yield* answer(yield* signIn("cashier", office, true)), allowed)

        const refused = yield* send("access-requests/roles", cashier)
        assert.strictEqual(refused.status, 403)

        const { setUpUrl } = yield* Effect.promise(() => refused.json()).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(ApiSecondFactorRequired)),
        )

        assert.strictEqual(
          setUpUrl,
          `${issuer.issuerUrl}/ui/v2/login/mfa/set?sessionId=session&force=true&checkAfter=true`,
        )

        // ---- A role: whoever holds it now, also through a team.
        yield* choose({ roleIds: [role.id] })
        assert.strictEqual(yield* answer(cashier), allowed)
        yield* roles.grant({
          ...admin,
          roleId: role.id,
          teamId: team.id,
          reason: "Jabatan",
        })
        assert.strictEqual(yield* answer(cashier), "second factor")

        // ---- The office: anybody who signed in from elsewhere.
        yield* choose({ trustedNetworks: ["203.0.113.0/24", "2001:db8::/32"] })
        assert.strictEqual(yield* answer(cashier), allowed)
        assert.strictEqual(yield* answer(yield* signIn("helper", home)), "second factor")
        assert.strictEqual(yield* answer(yield* signIn("helper", home, true)), allowed)
        assert.strictEqual(yield* answer(yield* signIn("helper", "2001:db8::7")), allowed)

        // ---- A sign-in that was not copied is not taken for one with a second factor.
        assert.strictEqual(yield* answer(yield* signToken({ sub: "helper" })), 503)

        // ---- Off again: nobody is asked, and the choice stays for the next time.
        const off = rules("nobody", { trustedNetworks: ["203.0.113.0/24"] })
        assert.strictEqual(yield* statusOfRules(off), 200)
        assert.strictEqual(yield* answer(yield* signIn("helper", home)), allowed)
      }),
    ),
  { timeout: 120_000 },
)
