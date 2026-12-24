import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { uuidv7 } from "../../../foundation/mod.ts"
import {
  AuthorizationCapabilities,
  AuthorizationDenied,
  type CapabilityType,
  GrantEndsInPast,
  RoleAlreadyGranted,
  SelfGrantForbidden,
  SelfTeamMembershipForbidden,
  TeamInUse,
  TeamMemberAlreadyAdded,
  TeamMemberNotFound,
  TeamNameTaken,
  TeamNotFound,
  TenantMembershipNotActive,
} from "../mod.ts"
import { accessFixture } from "../../../../tests/support/access-fixture.ts"

const databaseUrl = process.env["DATABASE_URL"]
const orderRead = "sales.order.read" satisfies CapabilityType
const partyRead = "party.read" satisfies CapabilityType

// ADR-0171: a team receives roles for its members, and nobody widens their own rights through one.
it.effect.skipIf(databaseUrl === undefined)(
  "gives a team's roles to its members only while they are in it",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        const { authorization, roles, teams, tenantId, people, allow, as, access } =
          yield* accessFixture(client, ["admin", "second", "cashier", "stranger"])

        const { roleRead, roleConfigure, roleAssign, teamRead, teamCreate, teamUpdate } =
          AuthorizationCapabilities

        const { teamMembershipAdd, teamMembershipRemove } = AuthorizationCapabilities

        const all = [
          roleRead,
          roleConfigure,
          roleAssign,
          teamRead,
          teamCreate,
          teamUpdate,
          teamMembershipAdd,
          teamMembershipRemove,
        ]

        yield* allow(people.admin, all)
        yield* allow(people.second, all)
        const admin = as(people.admin)
        const second = as(people.second)

        const team = yield* teams.create({ ...admin, name: "Kasir", owner: people.second })
        const toTeam = { ...admin, teamId: team.id }

        const role = yield* roles.create({
          ...admin,
          name: "Kasir",
          capabilities: [orderRead],
        })

        const cashier = { userAccountId: people.cashier }
        const giveTeam = { ...toTeam, roleId: role.id, reason: "Shift" }

        // ---- A grant to a team reaches the people in it, and says so.
        const grant = yield* roles.grant(giveTeam)
        assert.deepStrictEqual(
          [grant.userAccountId, grant.team],
          [null, { id: team.id, name: "Kasir" }],
        )
        assert.strictEqual(yield* access(people.cashier, orderRead), "denied")

        yield* teams.addMember({ ...toTeam, ...cashier })
        assert.strictEqual(yield* access(people.cashier, orderRead), "team")
        assert.strictEqual(yield* access(people.stranger, orderRead), "denied")
        assert.strictEqual(
          (yield* authorization.authorize({ ...as(people.cashier), capability: orderRead })).teamId,
          team.id,
        )
        assert.strictEqual((yield* teams.list(admin))[0]?.members, 1)
        assert.strictEqual((yield* roles.list(admin))[0]?.holders, 1)

        // A person with the role twice counts once, and access names both ways.
        const personal = yield* roles.grant({
          ...admin,
          ...cashier,
          roleId: role.id,
          reason: "Jabatan",
        })

        assert.strictEqual(yield* access(people.cashier, orderRead), "role")
        assert.strictEqual((yield* roles.list(admin))[0]?.holders, 1)
        assert.deepStrictEqual(
          (yield* roles.memberAccess({ ...admin, ...cashier })).capabilities[0]?.sources.map(
            ({ team: through }) => through?.name ?? null,
          ),
          [null, "Kasir"],
        )
        assert.deepStrictEqual(
          (yield* roles.listGrants({ ...admin, ...cashier })).map(({ id }) => id),
          [grant.id, personal.id],
        )
        assert.deepStrictEqual(
          (yield* roles.listGrants(toTeam)).map(({ id }) => id),
          [grant.id],
        )
        yield* roles.revoke({ ...admin, grantId: personal.id })

        // ---- A suspended member holds nothing, also through a team.
        yield* authorization.suspendMember({ tenantId, ...cashier })
        assert.strictEqual(yield* access(people.cashier, orderRead), "denied")
        assert.strictEqual((yield* teams.list(admin))[0]?.members, 0)
        yield* authorization.activateMember({ tenantId, ...cashier })

        // ---- Nobody widens their own rights through a team.
        assert.instanceOf(
          yield* Effect.flip(teams.addMember({ ...toTeam, userAccountId: people.admin })),
          SelfTeamMembershipForbidden,
        )
        yield* teams.addMember({ ...toTeam, userAccountId: people.second })

        const other = yield* roles.create({ ...admin, name: "Lain", capabilities: [partyRead] })

        assert.instanceOf(
          yield* Effect.flip(
            roles.grant({ ...second, teamId: team.id, roleId: other.id, reason: "x" }),
          ),
          SelfGrantForbidden,
        )
        assert.instanceOf(
          yield* Effect.flip(
            roles.update({ ...second, roleId: role.id, capabilities: [orderRead, partyRead] }),
          ),
          SelfGrantForbidden,
        )
        yield* roles.update({ ...admin, roleId: role.id, capabilities: [orderRead, partyRead] })
        assert.strictEqual(yield* access(people.second, partyRead), "team")

        // ---- Refusals.
        assert.instanceOf(yield* Effect.flip(roles.grant(giveTeam)), RoleAlreadyGranted)
        assert.instanceOf(
          yield* Effect.flip(teams.addMember({ ...toTeam, ...cashier })),
          TeamMemberAlreadyAdded,
        )
        assert.instanceOf(
          yield* Effect.flip(
            teams.addMember({ ...toTeam, userAccountId: people.stranger, validTo: "2020-01-31" }),
          ),
          GrantEndsInPast,
        )
        assert.instanceOf(yield* Effect.flip(teams.remove(toTeam)), TeamInUse)
        assert.instanceOf(
          yield* Effect.flip(teams.addMember({ ...toTeam, ...cashier, teamId: uuidv7() })),
          TeamNotFound,
        )
        assert.instanceOf(
          yield* Effect.flip(roles.grant({ ...giveTeam, teamId: uuidv7() })),
          TeamNotFound,
        )
        assert.strictEqual(
          (yield* Effect.flip(roles.grant({ ...giveTeam, ...cashier })))._tag,
          "SchemaError",
        )
        assert.instanceOf(
          yield* Effect.flip(teams.create({ ...admin, name: "kasir", owner: people.admin })),
          TeamNameTaken,
        )
        yield* authorization.suspendMember({ tenantId, userAccountId: people.stranger })

        const refused: ReadonlyArray<Effect.Effect<unknown, { readonly _tag: string }>> = [
          teams.update({ ...toTeam, owner: people.stranger }),
          teams.addMember({ ...toTeam, userAccountId: people.stranger }),
        ]

        for (const attempt of refused) {
          assert.instanceOf(yield* Effect.flip(attempt), TenantMembershipNotActive)
        }

        assert.strictEqual(
          (yield* teams.update({ ...toTeam, name: "Kasir pagi" })).name,
          "Kasir pagi",
        )

        const outsider = as(people.cashier)

        const refusals: ReadonlyArray<Effect.Effect<unknown, { readonly _tag: string }>> = [
          teams.list(outsider),
          teams.create({ ...outsider, name: "x", owner: people.admin }),
          teams.update({ ...outsider, teamId: team.id, name: "x" }),
          teams.remove({ ...outsider, teamId: team.id }),
          teams.listMembers({ ...outsider, teamId: team.id }),
          teams.addMember({ ...outsider, teamId: team.id, userAccountId: people.admin }),
          teams.removeMember({ ...outsider, teamId: team.id, userAccountId: people.second }),
          teams.list({ ...admin, tenantId: uuidv7() }),
        ]

        for (const denied of refusals) {
          assert.instanceOf(yield* Effect.flip(denied), AuthorizationDenied)
        }

        // ---- Leaving the team ends what came through it: by removal, last day, or departure.
        const leave = { ...toTeam, ...cashier }
        yield* teams.removeMember(leave)
        assert.strictEqual(yield* access(people.cashier, orderRead), "denied")
        assert.instanceOf(yield* Effect.flip(teams.removeMember(leave)), TeamMemberNotFound)

        const today = new Date().toISOString().slice(0, 10)
        yield* teams.addMember({ ...leave, validTo: today })
        assert.strictEqual(yield* access(people.cashier, orderRead), "team")
        yield* Effect.promise(
          async () =>
            await client`update "authorization".team_memberships set valid_to = '2020-01-31'
              where user_account_id = ${people.cashier} and removed_at is null`,
        )
        assert.strictEqual(yield* access(people.cashier, orderRead), "denied")
        assert.deepStrictEqual(
          (yield* teams.listMembers(toTeam)).map(({ userAccountId }) => userAccountId),
          [people.second],
        )

        yield* teams.addMember(leave)
        yield* authorization.removeMember({ tenantId, ...cashier })
        yield* authorization.addMember({ tenantId, ...cashier })
        assert.strictEqual(yield* access(people.cashier, orderRead), "denied")

        // ---- A revoked grant ends for the whole team, and then the team can go.
        yield* roles.revoke({ ...admin, grantId: grant.id })
        assert.strictEqual(yield* access(people.second, orderRead), "denied")
        yield* teams.remove(toTeam)
        assert.deepStrictEqual(yield* teams.list(admin), [])
      }),
    ),
  { timeout: 120_000 },
)
