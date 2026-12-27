import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { SalesCapabilities } from "../../erp/modules/sales/mod.ts"
import { Database } from "../../framework/foundation/mod.ts"
import {
  EmergencyAdmission,
  EmergencyIssuer,
  IdentityProvider,
  InvalidExternalAssertion,
  makeAuthService,
} from "../../framework/modules/auth/mod.ts"
import {
  AuthorizationCapabilities,
  AuthorizationService,
  EmergencySignInRefused,
  makeEmergencyAdmission,
  makeEmergencySignInService,
} from "../../framework/modules/authorization/mod.ts"
import { makeUserAccountService, UserAccountService } from "../../framework/modules/identity/mod.ts"
import { WebCryptoLive } from "../../framework/platform/mod.ts"
import { accessFixture } from "../support/access-fixture.ts"
import { withTemporaryDatabase } from "../support/postgres-database.ts"

const databaseUrl = process.env["DATABASE_URL"]

const issuer = "https://emergency.example.test"
const { emergencySignInConfigure, emergencySignInReview } = AuthorizationCapabilities

const isRefused = Schema.is(EmergencySignInRefused)

/** Runs an effect and gives why it is refused, or null when it is done. */
const refusal = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, {
    onSuccess: () => null,
    onFailure: (error) => (isRefused(error) ? error.reason : error._tag),
  })

const isRefusedByDatabase = (statement: PromiseLike<unknown>) =>
  Effect.promise(() =>
    Promise.resolve(statement).then(
      () => false,
      () => true,
    ),
  )

// ADR-0239, ADR-0169 decision 8.
it.effect.skipIf(databaseUrl === undefined)(
  "lets designated accounts in while the normal issuer is away or a window is open, and records it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { database, authorization, tenantId, people, allow, as } = yield* accessFixture(
          client,
          ["admin", "finance", "auditor", "outsider"],
        )

        yield* allow(people.admin, [emergencySignInConfigure, emergencySignInReview])
        yield* allow(people.finance, [
          emergencySignInConfigure,
          emergencySignInReview,
          SalesCapabilities.orderRead,
        ])
        yield* allow(people.auditor, [emergencySignInReview])

        const without = yield* makeEmergencySignInService.pipe(
          Effect.provideService(Database, database),
          Effect.provideService(AuthorizationService, authorization),
        )

        const service = yield* makeEmergencySignInService.pipe(
          Effect.provideService(Database, database),
          Effect.provideService(AuthorizationService, authorization),
          Effect.provideService(EmergencyIssuer, { issuer }),
        )

        const userAccounts = yield* makeUserAccountService.pipe(
          Effect.provideService(Database, database),
        )

        const admission = yield* makeEmergencyAdmission.pipe(
          Effect.provideService(Database, database),
        )

        // ---- The issuer signs "<subject>:<token>"; the normal provider is up or down.
        let providerAvailable = false

        const auth = yield* makeAuthService.pipe(
          Effect.provideService(Database, database),
          Effect.provideService(UserAccountService, userAccounts),
          Effect.provideService(EmergencyAdmission, admission),
          Effect.provideService(IdentityProvider, {
            authenticate: (assertion) => {
              const [subject] = assertion.split(":")

              return subject === undefined || subject === ""
                ? Effect.fail(new InvalidExternalAssertion({}))
                : Effect.sync(() => ({
                    issuer,
                    subject,
                    issuedAt: Math.floor(Date.now() / 1_000),
                    emergency: { providerAvailable },
                  }))
            },
          }),
          Effect.provide(WebCryptoLive),
        )

        const signIn = (token: string, tenant?: string) => auth.authenticate(token, tenant)
        const admin = as(people.admin)
        const finance = as(people.finance)

        const ask = {
          ...admin,
          userAccountId: people.finance,
          subject: "key-finance",
          reason: "CFO",
        }

        // ---- Another person designates, with the capability, where an issuer is trusted.
        assert.deepStrictEqual(
          [
            yield* refusal(without.designate(ask)),
            yield* refusal(service.designate({ ...ask, userAccountId: people.admin })),
            yield* refusal(service.designate({ ...ask, ...as(people.auditor) })),
          ],
          ["not_configured", "own_account", "AuthorizationDenied"],
        )

        const { id } = yield* service.designate(ask)
        assert.strictEqual(yield* refusal(service.designate(ask)), "already_designated")

        // ---- The subject opens nothing until its person accepted it.
        assert.strictEqual(yield* refusal(signIn("key-finance:1", tenantId)), "InvalidSessionToken")
        assert.strictEqual(yield* refusal(service.accept(admin)), "EmergencySignInNotFound")
        assert.strictEqual((yield* service.own(finance))?.subject, "key-finance")
        yield* service.accept(finance)
        assert.strictEqual(yield* refusal(service.accept(finance)), "already_accepted")

        yield* service.designate({
          ...finance,
          userAccountId: people.admin,
          subject: "key-admin",
          reason: "Pemilik",
        })
        assert.isFalse((yield* service.setup(admin)).enough)
        yield* service.accept(admin)
        assert.isTrue((yield* service.setup(admin)).enough)

        // ---- While the normal provider is away, the person gets their own access and no more.
        const principal = yield* signIn("key-finance:1", tenantId)
        assert.deepStrictEqual(
          [principal.userAccountId, principal.authentication, principal.tenantIds],
          [people.finance, "emergency", [tenantId]],
        )
        yield* signIn("key-finance:1", tenantId)
        yield* signIn("key-finance:1")
        assert.strictEqual(yield* refusal(signIn("key-stranger:1")), "InvalidSessionToken")

        const listed = service.list(as(people.auditor))
        assert.deepStrictEqual(
          (yield* listed).map(({ userAccountId, because, review }) => [
            userAccountId,
            because,
            review,
          ]),
          [[people.finance, "provider_unavailable", null]],
        )

        // ---- It cannot make itself last, bring in others, or judge itself.
        const emergency = { principal, tenantId }
        const window = { hours: 2, reason: "Halaman login rusak" }
        const [first] = yield* listed
        const answer = { id: first!.id, justified: true, note: "Sesuai laporan gangguan" }

        assert.deepStrictEqual(
          [
            yield* refusal(service.openWindow({ ...emergency, ...window })),
            yield* refusal(
              service.designate({ ...ask, ...emergency, userAccountId: people.auditor }),
            ),
            yield* refusal(service.review({ ...emergency, ...answer })),
            yield* refusal(service.review({ ...finance, ...answer })),
          ],
          ["emergency_session", "emergency_session", "emergency_session", "own_sign_in"],
        )

        // ---- Once the provider is back, only an open window lets the same token in.
        providerAvailable = true
        assert.strictEqual(yield* refusal(signIn("key-finance:1", tenantId)), "InvalidSessionToken")
        assert.strictEqual(
          yield* refusal(service.openWindow({ ...admin, ...window, hours: 5 })),
          "EmergencyTooLong",
        )
        yield* service.openWindow({ ...admin, ...window })
        assert.strictEqual(
          yield* refusal(service.openWindow({ ...admin, ...window })),
          "window_open",
        )
        yield* signIn("key-finance:2", tenantId)
        assert.strictEqual((yield* listed)[0]?.because, "window")

        yield* service.closeWindow(admin)
        assert.isNull((yield* service.setup(admin)).window)
        assert.strictEqual(yield* refusal(signIn("key-finance:2", tenantId)), "InvalidSessionToken")

        yield* service.openWindow({ ...admin, ...window })
        yield* Effect.promise(
          () =>
            client`update "authorization".emergency_windows
              set created_at = created_at - interval '1 day', ends_at = ends_at - interval '1 day'`,
        )
        assert.strictEqual(yield* refusal(signIn("key-finance:2", tenantId)), "InvalidSessionToken")

        // ---- Someone else looks back once, and the record takes no other change.
        const reviewed = yield* service.review({ ...as(people.auditor), ...answer })
        assert.strictEqual(reviewed.review?.reviewedBy, people.auditor)
        assert.strictEqual(
          yield* refusal(service.review({ ...as(people.auditor), ...answer })),
          "already_reviewed",
        )
        assert.lengthOf(yield* service.list({ ...as(people.auditor), toReview: true }), 1)
        assert.deepStrictEqual(
          [
            yield* isRefusedByDatabase(
              client`update "authorization".emergency_sign_ins set created_at = now()
                where reviewed_at is null`,
            ),
            yield* isRefusedByDatabase(
              client`update "authorization".emergency_accounts set subject = 'key-other'`,
            ),
          ],
          [true, true],
        )

        // ---- One tenant's word about a subject counts for that tenant only.
        providerAvailable = false
        const other = yield* auth.createTenant({ slug: "lain" })
        const elsewhere = { principal: { userAccountId: people.outsider, sessionId: "s" } }

        for (const userAccountId of [people.outsider, people.auditor]) {
          yield* authorization.addMember({ tenantId: other.id, userAccountId })
        }

        yield* authorization.grant({
          tenantId: other.id,
          userAccountId: people.outsider,
          capability: emergencySignInConfigure,
        })

        // The outsider claims the subject of the finance person for somebody of their own tenant.
        yield* service.designate({
          ...elsewhere,
          tenantId: other.id,
          userAccountId: people.auditor,
          subject: "key-finance",
          reason: "Salah",
        })
        yield* service.accept({ ...as(people.auditor), tenantId: other.id })

        assert.strictEqual((yield* signIn("key-finance:3", tenantId)).userAccountId, people.finance)
        assert.deepStrictEqual((yield* signIn("key-finance:3")).tenantIds, [tenantId])
        assert.deepStrictEqual((yield* signIn("key-finance:3", other.id)).tenantIds, [other.id])
        assert.strictEqual(yield* refusal(signIn("key-admin:1", other.id)), "InvalidSessionToken")

        // ---- A suspended member, a disabled account, and an ended designation stay out.
        yield* authorization.suspendMember({ tenantId, userAccountId: people.admin })
        assert.strictEqual(yield* refusal(signIn("key-admin:1", tenantId)), "InvalidSessionToken")

        yield* service.end({ ...finance, id })
        assert.strictEqual(yield* refusal(signIn("key-finance:4", tenantId)), "InvalidSessionToken")
        assert.strictEqual(
          yield* refusal(service.end({ ...finance, id })),
          "EmergencySignInNotFound",
        )

        yield* userAccounts.disable(people.auditor)
        assert.strictEqual(yield* refusal(signIn("key-finance:4", other.id)), "InvalidSessionToken")
      }),
    ),
  { timeout: 120_000 },
)
