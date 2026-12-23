import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { withTemporaryDatabase } from "../../../../tests/support/postgres-database.ts"
import { Database, uuidv7 } from "../../../foundation/mod.ts"
import { makePostgresDatabase, runMigrations } from "../../../platform/mod.ts"
import {
  AuthorizationCapabilities,
  AuthorizationDenied,
  AuthorizationService,
  makeAuthorizationService,
  makeRoleService,
  RoleAlreadyGranted,
  RoleGrantAlreadyRevoked,
  RoleGrantExpired,
  RoleGrantNotFound,
  RoleInUse,
  RoleNameTaken,
  RoleNotFound,
  SelfGrantForbidden,
  TenantMembershipNotActive,
  TenantMembershipNotFound,
} from "../mod.ts"

const databaseUrl = process.env["DATABASE_URL"]

// ADR-0170: a role bundles capabilities, a grant gives it, and nobody widens their own rights.
it.effect.skipIf(databaseUrl === undefined)(
  "grants through roles, stops at once, and refuses every way to widen one's own rights",
  () =>
    withTemporaryDatabase(databaseUrl!, (client) =>
      Effect.gen(function* () {
        yield* runMigrations(client)
        const database = makePostgresDatabase(client)

        const authorization = yield* makeAuthorizationService.pipe(
          Effect.provideService(Database, database),
        )

        const roles = yield* makeRoleService.pipe(
          Effect.provideService(Database, database),
          Effect.provideService(AuthorizationService, authorization),
        )

        const [tenantId, otherTenantId] = [uuidv7(), uuidv7()]
        const people = { admin: uuidv7(), second: uuidv7(), buyer: uuidv7(), editor: uuidv7() }

        yield* Effect.promise(async () => {
          await client`insert into auth.tenants (id, slug)
            values (${tenantId}, 'roles'), (${otherTenantId}, 'roles-other')`

          for (const [name, id] of Object.entries(people)) {
            await client`insert into identity.user_accounts (id, email)
              values (${id}, ${`${name}@roles.test`})`
          }
        })

        for (const userAccountId of Object.values(people)) {
          yield* authorization.addMember({ tenantId, userAccountId })
        }

        const { roleRead, roleConfigure, roleAssign } = AuthorizationCapabilities

        for (const [userAccountId, capability] of [
          [people.admin, roleRead],
          [people.admin, roleConfigure],
          [people.admin, roleAssign],
          [people.second, roleConfigure],
          [people.second, roleAssign],
          [people.editor, roleConfigure],
        ] as const) {
          yield* authorization.grant({ tenantId, userAccountId, capability })
        }

        const as = (userAccountId: string) => ({
          principal: { userAccountId, sessionId: "roles-session" },
          tenantId,
        })

        const admin = as(people.admin)
        const second = as(people.second)

        const may = (userAccountId: string, capability: "sales.order.read" | "party.read") =>
          authorization.authorize({ ...as(userAccountId), capability }).pipe(
            Effect.map(({ grant }) => grant),
            Effect.catchTag("AuthorizationDenied", () => Effect.succeed("denied" as const)),
          )

        /** Every read agrees on whether the buyer holds the capability. */
        const buyerHolds = (capability: "sales.order.read" | "party.read") =>
          Effect.gen(function* () {
            const holds = (yield* may(people.buyer, capability)) !== "denied"
            const holders = yield* authorization.listCapabilityHolders({ tenantId, capability })

            const effective = yield* authorization.listEffectiveCapabilities({
              tenantId,
              userAccountId: people.buyer,
            })

            assert.strictEqual(holders.includes(people.buyer), holds)
            assert.strictEqual(effective.includes(capability), holds)

            return holds
          })

        // ---- A role grants nothing until it is given, and then what it holds.
        const role = yield* roles.create({
          ...admin,
          name: " Pembelian ",
          capabilities: ["sales.order.read", "sales.order.read"],
        })

        assert.deepStrictEqual(
          [role.name, role.capabilities, role.holders],
          ["Pembelian", ["sales.order.read"], 0],
        )
        assert.isFalse(yield* buyerHolds("sales.order.read"))

        const toBuyer = {
          ...admin,
          roleId: role.id,
          userAccountId: people.buyer,
          reason: "Jabatan",
        }

        const grant = yield* roles.grant(toBuyer)
        assert.deepStrictEqual(
          [grant.roleName, grant.scope, grant.validTo, grant.grantedBy, grant.inForce],
          ["Pembelian", "tenant", null, people.admin, true],
        )
        assert.isTrue(yield* buyerHolds("sales.order.read"))
        assert.strictEqual(yield* may(people.buyer, "sales.order.read"), "role")
        assert.strictEqual((yield* roles.list(admin))[0]?.holders, 1)
        assert.instanceOf(yield* Effect.flip(roles.grant(toBuyer)), RoleAlreadyGranted)

        // A direct grant and a role may give the same capability; access names both.
        yield* authorization.grant({
          tenantId,
          userAccountId: people.buyer,
          capability: "sales.order.read",
        })
        assert.strictEqual(yield* may(people.buyer, "sales.order.read"), "membership")
        assert.deepStrictEqual(
          (yield* roles.memberAccess({ ...admin, userAccountId: people.buyer })).capabilities,
          [
            {
              capability: "sales.order.read",
              sources: [
                { role: null },
                { role: { grantId: grant.id, roleId: role.id, name: "Pembelian" } },
              ],
            },
          ],
        )
        yield* Effect.promise(
          async () =>
            await client`delete from "authorization".memberships where user_account_id = ${people.buyer}`,
        )

        // ---- A change to the role reaches its holders; a suspended member holds nothing.
        yield* roles.update({
          ...admin,
          roleId: role.id,
          capabilities: ["sales.order.read", "party.read"],
        })
        assert.isTrue(yield* buyerHolds("party.read"))
        yield* roles.update({ ...admin, roleId: role.id, capabilities: ["sales.order.read"] })
        assert.isFalse(yield* buyerHolds("party.read"))

        yield* authorization.suspendMember({ tenantId, userAccountId: people.buyer })
        assert.isFalse(yield* buyerHolds("sales.order.read"))
        assert.strictEqual((yield* roles.list(admin))[0]?.holders, 0)
        assert.instanceOf(
          yield* Effect.flip(roles.grant({ ...toBuyer, roleId: role.id })),
          TenantMembershipNotActive,
        )
        yield* authorization.activateMember({ tenantId, userAccountId: people.buyer })
        assert.isTrue(yield* buyerHolds("sales.order.read"))

        // ---- Nobody widens their own rights: not by giving, and not by filling a role they have.
        assert.instanceOf(
          yield* Effect.flip(roles.grant({ ...toBuyer, userAccountId: people.admin })),
          SelfGrantForbidden,
        )
        yield* roles.grant({ ...toBuyer, userAccountId: people.second })
        assert.instanceOf(
          yield* Effect.flip(
            roles.update({
              ...second,
              roleId: role.id,
              capabilities: ["sales.order.read", "party.read"],
            }),
          ),
          SelfGrantForbidden,
        )
        yield* roles.update({ ...second, roleId: role.id, name: "Pembelian", capabilities: [] })
        assert.isFalse(yield* buyerHolds("sales.order.read"))

        // Widening a role people have is a grant, so it also needs the right to give roles.
        const editor = as(people.editor)
        assert.instanceOf(
          yield* Effect.flip(
            roles.update({ ...editor, roleId: role.id, capabilities: ["party.read"] }),
          ),
          AuthorizationDenied,
        )
        yield* roles.update({ ...editor, roleId: role.id, description: "Tim pembelian" })
        yield* roles.update({ ...admin, roleId: role.id, capabilities: ["sales.order.read"] })

        const refusals: ReadonlyArray<Effect.Effect<unknown, { readonly _tag: string }>> = [
          roles.list(editor),
          roles.grant({ ...toBuyer, ...editor }),
          roles.revoke({ ...editor, grantId: grant.id }),
          roles.memberAccess({ ...editor, userAccountId: people.buyer }),
          roles.create({ ...as(people.buyer), name: "Lain", capabilities: [] }),
          roles.list({ ...admin, tenantId: otherTenantId }),
        ]

        for (const denied of refusals) {
          assert.instanceOf(yield* Effect.flip(denied), AuthorizationDenied)
        }

        // ---- A grant ends when it is revoked or after its last day.
        assert.instanceOf(
          yield* Effect.flip(roles.remove({ ...admin, roleId: role.id })),
          RoleInUse,
        )
        const revoked = yield* roles.revoke({ ...admin, grantId: grant.id })
        assert.deepStrictEqual([revoked.inForce, revoked.revokedBy], [false, people.admin])
        assert.isFalse(yield* buyerHolds("sales.order.read"))
        assert.instanceOf(
          yield* Effect.flip(roles.revoke({ ...admin, grantId: grant.id })),
          RoleGrantAlreadyRevoked,
        )
        assert.instanceOf(
          yield* Effect.flip(roles.revoke({ ...admin, grantId: uuidv7() })),
          RoleGrantNotFound,
        )
        assert.instanceOf(
          yield* Effect.flip(roles.grant({ ...toBuyer, validTo: "2020-01-31" })),
          RoleGrantExpired,
        )

        const today = new Date().toISOString().slice(0, 10)
        const temporary = yield* roles.grant({ ...toBuyer, validTo: today })
        assert.isTrue(yield* buyerHolds("sales.order.read"))
        yield* Effect.promise(
          async () =>
            await client`update "authorization".role_grants set valid_to = '2020-01-31'
              where id = ${temporary.id}`,
        )
        assert.isFalse(yield* buyerHolds("sales.order.read"))

        const history = yield* roles.listGrants({ ...admin, userAccountId: people.buyer })
        assert.deepStrictEqual(
          history.map(({ id, inForce }) => [id, inForce]),
          [
            [grant.id, false],
            [temporary.id, false],
          ],
        )
        assert.deepStrictEqual(
          (yield* roles.listGrants({
            ...admin,
            userAccountId: people.buyer,
            after: grant.id,
          })).map(({ id }) => id),
          [temporary.id],
        )

        // ---- A member who left and returned starts without the old roles.
        yield* roles.grant(toBuyer)
        assert.isTrue(yield* buyerHolds("sales.order.read"))
        yield* authorization.removeMember({ tenantId, userAccountId: people.buyer })
        assert.instanceOf(yield* Effect.flip(roles.grant(toBuyer)), TenantMembershipNotFound)
        yield* authorization.addMember({ tenantId, userAccountId: people.buyer })
        assert.isFalse(yield* buyerHolds("sales.order.read"))

        // ---- Names are unique while the role exists; a removed role is gone.
        assert.instanceOf(
          yield* Effect.flip(roles.create({ ...admin, name: "pembelian", capabilities: [] })),
          RoleNameTaken,
        )
        const other = yield* roles.create({ ...admin, name: "Gudang", capabilities: [] })
        assert.instanceOf(
          yield* Effect.flip(roles.update({ ...admin, roleId: other.id, name: "PEMBELIAN" })),
          RoleNameTaken,
        )
        yield* roles.remove({ ...admin, roleId: other.id })
        assert.instanceOf(
          yield* Effect.flip(roles.grant({ ...toBuyer, roleId: other.id })),
          RoleNotFound,
        )
        yield* roles.create({ ...admin, name: "Gudang", capabilities: [] })
      }),
    ),
  { timeout: 120_000 },
)
