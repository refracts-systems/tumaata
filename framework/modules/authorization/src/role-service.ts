import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Schema from "effect/Schema"

import {
  roleCapabilities,
  roleGrants,
  roles,
  teams,
  tenantMemberships,
} from "../../../../db/schema/authorization.ts"
import { Database, type DatabaseFailure, isDatabaseConstraint } from "../../../foundation/mod.ts"
import { AuthorizationCapabilities, isKnownCapability } from "./capabilities.ts"
import { AuthorizationService, type Capability } from "./contract.ts"
import { guardDuties } from "./duty-conflicts.ts"
import { effectiveGrants, roleHolders } from "./effective-grants.ts"
import {
  RoleGrantAlreadyRevoked,
  RoleGrantNotFound,
  RoleInUse,
  RoleNameTaken,
  SelfGrantForbidden,
} from "./errors.ts"
import {
  CreateRoleInput,
  GrantRoleInput,
  ListRoleGrantsInput,
  ListRolesInput,
  type MemberAccess,
  MemberAccessInput,
  RevokeRoleGrantInput,
  type Role,
  RoleInput,
  RoleService,
  UpdateRoleInput,
} from "./role-contract.ts"
import { requireNotPast, teamsOf } from "./recipients.ts"
import { makeRoleGrants, type RoleKey, thisRole } from "./role-grants.ts"
import { scopedCommand } from "./scoped-command.ts"

const nameTaken = (tenantId: string, name: string) =>
  Effect.mapError((error: DatabaseFailure) =>
    isDatabaseConstraint(error, "roles_name_key") ? new RoleNameTaken({ tenantId, name }) : error,
  )

export const makeRoleService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)
  const grants = yield* makeRoleGrants
  const { grantsInForce, holdsRole, lockRole, requireLimitable } = grants

  /** The roles with their capabilities and holders; one role when an id is given. */
  const readRoles = Effect.fnUntraced(function* (tenantId: string, roleId?: string) {
    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(roles)
          .where(
            and(
              eq(roles.tenantId, tenantId),
              isNull(roles.removedAt),
              roleId === undefined ? undefined : eq(roles.id, roleId),
            ),
          )
          .orderBy(asc(sql`lower(${roles.name})`)),
      "authorization.role.list",
    )

    const capabilities = yield* database.query(
      (db) =>
        db
          .select({ roleId: roleCapabilities.roleId, capability: roleCapabilities.capability })
          .from(roleCapabilities)
          .where(
            and(
              eq(roleCapabilities.tenantId, tenantId),
              isNull(roleCapabilities.removedAt),
              roleId === undefined ? undefined : eq(roleCapabilities.roleId, roleId),
            ),
          )
          .orderBy(asc(roleCapabilities.capability)),
      "authorization.role.capabilities",
    )

    const holders = yield* database.query((db) => {
      const reached = roleHolders(db)

      return db
        .select({
          roleId: reached.roleId,
          count: sql<number>`count(distinct ${reached.userAccountId})::int`,
        })
        .from(reached)
        .innerJoin(
          tenantMemberships,
          and(
            eq(tenantMemberships.tenantId, reached.tenantId),
            eq(tenantMemberships.userAccountId, reached.userAccountId),
            eq(tenantMemberships.status, "active"),
          ),
        )
        .where(
          and(
            eq(reached.tenantId, tenantId),
            roleId === undefined ? undefined : eq(reached.roleId, roleId),
          ),
        )
        .groupBy(reached.roleId)
    }, "authorization.role.holders")

    const held = new Map(holders.map((row) => [row.roleId, row.count]))
    const byRole = Map.groupBy(capabilities, (row) => row.roleId)

    return rows.map((role): Role => ({
      id: role.id,
      tenantId,
      name: role.name,
      description: role.description,
      capabilities: (byRole.get(role.id) ?? []).flatMap(({ capability }) =>
        isKnownCapability(capability) ? [capability] : [],
      ),
      holders: held.get(role.id) ?? 0,
      template:
        role.templateKey === null || role.templateVersion === null
          ? null
          : { key: role.templateKey, version: role.templateVersion },
    }))
  })

  const addCapabilities = (key: RoleKey, capabilities: ReadonlyArray<Capability>, by: string) =>
    capabilities.length === 0
      ? Effect.void
      : database.query(
          (db) =>
            db.insert(roleCapabilities).values(
              capabilities.map((capability) => ({
                tenantId: key.tenantId,
                roleId: key.roleId,
                capability,
                addedBy: by,
              })),
            ),
          "authorization.role.capabilities.add",
        )

  /** Makes the role's capabilities the given set; the caller has locked the role. */
  const replaceCapabilities = Effect.fnUntraced(function* (
    decoded: Schema.Schema.Type<typeof UpdateRoleInput>,
    wanted: ReadonlySet<Capability>,
  ) {
    const { principal, tenantId, roleId } = decoded
    const [role] = yield* readRoles(tenantId, roleId)
    const current = new Set(role?.capabilities)
    const added = [...wanted.difference(current)]
    const removed = [...current.difference(wanted)]

    if (added.length > 0) {
      const given = yield* grantsInForce(decoded)

      if (yield* holdsRole(decoded, principal.userAccountId)) {
        return yield* Effect.fail(new SelfGrantForbidden({ tenantId, roleId }))
      }

      if (given.length > 0) {
        yield* authorization.authorize({
          principal,
          tenantId,
          capability: AuthorizationCapabilities.roleAssign,
        })
      }

      for (const place of given.filter(({ legalEntityId }) => legalEntityId !== null)) {
        yield* requireLimitable(decoded, added, place)
      }
    }

    if (removed.length > 0) {
      yield* database.query(
        (db) =>
          db
            .update(roleCapabilities)
            .set({ removedAt: sql`now()`, removedBy: principal.userAccountId })
            .where(
              and(
                eq(roleCapabilities.tenantId, tenantId),
                eq(roleCapabilities.roleId, roleId),
                isNull(roleCapabilities.removedAt),
                inArray(roleCapabilities.capability, removed),
              ),
            ),
        "authorization.role.capabilities.remove",
      )
    }

    yield* addCapabilities(decoded, added, principal.userAccountId)
  })

  const list = Effect.fn("RoleService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListRolesInput>,
  ) {
    const decoded = yield* authorized(ListRolesInput, AuthorizationCapabilities.roleRead)(input)

    return yield* readRoles(decoded.tenantId)
  })

  const create = Effect.fn("RoleService.create")(function* (
    input: Schema.Codec.Encoded<typeof CreateRoleInput>,
  ) {
    const decoded = yield* authorized(
      CreateRoleInput,
      AuthorizationCapabilities.roleConfigure,
    )(input)

    const { principal, tenantId, name, description = "" } = decoded
    const by = principal.userAccountId

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const [role] = yield* database
          .query(
            (db) =>
              db
                .insert(roles)
                .values({ tenantId, name, description, createdBy: by })
                .returning({ id: roles.id }),
            "authorization.role.create",
          )
          .pipe(nameTaken(tenantId, name))

        const roleId = role!.id
        yield* addCapabilities({ tenantId, roleId }, [...new Set(decoded.capabilities)], by)

        return (yield* readRoles(tenantId, roleId))[0]!
      }),
      "authorization.role.create.atomic",
    )
  })

  const update = Effect.fn("RoleService.update")(function* (
    input: Schema.Codec.Encoded<typeof UpdateRoleInput>,
  ) {
    const decoded = yield* authorized(
      UpdateRoleInput,
      AuthorizationCapabilities.roleConfigure,
    )(input)

    const { tenantId, roleId, capabilities } = decoded

    const change = Effect.gen(function* () {
      const role = yield* lockRole(decoded)
      const { name = role.name, description = role.description } = decoded

      if (capabilities !== undefined) {
        yield* replaceCapabilities(decoded, new Set(capabilities))
      }

      yield* database
        .query(
          (db) =>
            db
              .update(roles)
              .set({ name, description, updatedAt: sql`now()` })
              .where(thisRole(decoded)),
          "authorization.role.update",
        )
        .pipe(nameTaken(tenantId, name))

      return (yield* readRoles(tenantId, roleId))[0]!
    })

    return yield* database.withTransaction(
      capabilities === undefined ? change : guardDuties(database, tenantId, change),
      "authorization.role.update.atomic",
    )
  })

  const remove = Effect.fn("RoleService.remove")(function* (
    input: Schema.Codec.Encoded<typeof RoleInput>,
  ) {
    const decoded = yield* authorized(RoleInput, AuthorizationCapabilities.roleConfigure)(input)
    const { principal, tenantId, roleId } = decoded

    yield* database.withTransaction(
      Effect.gen(function* () {
        yield* lockRole(decoded)

        if ((yield* grantsInForce(decoded)).length > 0) {
          return yield* Effect.fail(new RoleInUse({ tenantId, roleId }))
        }

        yield* database.query(
          (db) =>
            db
              .update(roles)
              .set({ removedAt: sql`now()`, removedBy: principal.userAccountId })
              .where(thisRole(decoded)),
          "authorization.role.remove",
        )
      }),
      "authorization.role.remove.atomic",
    )
  })

  const grant = Effect.fn("RoleService.grant")(function* (
    input: Schema.Codec.Encoded<typeof GrantRoleInput>,
  ) {
    const decoded = yield* authorized(GrantRoleInput, AuthorizationCapabilities.roleAssign)(input)
    yield* requireNotPast(database, decoded.tenantId, decoded.validTo)

    return yield* grants.give(decoded)
  })

  const revoke = Effect.fn("RoleService.revoke")(function* (
    input: Schema.Codec.Encoded<typeof RevokeRoleGrantInput>,
  ) {
    const decoded = yield* authorized(
      RevokeRoleGrantInput,
      AuthorizationCapabilities.roleAssign,
    )(input)

    const { principal, tenantId, grantId } = decoded
    const thisGrant = and(eq(roleGrants.tenantId, tenantId), eq(roleGrants.id, grantId))

    const revoked = yield* database.query(
      (db) =>
        db
          .update(roleGrants)
          .set({ revokedAt: sql`now()`, revokedBy: principal.userAccountId })
          .where(and(thisGrant, isNull(roleGrants.revokedAt)))
          .returning({ id: roleGrants.id }),
      "authorization.role_grant.revoke",
    )

    const [found] = yield* grants.read(thisGrant, 1)

    if (found === undefined) return yield* Effect.fail(new RoleGrantNotFound({ tenantId, grantId }))

    return revoked.length === 0
      ? yield* Effect.fail(new RoleGrantAlreadyRevoked({ tenantId, grantId }))
      : found
  })

  const listGrants = Effect.fn("RoleService.listGrants")(function* (
    input: Schema.Codec.Encoded<typeof ListRoleGrantsInput>,
  ) {
    const decoded = yield* authorized(
      ListRoleGrantsInput,
      AuthorizationCapabilities.roleRead,
    )(input)

    const { tenantId, roleId, userAccountId, teamId, after, limit = 200 } = decoded

    const inTeams =
      userAccountId === undefined ? [] : yield* teamsOf(database, tenantId, userAccountId)

    return yield* grants.read(
      and(
        eq(roleGrants.tenantId, tenantId),
        teamId === undefined ? undefined : eq(roleGrants.teamId, teamId),
        roleId === undefined ? undefined : eq(roleGrants.roleId, roleId),
        userAccountId === undefined
          ? undefined
          : or(eq(roleGrants.userAccountId, userAccountId), inArray(roleGrants.teamId, inTeams)),
        after === undefined ? undefined : gt(roleGrants.id, after),
      ),
      limit,
    )
  })

  const memberAccess = Effect.fn("RoleService.memberAccess")(function* (
    input: Schema.Codec.Encoded<typeof MemberAccessInput>,
  ) {
    const decoded = yield* authorized(MemberAccessInput, AuthorizationCapabilities.roleRead)(input)
    const { tenantId, userAccountId } = decoded
    const { status } = yield* authorization.getMember({ tenantId, userAccountId })

    const rows = yield* database.query((db) => {
      const { held } = effectiveGrants(db)

      return db
        .select({
          capability: held.capability,
          grantId: roleGrants.id,
          roleId: roles.id,
          name: roles.name,
          teamId: teams.id,
          teamName: teams.name,
          legalEntityId: held.legalEntityId,
          warehouseId: held.warehouseId,
        })
        .from(held)
        .leftJoin(roleGrants, eq(roleGrants.id, held.roleGrantId))
        .leftJoin(roles, eq(roles.id, roleGrants.roleId))
        .leftJoin(teams, eq(teams.id, held.teamId))
        .where(and(eq(held.tenantId, tenantId), eq(held.userAccountId, userAccountId)))
        .orderBy(asc(held.capability), asc(held.source), asc(roles.name))
    }, "authorization.member.access")

    const byCapability = Map.groupBy(rows, (row) => row.capability)

    return {
      userAccountId,
      status,
      capabilities: [...byCapability].flatMap(([capability, sources]) =>
        isKnownCapability(capability)
          ? [
              {
                capability,
                sources: sources.map(
                  ({ grantId, roleId, name, teamId, teamName, legalEntityId, warehouseId }) => ({
                    role:
                      grantId === null || roleId === null || name === null
                        ? null
                        : { grantId, roleId, name },
                    team:
                      teamId === null || teamName === null ? null : { id: teamId, name: teamName },
                    legalEntityId,
                    warehouseId,
                  }),
                ),
              },
            ]
          : [],
      ),
    } satisfies MemberAccess
  })

  return {
    list,
    create,
    update,
    remove,
    grant,
    revoke,
    listGrants,
    memberAccess,
  } satisfies RoleService
})

export const RolesLive = Layer.effect(RoleService, makeRoleService)
