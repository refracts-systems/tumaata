import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { SituationsCapabilities, SituationsService } from "../../erp/modules/situations/mod.ts"
import { zitadelSignInReader } from "../../erp/runtime/authentication/zitadel.ts"
import type { TumaataRuntimeConfiguration } from "../../erp/runtime/config.ts"
import {
  collectSignInsOnce,
  signInHistoryLayers,
  signInHistoryStart,
} from "../../erp/runtime/worker/sign-in-history.ts"
import {
  AuthorizationCapabilities,
  SignInHistoryService,
} from "../../framework/modules/authorization/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { issuerAt } from "../support/oidc-issuer.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"
import { publishZitadelAdmin } from "../support/zitadel-admin.ts"

const databaseUrl = process.env["DATABASE_URL"]

const issuer = issuerAt("login.example.test")

const configuration: TumaataRuntimeConfiguration = {
  deploymentProfile: "entry",
  authentication: { profile: "oidc", ...issuer },
}

// ADR-0242.
it.live.skipIf(databaseUrl === undefined)(
  "copies the sign-ins of members once, and tells of many failures",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { people, allow, as } = yield* accessFixture(client, ["admin", "budi"])
        const admin = as(people.admin)

        yield* allow(people.admin, [
          AuthorizationCapabilities.signInHistoryRead,
          ...Object.values(SituationsCapabilities),
        ])
        yield* Effect.promise(
          () => client`insert into identity.external_subject_mappings
            (issuer, subject, user_account_id) values (${issuer.issuerUrl}, 'budi', ${people.budi})`,
        )

        const zitadel = yield* publishZitadelAdmin(issuer.issuerUrl)
        const now = Date.now()
        let sequence = 0

        const happens = (type: string, id: string, secondsAgo: number, payload = {}) =>
          zitadel.events.push({
            aggregate: { id },
            sequence: String((sequence += 1)),
            creationDate: new Date(now - secondsAgo * 1_000).toISOString(),
            type: { type },
            payload,
          })

        const signedIn = (clientID: string, secondsAgo: number) =>
          happens("oidc_session.added", `V2_${secondsAgo}`, secondsAgo, {
            userID: "budi",
            clientID,
          })

        yield* Effect.gen(function* () {
          const history = yield* SignInHistoryService
          const situations = yield* SituationsService
          const read = zitadelSignInReader(issuer, zitadel.key)

          const kinds = Effect.map(history.list(admin), (events) => events.map(({ kind }) => kind))

          const open = Effect.map(situations.list({ ...admin, status: "open" }), (found) =>
            found.map(({ type, severity }) => [type, severity]),
          )

          const detect = (at: number) =>
            situations.detect({ ...admin, legalEntityId: null, at: new Date(at).toISOString() })

          // ---- Only sign-ins to tumaata of people it knows, and nothing else that ZITADEL holds.
          signedIn(issuer.clientId, 7_200)
          signedIn("zitadel-console", 7_100)
          happens("user.human.password.changed", "budi", 7_000, { encodedHash: "$2a$14$" })
          happens("user.human.password.check.failed", "stranger", 6_900)
          happens("user.human.password.check.failed", "budi", 6_800)
          happens("user.human.mfa.otp.check.failed", "budi", 6_700)
          const since = yield* signInHistoryStart
          const next = yield* collectSignInsOnce(issuer.issuerUrl, read, since)
          assert.deepStrictEqual(yield* kinds, [
            "second_factor_failed",
            "password_failed",
            "signed_in",
          ])

          // ---- A second pass, and a process that starts again, record nothing twice.
          yield* collectSignInsOnce(issuer.issuerUrl, read, next)
          yield* collectSignInsOnce(issuer.issuerUrl, read, since)
          assert.strictEqual((yield* kinds).length, 3)
          assert.isAbove((yield* signInHistoryStart).getTime(), since.getTime())

          const [newest] = yield* history.list({ ...admin, limit: 1 })
          assert.strictEqual((yield* history.list({ ...admin, after: newest!.id })).length, 2)
          assert.strictEqual((yield* history.list({ ...admin, kind: "signed_in" })).length, 1)
          assert.strictEqual(
            (yield* history.list(as(people.budi)).pipe(Effect.flip))._tag,
            "AuthorizationDenied",
          )

          // ---- An outage of ZITADEL loses nothing: the next pass starts at the same instant.
          zitadel.setDown(true)
          const failed = yield* collectSignInsOnce(issuer.issuerUrl, read, next).pipe(Effect.flip)
          assert.strictEqual(failed._tag, "ExternalProviderUnavailable")
          zitadel.setDown(false)

          // ---- Nineteen failures in ten minutes are not yet many; the twentieth is.
          for (let index = 19; index > 0; index -= 1) {
            happens("user.human.password.check.failed", "budi", 5 + index)
          }

          yield* collectSignInsOnce(issuer.issuerUrl, read, next)
          yield* detect(now)
          assert.deepStrictEqual(yield* open, [])

          happens("user.human.password.check.failed", "budi", 5)
          happens("user.locked", "budi", 5)
          yield* collectSignInsOnce(issuer.issuerUrl, read, next)
          yield* detect(now)
          assert.deepStrictEqual(yield* open, [["sign_in_failures", "high"]])

          // ---- It ends a day later, and an event is gone after 90 days.
          yield* detect(now + 90_000_000)
          assert.deepStrictEqual(yield* open, [])
          yield* Effect.promise(
            () => client`update "authorization".sign_in_events
              set occurred_at = now() - interval '91 days' where kind = 'signed_in'`,
          )
          yield* collectSignInsOnce(issuer.issuerUrl, read, new Date(now))
          assert.strictEqual((yield* history.list({ ...admin, kind: "signed_in" })).length, 0)
        }).pipe(Effect.provide(signInHistoryLayers(client, configuration)))
      }),
    ),
  { timeout: 120_000 },
)

it.live("reads on after a full page", () =>
  Effect.gen(function* () {
    const zitadel = yield* publishZitadelAdmin(issuer.issuerUrl)

    for (let index = 0; index < 1_001; index += 1) {
      zitadel.events.push({
        aggregate: { id: "budi" },
        sequence: String(index),
        creationDate: new Date(1_000 * index + 1_000).toISOString(),
        type: { type: "user.locked" },
      })
    }

    const read = zitadelSignInReader(issuer, zitadel.key)
    const first = yield* read(new Date(0))
    assert.deepStrictEqual([first.signIns.length, first.next], [1_000, new Date(1_000_000)])
    const second = yield* read(first.next!)
    assert.deepStrictEqual(
      [second.signIns.map(({ eventId }) => eventId), second.next],
      [["budi:1000"], undefined],
    )
  }).pipe(Effect.scoped),
)
