import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import {
  zitadelAccountLocks,
  zitadelSignInReader,
} from "../../erp/runtime/authentication/zitadel.ts"
import type { TumaataRuntimeConfiguration } from "../../erp/runtime/config.ts"
import {
  collectSignInsOnce,
  guardAccountsOnce,
  signInHistoryLayers,
} from "../../erp/runtime/worker/sign-in-history.ts"
import {
  AuthorizationCapabilities,
  SignInLockService,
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

// ADR-0244.
it.live.skipIf(databaseUrl === undefined)(
  "pauses an account longer each time, and locks it until somebody opens it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { people, allow, as } = yield* accessFixture(client, ["admin", "budi"])
        const admin = as(people.admin)
        yield* allow(people.admin, [AuthorizationCapabilities.signInLockOpen])
        yield* Effect.promise(
          () => client`insert into identity.external_subject_mappings
            (issuer, subject, user_account_id) values (${issuer.issuerUrl}, 'budi', ${people.budi})`,
        )

        const zitadel = yield* publishZitadelAdmin(issuer.issuerUrl)
        const start = Date.now() - 6 * 3_600_000
        let minute = 0
        let sequence = 0
        const now = () => new Date(start + minute * 60_000 + sequence)

        const happens = (type: string, userId = "login-client") =>
          zitadel.events.push({
            aggregate: { id: "budi" },
            sequence: String((sequence += 1)),
            creationDate: now().toISOString(),
            type: { type },
            editor: { userId },
            payload: {},
          })

        const fails = (times: number) => {
          for (let index = 0; index < times; index += 1) {
            happens("user.human.password.check.failed")
          }
        }

        yield* Effect.gen(function* () {
          const locks = yield* SignInLockService
          const read = zitadelSignInReader(issuer, zitadel.key)
          const accounts = zitadelAccountLocks(issuer.issuerUrl, zitadel.key)

          /** One pass, which reads everything again as after a start; returns what it asked of ZITADEL. */
          const pass = Effect.gen(function* () {
            yield* collectSignInsOnce(issuer.issuerUrl, read, new Date(start - 1_000))
            yield* guardAccountsOnce(accounts, now())
            const asked = zitadel.asked.splice(0)

            // ZITADEL tells of what it was asked to do, as another event.
            for (const change of asked) {
              happens(
                change.startsWith("Lock") ? "user.locked" : "user.unlocked",
                "tumaata-sign-in-history",
              )
            }

            return asked
          })

          const minutesLeft = Effect.map(locks.list(admin), ([lock]) =>
            lock === undefined
              ? undefined
              : lock.opensAt === null
                ? null
                : Math.round((Date.parse(lock.opensAt) - Date.parse(lock.lockedAt)) / 60_000),
          )

          // ---- Nine failures do nothing. ZITADEL makes the first lock itself, at the tenth.
          fails(9)
          assert.deepStrictEqual(yield* pass, [])
          fails(1)
          happens("user.locked")
          assert.deepStrictEqual(yield* pass, [])
          assert.strictEqual(yield* minutesLeft, 1)

          minute += 1
          assert.deepStrictEqual(yield* pass, ["UnlockUser budi"])
          assert.deepStrictEqual(yield* pass, [])
          assert.isUndefined(yield* minutesLeft)

          // ---- Every five failures after that bring a longer pause.
          for (const pause of [5, 15, 30, 60]) {
            fails(4)
            assert.deepStrictEqual(yield* pass, [])
            fails(1)
            assert.deepStrictEqual(yield* pass, ["LockUser budi"])
            assert.deepStrictEqual(yield* pass, [])
            assert.strictEqual(yield* minutesLeft, pause)

            minute += pause - 1
            assert.deepStrictEqual(yield* pass, [])
            minute += 1
            assert.deepStrictEqual(yield* pass, ["UnlockUser budi"])
          }

          // ---- At the thirty-fifth it stays locked, until somebody with the right opens it.
          fails(5)
          assert.deepStrictEqual(yield* pass, ["LockUser budi"])
          assert.deepStrictEqual(yield* pass, [])
          assert.isNull(yield* minutesLeft)
          minute += 60
          assert.deepStrictEqual(yield* pass, [])

          const refused = yield* locks
            .open({ ...as(people.budi), userAccountId: people.budi })
            .pipe(Effect.flip)

          assert.strictEqual(refused._tag, "AuthorizationDenied")

          const [locked] = yield* locks.list(admin)
          assert.strictEqual(locked?.failedAttempts, 35)
          yield* locks.open({ ...admin, userAccountId: people.budi })
          assert.isTrue((yield* locks.list(admin))[0]?.opening)
          assert.deepStrictEqual(yield* pass, ["UnlockUser budi"])

          const gone = yield* locks.open({ ...admin, userAccountId: people.budi }).pipe(Effect.flip)
          assert.strictEqual(gone._tag, "SignInLockNotFound")

          // ---- The count began again, and it begins again after a sign-in too.
          fails(9)
          assert.deepStrictEqual(yield* pass, [])

          sequence += 1
          zitadel.events.push({
            aggregate: { id: "V2_1" },
            sequence: String(sequence),
            creationDate: now().toISOString(),
            type: { type: "oidc_session.added" },
            payload: { userID: "budi", clientID: issuer.clientId, authMethods: [4] },
          })
          fails(9)
          assert.deepStrictEqual(yield* pass, [])

          // ---- Somebody locks the account in ZITADEL, and only somebody opens it.
          happens("user.locked", "its-admin")
          assert.deepStrictEqual(yield* pass, [])
          assert.isNull(yield* minutesLeft)
          minute += 60
          assert.deepStrictEqual(yield* pass, [])
          happens("user.unlocked", "its-admin")
          assert.deepStrictEqual(yield* pass, [])
          assert.isUndefined(yield* minutesLeft)
        }).pipe(Effect.provide(signInHistoryLayers(client, configuration)))
      }),
    ),
  { timeout: 120_000 },
)
