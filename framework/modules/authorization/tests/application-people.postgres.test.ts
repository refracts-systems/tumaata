import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"

import { accessFixture } from "../../../../tests/support/access-fixture.ts"
import { makeKey } from "../../../../tests/support/application-key.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { Database, uuidv7 } from "../../../foundation/mod.ts"
import { WebCryptoLive } from "../../../platform/mod.ts"
import { makeAuthService } from "../../auth/mod.ts"
import { makeUserAccountService, UserAccountService } from "../../identity/mod.ts"
import {
  ApplicationAdmissionLive,
  ApplicationConsentsLive,
  ApplicationConsentService,
  ApplicationRates,
  ApplicationRatesLive,
  AuthorizationCapabilities,
  AuthorizationService,
  type CapabilityType,
  CurrentAction,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

type Client = Parameters<typeof accessFixture>[0]

/** An application for mail, installed for people, and who agree to it or not. */
const fixture = Effect.fnUntraced(function* (client: Client) {
  const access = yield* accessFixture(client, ["admin", "sari", "budi"])
  const { authorization, allow, as, people, database, tenantId } = access
  yield* allow(people.admin, [
    AuthorizationCapabilities.capabilityGrant,
    AuthorizationCapabilities.tenantMembershipRead,
    AuthorizationCapabilities.emergencyGrant,
    AuthorizationCapabilities.roleConfigure,
    AuthorizationCapabilities.roleAssign,
  ])

  const databaseLayer = Layer.succeed(Database, database)

  const services = Layer.mergeAll(
    databaseLayer,
    WebCryptoLive,
    Layer.effect(UserAccountService, makeUserAccountService).pipe(Layer.provide(databaseLayer)),
    ApplicationAdmissionLive.pipe(Layer.provide(databaseLayer)),
  )

  const auth = yield* makeAuthService.pipe(Effect.provide(services))

  const consents = yield* ApplicationConsentService.pipe(
    Effect.provide(
      ApplicationConsentsLive.pipe(
        Layer.provide(
          Layer.merge(databaseLayer, Layer.succeed(AuthorizationService, authorization)),
        ),
      ),
    ),
  )

  const rates = yield* ApplicationRates.pipe(
    Effect.provide(ApplicationRatesLive.pipe(Layer.provide(databaseLayer))),
  )

  const key = yield* makeKey("a")

  const approvalOf = (
    forPeople: ReadonlyArray<CapabilityType>,
    scopes: ReadonlyArray<CapabilityType> = [],
  ) => ({
    ...as(people.admin),
    manifest: {
      id: "surat_masuk",
      version: "1.0.0",
      name: "Surat Masuk",
      scopes,
      forPeople: { scopes: forPeople },
      keys: [key.published],
    },
    approvedScopes: [],
    legalEntityIds: null,
    reason: "Surat dari pelanggan",
  })

  /** What the application may do for a person now, in a request of its own. */
  const attempt = (
    applicationId: string,
    sub: string | undefined,
    capability: CapabilityType,
    place: { readonly legalEntityId?: string } = {},
    requestId = uuidv7(),
  ) =>
    Effect.gen(function* () {
      const token = yield* key.sign(applicationId, sub === undefined ? {} : { sub })
      const principal = yield* auth.authenticate(token, tenantId)

      return yield* authorization.authorize({ principal, tenantId, capability, ...place }).pipe(
        Effect.provideService(CurrentAction, {
          requestId,
          method: "POST",
          path: "/sales/orders",
        }),
      )
    }).pipe(
      Effect.match({
        onSuccess: ({ grant }) => grant,
        onFailure: (error) =>
          "dailyLimit" in error && error.dailyLimit === true ? "daily limit" : error._tag,
      }),
    )

  return { ...access, auth, consents, rates, key, approvalOf, attempt }
})

const live = <E>(name: string, test: (client: Client) => Effect.Effect<void, E>) =>
  it.live.skipIf(databaseUrl === undefined)(name, () => withTemporaryDatabase(databaseUrl!, test))

// ADR-0316: only what both may do, and only while the person agrees.
live("lets an application act for a person who agreed, within the rights of both", (client) =>
  Effect.gen(function* () {
    const fixed = yield* fixture(client)
    const { applications, allow, approvalOf, as, attempt, consents, people, tenantId } = fixed
    const { sari, budi } = people
    yield* allow(sari, ["sales.order.read", "sales.customer.read", "sales.order.confirm"])

    const scopes = ["sales.order.create", "sales.order.read"] as const
    const { id } = yield* applications.install(approvalOf(scopes))
    const mine = { ...as(sari), applicationId: id }

    assert.strictEqual(yield* attempt(id, sari, "sales.order.read"), "InvalidSessionToken")

    const [offered] = yield* consents.list(as(sari))
    assert.deepStrictEqual(offered, { id, name: "Surat Masuk", scopes, agreed: null })

    yield* consents.agree({ ...mine, scopes })
    assert.strictEqual(yield* attempt(id, sari, "sales.order.read"), "membership")
    // Its own approval lacks this, and the person lacks that.
    assert.strictEqual(yield* attempt(id, sari, "sales.customer.read"), "AuthorizationDenied")
    assert.strictEqual(yield* attempt(id, sari, "sales.order.confirm"), "AuthorizationDenied")
    assert.strictEqual(yield* attempt(id, sari, "sales.order.create"), "AuthorizationDenied")
    // Nothing in its own name, and nothing for who did not agree.
    assert.strictEqual(yield* attempt(id, undefined, "sales.order.read"), "AuthorizationDenied")
    assert.strictEqual(yield* attempt(id, budi, "sales.order.read"), "InvalidSessionToken")

    yield* allow(sari, ["sales.order.create"])
    assert.strictEqual(yield* attempt(id, sari, "sales.order.create"), "membership")

    // What it changed names the person, for the administrator and for that person alone.
    const change = { userAccountId: sari, capability: "sales.order.create", method: "POST" }
    const [seen] = yield* consents.changes({ ...as(people.admin), applicationId: id })
    assert.deepInclude(seen, change)
    assert.strictEqual((yield* consents.changesForMe(mine)).length, 1)
    assert.deepStrictEqual(yield* consents.changesForMe({ ...mine, ...as(budi) }), [])
    assert.strictEqual(
      (yield* Effect.flip(consents.changes({ ...mine, ...as(budi) })))._tag,
      "AuthorizationDenied",
    )

    const today = new Date().toISOString().slice(0, 10)
    assert.strictEqual((yield* consents.list(as(sari)))[0]?.agreed?.lastUsedOn, today)

    // A new version that wants more gets no more from who agreed before.
    yield* allow(sari, ["party.read"])
    const more = [...scopes, "party.read"] as const
    yield* applications.change({ ...approvalOf(more), applicationId: id })
    assert.strictEqual(yield* attempt(id, sari, "sales.order.read"), "membership")
    assert.strictEqual(yield* attempt(id, sari, "party.read"), "AuthorizationDenied")

    const stale = yield* Effect.flip(consents.agree({ ...mine, scopes }))
    assert.deepInclude(stale, { reason: "ApplicationConsentScopesChanged" })
    yield* consents.agree({ ...mine, scopes: more })
    assert.strictEqual(yield* attempt(id, sari, "party.read"), "membership")

    yield* consents.end(mine)
    assert.strictEqual(yield* attempt(id, sari, "sales.order.read"), "InvalidSessionToken")
    assert.strictEqual(
      (yield* Effect.flip(consents.agree({ ...mine, applicationId: uuidv7(), scopes })))._tag,
      "ApplicationNotFound",
    )
    assert.strictEqual(tenantId, mine.tenantId)
  }),
)

live("ends with the person: suspended, closed, or signed out everywhere", (client) =>
  Effect.gen(function* () {
    const fixed = yield* fixture(client)
    const { applications, auth, authorization, allow, approvalOf, as, attempt, consents } = fixed
    const { key, people, tenantId } = fixed
    const { sari } = people
    yield* allow(sari, ["sales.order.read"])

    const scopes = ["sales.order.read"] as const
    const { id } = yield* applications.install(approvalOf(scopes, ["party.read"]))
    yield* consents.agree({ ...as(sari), applicationId: id, scopes })

    const read = attempt(id, sari, "sales.order.read")
    const member = { tenantId, userAccountId: sari }
    assert.strictEqual(yield* read, "membership")

    const itself = yield* auth.authenticate(yield* key.sign(id), tenantId)
    const forSari = yield* auth.authenticate(yield* key.sign(id, { sub: sari }), tenantId)

    const peopleOf = (principal: typeof itself) => consents.people({ principal, tenantId })
    assert.deepInclude((yield* peopleOf(itself))[0], { userAccountId: sari, scopes })
    assert.strictEqual((yield* Effect.flip(peopleOf(forSari)))._tag, "AuthorizationDenied")

    // An application cannot agree for the person it acts for.
    const itselfAgain = { principal: forSari, tenantId, applicationId: id, scopes }
    assert.deepInclude(yield* Effect.flip(consents.agree(itselfAgain)), {
      reason: "ApplicationConsentNotAPerson",
    })

    yield* authorization.suspendMember(member)
    assert.strictEqual(yield* read, "InvalidSessionToken")
    assert.deepStrictEqual(yield* peopleOf(itself), [])
    yield* authorization.activateMember(member)
    assert.strictEqual(yield* read, "membership")

    const account = (status: string, signedOut: string | null) =>
      Effect.promise(
        () => client`update identity.user_accounts
          set status = ${status}, disabled_at = ${status === "disabled" ? new Date().toISOString() : null},
            session_invalidated_at = ${signedOut} where id = ${sari}`,
      )

    yield* account("disabled", null)
    assert.strictEqual(yield* read, "InvalidSessionToken")
    yield* account("active", new Date(Date.now() + 5_000).toISOString())
    assert.strictEqual(yield* read, "InvalidSessionToken")
    yield* account("active", null)

    // Who leaves and comes back agrees again.
    yield* authorization.removeMember(member)
    yield* authorization.addMember(member)
    yield* allow(sari, scopes)
    assert.strictEqual(yield* read, "InvalidSessionToken")
  }),
)

live("keeps to the legal entities that both have, and never uses emergency access", (client) =>
  Effect.gen(function* () {
    const fixed = yield* fixture(client)
    const { applications, auth, authorization, approvalOf, as, attempt, consents, roles } = fixed
    const { addLegalEntity, emergencies, key, people, tenantId } = fixed
    const { admin, sari } = people
    const [both, hers, its] = [yield* addLegalEntity, yield* addLegalEntity, yield* addLegalEntity]

    const scopes = ["sales.order.read"] as const
    const approval = { ...approvalOf(scopes), legalEntityIds: [both, its] }
    const { id } = yield* applications.install(approval)
    yield* consents.agree({ ...as(sari), applicationId: id, scopes })

    const role = yield* roles.create({ ...as(admin), name: "Penjualan", capabilities: scopes })

    for (const legalEntityId of [both, hers]) {
      yield* roles.grant({
        ...as(admin),
        userAccountId: sari,
        roleId: role.id,
        legalEntityId,
        reason: "Tim penjualan",
      })
    }

    const at = (legalEntityId: string) => attempt(id, sari, "sales.order.read", { legalEntityId })
    assert.strictEqual(yield* at(both), "role")
    assert.strictEqual(yield* at(hers), "AuthorizationDenied")
    assert.strictEqual(yield* at(its), "AuthorizationDenied")
    assert.strictEqual(yield* attempt(id, sari, "sales.order.read"), "AuthorizationDenied")

    const principal = yield* auth.authenticate(yield* key.sign(id, { sub: sari }), tenantId)
    const question = { principal, tenantId, capability: "sales.order.read" as const }
    assert.deepStrictEqual(yield* authorization.legalEntityReach(question), [both])
    assert.deepStrictEqual(yield* authorization.warehouseReach(question), {
      legalEntityIds: [both],
      warehouses: [],
    })

    const wide = yield* roles.create({ ...as(admin), name: "Darurat", capabilities: scopes })
    yield* emergencies.give({
      ...as(admin),
      userAccountId: sari,
      roleId: wide.id,
      hours: 1,
      reason: "Server mati",
    })
    const her = { ...as(sari), capability: "sales.order.read" as const }
    assert.strictEqual(yield* authorization.legalEntityReach(her), "tenant")
    assert.strictEqual(yield* at(its), "AuthorizationDenied")
    assert.deepStrictEqual(yield* authorization.legalEntityReach(question), [both])
  }),
)

live("stops a capability at its number for the day and after its last day", (client) =>
  Effect.gen(function* () {
    const fixed = yield* fixture(client)
    const { applications, allow, approvalOf, as, attempt, consents, people } = fixed
    const { admin, sari } = people
    yield* allow(sari, ["sales.order.create"])

    const create = "sales.order.create" as const
    const read = "sales.order.read" as const
    const today = new Date().toISOString().slice(0, 10)
    const approval = approvalOf([create], [create, read])

    const limits = [
      { capability: create, perDay: 2 },
      { capability: read, until: today },
    ]

    const { id, ...installed } = yield* applications.install({ ...approval, limits })
    assert.deepStrictEqual(installed.limits, limits)
    yield* consents.agree({ ...as(sari), applicationId: id, scopes: [create] })

    // In one request it asks as often as it needs to, and both ways of acting share the number.
    const request = uuidv7()
    assert.strictEqual(yield* attempt(id, undefined, create, {}, request), "application")
    assert.strictEqual(yield* attempt(id, undefined, create, {}, request), "application")
    assert.strictEqual(yield* attempt(id, sari, create), "membership")

    const late = uuidv7()
    assert.strictEqual(yield* attempt(id, sari, create, {}, late), "daily limit")
    assert.strictEqual(yield* attempt(id, undefined, create, {}, late), "daily limit")
    assert.strictEqual(yield* attempt(id, undefined, read), "application")

    const mine = { ...as(admin), applicationId: id }
    assert.strictEqual((yield* consents.changes(mine)).length, 2)

    // A higher number leaves what it did today counted, and a new day starts from nothing.
    const change = (next: ReadonlyArray<{ capability: CapabilityType; perDay?: number }>) =>
      applications.change({ ...approval, applicationId: id, limits: next })

    yield* change([{ capability: create, perDay: 3 }])
    assert.strictEqual(yield* attempt(id, undefined, create), "application")
    assert.strictEqual(yield* attempt(id, undefined, create), "daily limit")

    const passDay = Effect.promise(
      () => client`update "authorization".application_limits
        set counted_on = counted_on - 1, until = until - 1`,
    )

    yield* passDay
    assert.strictEqual(yield* attempt(id, undefined, create), "application")

    yield* applications.change({ ...approval, applicationId: id, limits })
    yield* passDay
    assert.strictEqual(yield* attempt(id, undefined, read), "AuthorizationDenied")

    const refusal = (limit: { capability: CapabilityType; perDay?: number; until?: string }) =>
      applications.change({ ...approval, applicationId: id, limits: [limit] }).pipe(
        Effect.flip,
        Effect.map((error) => ("reason" in error ? error.reason : error._tag)),
      )

    assert.strictEqual(
      yield* refusal({ capability: "party.read", until: today }),
      "ApplicationLimitNeedsScope",
    )
    assert.strictEqual(
      yield* refusal({ capability: read, perDay: 5 }),
      "ApplicationLimitCountsChanges",
    )
    assert.strictEqual(
      yield* refusal({ capability: create, until: "2026-01-01" }),
      "ApplicationLimitInPast",
    )
  }),
)

live("lets an application send a burst, then only as fast as it may", (client) =>
  Effect.gen(function* () {
    const { applications, approvalOf, rates, tenantId } = yield* fixture(client)
    const { id: applicationId } = yield* applications.install(approvalOf(["party.read"]))
    const take = Effect.exit(rates.take({ tenantId, applicationId }))

    const all = yield* Effect.forEach(Array.from({ length: 300 }), () => take, { concurrency: 10 })
    const passed = all.filter(Exit.isSuccess).length
    assert.isAtLeast(passed, 100)
    assert.isBelow(passed, 300)

    assert.deepInclude(yield* Effect.flip(rates.take({ tenantId, applicationId })), {
      retryAfterSeconds: 1,
    })

    yield* Effect.sleep("1 second")
    yield* rates.take({ tenantId, applicationId })
  }),
)
