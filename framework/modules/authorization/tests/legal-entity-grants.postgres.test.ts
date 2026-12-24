import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { accessFixture } from "../../../../tests/support/access-fixture.ts"
import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { uuidv7 } from "../../../foundation/mod.ts"
import {
  AuthorizationCapabilities,
  AuthorizationDenied,
  GrantLegalEntityNotFound,
  GrantRolePayload,
  RoleAlreadyGranted,
  RoleCannotBeLimited,
  SelfGrantForbidden,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]
const capability = "accounting.ledger.read"

// ADR-0187: a grant for one legal entity never reaches further, whichever way it is read.
it.effect.skipIf(databaseUrl === undefined)(
  "limits a role grant to one legal entity in every check and list",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, teams, tenantId, people, allow, as, addLegalEntity } =
          yield* accessFixture(client, ["admin", "second", "clerk"])

        const { roleRead, roleConfigure, roleAssign, teamCreate, teamMembershipAdd } =
          AuthorizationCapabilities

        yield* allow(people.admin, [
          roleRead,
          roleConfigure,
          roleAssign,
          teamCreate,
          teamMembershipAdd,
        ])
        yield* allow(people.second, [roleConfigure, roleAssign])
        const admin = as(people.admin)
        const here = yield* addLegalEntity
        const elsewhere = yield* addLegalEntity

        const role = yield* roles.create({
          ...admin,
          name: "Buku besar",
          capabilities: [capability],
        })

        const toClerk = {
          ...admin,
          roleId: role.id,
          userAccountId: people.clerk,
          legalEntityId: here,
          reason: "Jabatan",
        }

        const reach = (legalEntityId?: string) =>
          authorization
            .authorize({
              ...as(people.clerk),
              capability,
              ...(legalEntityId === undefined ? undefined : { legalEntityId }),
            })
            .pipe(
              Effect.map((decision) => decision.legalEntityId ?? "tenant"),
              Effect.catchTag("AuthorizationDenied", () => Effect.succeed("denied")),
            )

        const reaches = Effect.all([reach(), reach(here), reach(elsewhere)])

        const effective = authorization.listEffectiveCapabilities({
          tenantId,
          userAccountId: people.clerk,
        })

        const holders = authorization.listCapabilityHolders({ tenantId, capability })

        const limited = yield* roles.grant(toClerk)
        assert.deepStrictEqual([limited.scope, limited.legalEntityId], ["legal_entity", here])
        assert.deepStrictEqual(yield* reaches, ["denied", here, "denied"])
        const listReach = authorization.legalEntityReach({ ...as(people.clerk), capability })
        assert.deepStrictEqual(yield* listReach, [here])
        assert.deepStrictEqual(yield* holders, [])
        assert.deepStrictEqual(yield* effective, {
          tenant: [],
          legalEntities: [{ legalEntityId: here, capabilities: [capability] }],
          warehouses: [],
        })
        assert.deepStrictEqual(
          (yield* roles.memberAccess({ ...admin, userAccountId: people.clerk })).capabilities.map(
            ({ sources }) => sources.map(({ legalEntityId }) => legalEntityId),
          ),
          [[here]],
        )

        // ---- One entity per grant; the same one twice, or one that does not exist, is refused.
        assert.instanceOf(yield* Effect.flip(roles.grant(toClerk)), RoleAlreadyGranted)
        assert.instanceOf(
          yield* Effect.flip(roles.grant({ ...toClerk, legalEntityId: uuidv7() })),
          GrantLegalEntityNotFound,
        )
        const second = yield* roles.grant({ ...toClerk, legalEntityId: elsewhere })
        assert.deepStrictEqual(yield* reaches, ["denied", here, elsewhere])
        yield* roles.revoke({ ...admin, grantId: second.id })
        assert.deepStrictEqual(yield* reaches, ["denied", here, "denied"])

        // ---- A tenant-wide grant beside it covers everything, and stops alone.
        const { legalEntityId: _limit, ...everywhere } = toClerk
        const wide = yield* roles.grant(everywhere)
        assert.strictEqual(yield* listReach, "tenant")
        assert.deepStrictEqual(yield* reaches, ["tenant", "tenant", "tenant"])
        assert.deepStrictEqual(yield* holders, [people.clerk])
        yield* roles.revoke({ ...admin, grantId: wide.id })
        assert.deepStrictEqual(yield* reaches, ["denied", here, "denied"])

        // ---- A role with a capability that cannot be limited, now or later.
        const mixed = yield* roles.create({
          ...admin,
          name: "Campuran",
          capabilities: [capability, "product.product.read"],
        })

        const cannot = yield* Effect.flip(roles.grant({ ...toClerk, roleId: mixed.id }))
        assert.instanceOf(cannot, RoleCannotBeLimited)
        assert.deepStrictEqual(cannot.capabilities, ["product.product.read"])

        const widen = {
          roleId: role.id,
          capabilities: [capability, "product.product.read"],
        } as const

        assert.instanceOf(
          yield* Effect.flip(roles.update({ ...admin, ...widen })),
          RoleCannotBeLimited,
        )

        // ---- A limited holder has the role, so they cannot fill it for themselves.
        yield* roles.update({ ...admin, roleId: role.id, capabilities: [] })
        yield* roles.grant({ ...toClerk, userAccountId: people.second })
        assert.instanceOf(
          yield* Effect.flip(
            roles.update({ ...as(people.second), roleId: role.id, capabilities: [capability] }),
          ),
          SelfGrantForbidden,
        )
        assert.instanceOf(
          yield* Effect.flip(roles.grant({ ...toClerk, userAccountId: people.admin })),
          SelfGrantForbidden,
        )
        yield* roles.update({ ...admin, roleId: role.id, capabilities: [capability] })

        // ---- It stops at once, and works the same through a team.
        yield* authorization.suspendMember({ tenantId, userAccountId: people.clerk })
        assert.deepStrictEqual(yield* reaches, ["denied", "denied", "denied"])
        assert.instanceOf(yield* Effect.flip(listReach), AuthorizationDenied)
        yield* authorization.activateMember({ tenantId, userAccountId: people.clerk })
        assert.deepStrictEqual(yield* reaches, ["denied", here, "denied"])
        yield* Effect.promise(
          async () =>
            await client`update "authorization".role_grants set valid_to = '2020-01-31'
              where id = ${limited.id}`,
        )
        assert.deepStrictEqual(yield* reaches, ["denied", "denied", "denied"])

        const team = yield* teams.create({ ...admin, name: "Akuntansi", owner: people.admin })
        yield* teams.addMember({ ...admin, teamId: team.id, userAccountId: people.clerk })
        yield* roles.grant({
          ...admin,
          roleId: role.id,
          teamId: team.id,
          legalEntityId: elsewhere,
          reason: "Tim",
        })
        assert.deepStrictEqual(yield* reaches, ["denied", "denied", elsewhere])
        assert.instanceOf(
          yield* Effect.flip(authorization.authorize({ ...as(people.clerk), capability })),
          AuthorizationDenied,
        )

        // The decision names the widest reach, whichever way it was given.
        yield* roles.grant(toClerk)
        yield* roles.grant({ ...admin, roleId: role.id, teamId: team.id, reason: "Tim" })
        assert.deepStrictEqual(yield* reaches, ["tenant", "tenant", "tenant"])
      }),
    ),
  { timeout: 120_000 },
)

it.effect("refuses a payload whose scope and legal entity disagree", () =>
  Effect.gen(function* () {
    const decode = Schema.decodeUnknownEffect(GrantRolePayload)
    const base = { userAccountId: uuidv7(), reason: "Jabatan" }
    const legalEntityId = uuidv7()

    yield* decode({ ...base, scope: "legal_entity", legalEntityId })
    yield* decode({ ...base, scope: "tenant" })

    for (const refused of [
      { ...base, scope: "legal_entity" },
      { ...base, scope: "tenant", legalEntityId },
      { ...base, scope: "warehouse" },
    ]) {
      assert.strictEqual((yield* Effect.flip(decode(refused)))._tag, "SchemaError")
    }
  }),
)
