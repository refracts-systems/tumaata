import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { encodeJson, type Key, makeKey } from "../../../../tests/support/application-key.ts"
import { accessFixture } from "../../../../tests/support/access-fixture.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { Database, uuidv7 } from "../../../foundation/mod.ts"
import { WebCryptoLive } from "../../../platform/mod.ts"
import { makeAuthService } from "../../auth/mod.ts"
import { makeUserAccountService, UserAccountService } from "../../identity/mod.ts"
import {
  ApplicationAdmissionLive,
  ApplicationManifest,
  AuthorizationCapabilities,
  type CapabilityType,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

const manifestOf = (
  keys: ReadonlyArray<Key>,
  scopes: ReadonlyArray<CapabilityType> = ["sales.order.read"],
  optionalScopes: ReadonlyArray<CapabilityType> = [],
) => ({
  id: "kurir_cepat",
  version: "1.2.0",
  name: "Kurir Cepat",
  scopes,
  optionalScopes,
  keys: keys.map(({ published }) => published),
})

/** A tenant with an administrator, and the services as the runtime composes them. */
const fixture = Effect.fnUntraced(function* (client: Parameters<typeof accessFixture>[0]) {
  const access = yield* accessFixture(client, ["admin", "clerk"])
  const { authorization, allow, as, people, database } = access
  yield* allow(people.admin, [
    AuthorizationCapabilities.capabilityGrant,
    AuthorizationCapabilities.tenantMembershipRead,
  ])

  const databaseLayer = Layer.succeed(Database, database)

  const auth = yield* makeAuthService.pipe(
    Effect.provide(
      Layer.mergeAll(
        databaseLayer,
        WebCryptoLive,
        Layer.effect(UserAccountService, makeUserAccountService).pipe(Layer.provide(databaseLayer)),
        ApplicationAdmissionLive.pipe(Layer.provide(databaseLayer)),
      ),
    ),
  )

  const admin = as(people.admin)

  const approval = {
    ...admin,
    approvedScopes: [],
    legalEntityIds: null,
    reason: "Kurir untuk pengiriman",
  }

  /** What an application may do with a token now. */
  const attempt = (
    token: string,
    capability: CapabilityType,
    { tenantId, legalEntityId }: { tenantId: string; legalEntityId?: string } = admin,
  ) =>
    Effect.gen(function* () {
      const principal = yield* auth.authenticate(token, tenantId)

      return yield* authorization.authorize({
        principal,
        tenantId,
        capability,
        ...(legalEntityId === undefined ? undefined : { legalEntityId }),
      })
    }).pipe(Effect.match({ onSuccess: ({ grant }) => grant, onFailure: ({ _tag }) => _tag }))

  return { ...access, auth, admin, approval, attempt }
})

const live = <E>(
  name: string,
  test: (client: Parameters<typeof accessFixture>[0]) => Effect.Effect<void, E>,
) =>
  it.live.skipIf(databaseUrl === undefined)(name, () => withTemporaryDatabase(databaseUrl!, test))

// ADR-0311: only what was approved, only in this tenant, and only until it is taken away.
live("lets an application do what was approved until it is removed", (client) =>
  Effect.gen(function* () {
    const { applications, auth, authorization, admin, approval, attempt, tenantId } =
      yield* fixture(client)

    const key = yield* makeKey("a")
    const scopes = ["sales.order.read", "sales.order.create"] as const

    const installed = yield* applications.install({
      ...approval,
      manifest: manifestOf([key], scopes, ["party.read", "sales.customer.read"]),
      approvedScopes: ["party.read"],
    })

    const token = yield* key.sign(installed.id)
    assert.strictEqual(yield* attempt(token, "sales.order.read"), "application")
    assert.strictEqual(yield* attempt(token, "sales.order.create"), "application")
    assert.strictEqual(yield* attempt(token, "party.read"), "application")
    // Asked for and not approved, and never asked for.
    assert.strictEqual(yield* attempt(token, "sales.customer.read"), "AuthorizationDenied")
    assert.strictEqual(yield* attempt(token, "billing.document.read"), "AuthorizationDenied")

    // It is nobody: no member, no holder that gets work, and no tenant of a person.
    const members = yield* authorization.listMembers({ tenantId })
    assert.isFalse(members.some(({ userAccountId }) => userAccountId === installed.id))
    assert.deepStrictEqual(
      yield* authorization.listCapabilityHolders({ tenantId, capability: "sales.order.read" }),
      [],
    )
    const grant = { tenantId, userAccountId: installed.id, capability: "party.create" } as const
    assert.strictEqual(
      (yield* Effect.flip(authorization.grant(grant)))._tag,
      "TenantMembershipNotFound",
    )

    const [listed] = yield* applications.list(admin)
    const today = new Date().toISOString().slice(0, 10)
    assert.deepStrictEqual(listed?.capabilities, [
      { capability: "party.read", lastUsedOn: today },
      { capability: "sales.order.create", lastUsedOn: today },
      { capability: "sales.order.read", lastUsedOn: today },
    ])

    const again = { ...approval, manifest: manifestOf([key]) }
    assert.strictEqual(
      (yield* Effect.flip(applications.install(again)))._tag,
      "ApplicationAlreadyInstalled",
    )

    yield* applications.remove({ ...admin, applicationId: installed.id, reason: "Ganti kurir" })
    assert.strictEqual(yield* attempt(token, "sales.order.read"), "InvalidSessionToken")
    assert.isNotNull((yield* applications.list(admin))[0]?.removedAt)

    // A principal from before the removal holds nothing either.
    const principal = {
      userAccountId: installed.id,
      sessionId: "s",
      authentication: "application" as const,
    }

    const late = authorization.authorize({ principal, tenantId, capability: "sales.order.read" })
    assert.strictEqual((yield* Effect.flip(late))._tag, "AuthorizationDenied")

    // Installed again it is another one, and a token of the first does not open it.
    const second = yield* applications.install(again)
    assert.notStrictEqual(second.id, installed.id)
    assert.strictEqual(yield* attempt(token, "sales.order.read"), "InvalidSessionToken")

    const history = yield* Effect.promise(
      () => client`select subject, reason, before is null as added, after is null as ended
        from "authorization".rule_changes where rule = 'authorization.application' order by id`,
    )

    assert.deepStrictEqual(
      history.map(({ subject, reason, added, ended }) => [subject, reason, added, ended]),
      [
        ["kurir_cepat", "Kurir untuk pengiriman", true, false],
        ["kurir_cepat", "Ganti kurir", false, true],
        ["kurir_cepat", "Kurir untuk pengiriman", true, false],
      ],
    )
    assert.strictEqual((yield* Effect.flip(auth.authenticate(token)))._tag, "InvalidSessionToken")
  }),
)

live("refuses a token that is not the application's own, now, for this tenant", (client) =>
  Effect.gen(function* () {
    const { applications, approval, attempt, tenantId } = yield* fixture(client)
    const key = yield* makeKey("a")
    const stranger = yield* makeKey("a")

    const { id } = yield* applications.install({ ...approval, manifest: manifestOf([key]) })
    const now = Math.floor(Date.now() / 1_000)
    const otherTenantId = uuidv7()

    yield* Effect.promise(
      () => client`insert into auth.tenants (id, slug) values (${otherTenantId}, 'other')`,
    )

    const good = yield* key.sign(id)
    const [head, body, signature] = good.split(".")

    const read = (token: string, tenant = tenantId) =>
      attempt(token, "sales.order.read", { tenantId: tenant })

    assert.strictEqual(yield* read(good), "application")
    assert.strictEqual(yield* read(good, otherTenantId), "InvalidSessionToken")

    const refused = {
      "another key": yield* stranger.sign(id),
      "another installation": yield* key.sign(uuidv7()),
      "no installation": yield* key.sign("kurir_cepat"),
      "another audience": yield* key.sign(id, { aud: "elsewhere" }),
      "past its end": yield* key.sign(id, { iat: now - 200, exp: now - 1 }),
      "too long": yield* key.sign(id, { exp: now + 3_600 }),
      "from later": yield* key.sign(id, { iat: now + 120, exp: now + 240 }),
      "an unknown key": yield* key.sign(id, {}, { kid: "b" }),
      "another algorithm": yield* key.sign(id, {}, { alg: "ES256" }),
      "no signature": yield* key.sign(id, {}, { alg: "none" }),
      "another kind of token": yield* key.sign(id, {}, { typ: "JWT" }),
      "changed after signing": [
        head,
        encodeJson({ iss: id, aud: "tumaata", iat: now, exp: now + 121 }),
        signature,
      ].join("."),
      "cut off": `${head}.${body}`,
    }

    for (const [why, token] of Object.entries(refused)) {
      assert.strictEqual(yield* read(token), "InvalidSessionToken", why)
    }
  }),
)

live("keeps an application within its legal entities and lets its keys change", (client) =>
  Effect.gen(function* () {
    const { applications, auth, authorization, approval, attempt, addLegalEntity, tenantId } =
      yield* fixture(client)

    const here = yield* addLegalEntity
    const elsewhere = yield* addLegalEntity
    const [old, next] = [yield* makeKey("old"), yield* makeKey("next")]

    const { id } = yield* applications.install({
      ...approval,
      manifest: manifestOf([old]),
      legalEntityIds: [here],
    })

    const token = yield* old.sign(id)

    const at = (legalEntityId?: string) =>
      attempt(token, "sales.order.read", {
        tenantId,
        ...(legalEntityId === undefined ? undefined : { legalEntityId }),
      })

    assert.strictEqual(yield* at(here), "application")
    assert.strictEqual(yield* at(elsewhere), "AuthorizationDenied")
    assert.strictEqual(yield* at(), "AuthorizationDenied")

    const principal = yield* auth.authenticate(token, tenantId)
    const question = { principal, tenantId, capability: "sales.order.read" as const }
    assert.deepStrictEqual(yield* authorization.legalEntityReach(question), [here])
    assert.deepStrictEqual(yield* authorization.warehouseReach(question), {
      legalEntityIds: [here],
      warehouses: [],
    })

    const change = (keys: ReadonlyArray<Key>, scopes?: ReadonlyArray<CapabilityType>) =>
      applications.change({
        ...approval,
        applicationId: id,
        manifest: manifestOf(keys, scopes),
        reason: "Ganti kunci",
      })

    // Both keys open the API while one takes over from the other.
    yield* change([old, next])
    const nextToken = yield* next.sign(id)
    assert.strictEqual(yield* at(elsewhere), "application")
    assert.strictEqual(yield* attempt(nextToken, "sales.order.read"), "application")
    assert.strictEqual((yield* applications.list(approval))[0]?.legalEntityIds, null)

    // The old key and the right that the new approval leaves out end at once.
    yield* change([next], ["product.product.read"])
    assert.strictEqual(yield* at(here), "InvalidSessionToken")
    assert.strictEqual(yield* attempt(nextToken, "sales.order.read"), "AuthorizationDenied")
    assert.strictEqual(yield* attempt(nextToken, "product.product.read"), "application")
  }),
)

live("refuses an approval that gives too much", (client) =>
  Effect.gen(function* () {
    const { applications, approval, addLegalEntity, as, people, tenantId } = yield* fixture(client)
    const key = yield* makeKey("a")
    const here = yield* addLegalEntity

    const refusal = (changes: Partial<Parameters<typeof applications.install>[0]>) =>
      applications.install({ ...approval, manifest: manifestOf([key]), ...changes }).pipe(
        Effect.flip,
        Effect.map((error) => ("reason" in error ? error.reason : error._tag)),
      )

    for (const capability of [
      "settlement.payment.make",
      "accounting.journal.post",
      "authorization.capability.grant",
      "authorization.sign_in_history.read",
      "identity.directory.read",
      "inventory.stock.adjust",
    ] as const) {
      const manifest = manifestOf([key], [capability])
      assert.strictEqual(yield* refusal({ manifest }), "ApplicationScopeNotOffered", capability)
    }

    assert.strictEqual(
      yield* refusal({ approvedScopes: ["party.read"] }),
      "ApplicationScopeNotAsked",
    )
    assert.strictEqual(
      yield* refusal({ manifest: manifestOf([key], ["party.create"]), legalEntityIds: [here] }),
      "ApplicationScopeCannotBeLimited",
    )
    assert.strictEqual(
      yield* refusal({ manifest: { ...manifestOf([key]), id: "sales" } }),
      "ApplicationNameReserved",
    )
    assert.strictEqual(yield* refusal({ legalEntityIds: [uuidv7()] }), "GrantLegalEntityNotFound")
    assert.strictEqual(yield* refusal(as(people.clerk)), "AuthorizationDenied")

    yield* Effect.promise(
      () => client`insert into "authorization".duty_rules
        (tenant_id, first_capability, second_capability, risk, created_by)
        values (${tenantId}, 'party.create', 'sales.order.create', 'Pelanggan palsu', 'test')`,
    )
    assert.strictEqual(
      yield* refusal({ manifest: manifestOf([key], ["party.create", "sales.order.create"]) }),
      "DutyConflictOpen",
    )
    assert.deepStrictEqual(yield* applications.list(approval), [])
  }),
)

it.effect("refuses a private key and parts of a manifest that nothing reads yet", () =>
  Effect.gen(function* () {
    const key = yield* makeKey("a")
    const manifest = manifestOf([key])

    const accepts = (value: Schema.Json) =>
      Schema.decodeUnknownEffect(ApplicationManifest)(value).pipe(
        Effect.result,
        Effect.map(Result.isSuccess),
      )

    assert.isTrue(yield* accepts(manifest))
    assert.isFalse(yield* accepts({ ...manifest, keys: [{ ...key.published, d: key.secret }] }))
    assert.isFalse(yield* accepts({ ...manifest, keys: [key.published, key.published] }))
    assert.isFalse(yield* accepts({ ...manifest, listens: ["sales.delivery.shipped@1"] }))
  }),
)
