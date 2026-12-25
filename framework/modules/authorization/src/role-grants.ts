import { and, asc, eq, isNull, type SQL, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { roleCapabilities, roleGrants, roles, teams } from "../../../../db/schema/authorization.ts"
import { Database } from "../../../foundation/mod.ts"
import {
  beyondWarehouseCapabilities,
  isKnownCapability,
  tenantOnlyCapabilities,
} from "./capabilities.ts"
import { AuthorizationService, type Capability } from "./contract.ts"
import { guardDuties } from "./duty-conflicts.ts"
import { roleGrantInForce, roleHolders } from "./effective-grants.ts"
import {
  GrantLegalEntityNotFound,
  GrantWarehouseNotFound,
  RoleAlreadyGranted,
  RoleCannotBeLimited,
  RoleNotFound,
  SelfGrantForbidden,
} from "./errors.ts"
import { isInTeam, lockTeam, requireActiveMember } from "./recipients.ts"
import {
  GrantLegalEntities,
  type GrantRoleInput,
  GrantWarehouses,
  type RoleGrant,
} from "./role-contract.ts"

const grantSelection = {
  grant: roleGrants,
  roleName: roles.name,
  teamName: teams.name,
  inForce: sql<boolean>`${roleGrantInForce}`,
}

type GrantRow = {
  readonly grant: typeof roleGrants.$inferSelect
  readonly roleName: string
  readonly teamName: string | null
  readonly inForce: boolean
}

const toGrant = ({ grant, roleName, teamName, inForce }: GrantRow): RoleGrant => ({
  id: grant.id,
  tenantId: grant.tenantId,
  roleId: grant.roleId,
  roleName,
  userAccountId: grant.userAccountId,
  team: grant.teamId === null ? null : { id: grant.teamId, name: teamName ?? "" },
  scope:
    grant.legalEntityId === null
      ? "tenant"
      : grant.warehouseId === null
        ? "legal_entity"
        : "warehouse",
  legalEntityId: grant.legalEntityId,
  warehouseId: grant.warehouseId,
  validTo: grant.validTo,
  endsAt: grant.endsAt?.toISOString() ?? null,
  reason: grant.reason,
  grantedBy: grant.grantedBy,
  grantedAt: grant.createdAt.toISOString(),
  revokedAt: grant.revokedAt?.toISOString() ?? null,
  revokedBy: grant.revokedBy,
  inForce,
})

export type RoleKey = { readonly tenantId: string; readonly roleId: string }

export const thisRole = ({ tenantId, roleId }: RoleKey) =>
  and(eq(roles.tenantId, tenantId), eq(roles.id, roleId), isNull(roles.removedAt))

/** A grant to write; emergency access names the hours it lasts instead of a last day. */
type NewGrant = typeof GrantRoleInput.Type & { readonly emergencyHours?: number }

/** Where a role is or would be given. */
type GrantPlace = RoleKey & {
  readonly legalEntityId?: string | undefined
  readonly warehouseId?: string | undefined
}

/** A person or a team, in one place. */
type GrantHolder = {
  readonly userAccountId: string | null
  readonly teamId: string | null
  readonly legalEntityId: string | null
  readonly warehouseId: string | null
}

/** Writes and reads role grants, for the ordinary grants of Roles and for emergency access. */
export const makeRoleGrants = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const legalEntities = yield* GrantLegalEntities
  const warehouses = yield* GrantWarehouses

  const read = (filter: SQL | undefined, limit: number) =>
    database
      .query(
        (db) =>
          db
            .select(grantSelection)
            .from(roleGrants)
            .innerJoin(
              roles,
              and(eq(roles.tenantId, roleGrants.tenantId), eq(roles.id, roleGrants.roleId)),
            )
            .leftJoin(
              teams,
              and(eq(teams.tenantId, roleGrants.tenantId), eq(teams.id, roleGrants.teamId)),
            )
            .where(filter)
            .orderBy(asc(roleGrants.id))
            .limit(limit),
        "authorization.role_grant.list",
      )
      .pipe(Effect.map((rows) => rows.map(toGrant)))

  const capabilitiesOf = ({ tenantId, roleId }: RoleKey) =>
    database
      .query(
        (db) =>
          db
            .select({ capability: roleCapabilities.capability })
            .from(roleCapabilities)
            .where(
              and(
                eq(roleCapabilities.tenantId, tenantId),
                eq(roleCapabilities.roleId, roleId),
                isNull(roleCapabilities.removedAt),
              ),
            ),
        "authorization.role.capabilities_of",
      )
      .pipe(
        Effect.map((rows) =>
          rows.flatMap(({ capability }) => (isKnownCapability(capability) ? [capability] : [])),
        ),
      )

  const roleNotFound = ({ tenantId, roleId }: RoleKey) =>
    Effect.fail(new RoleNotFound({ tenantId, roleId }))

  /** Locks the role, so that giving it and changing it happen one after the other. */
  const lockRole = Effect.fnUntraced(function* (key: RoleKey) {
    const [role] = yield* database.query(
      (db) => db.select().from(roles).where(thisRole(key)).for("update"),
      "authorization.role.lock",
    )

    return role ?? (yield* roleNotFound(key))
  })

  const grantsInForce = ({ tenantId, roleId }: RoleKey) =>
    database.query(
      (db) =>
        db
          .select({
            id: roleGrants.id,
            userAccountId: roleGrants.userAccountId,
            teamId: roleGrants.teamId,
            legalEntityId: roleGrants.legalEntityId,
            warehouseId: roleGrants.warehouseId,
            emergency: roleGrants.emergency,
          })
          .from(roleGrants)
          .where(
            and(eq(roleGrants.tenantId, tenantId), eq(roleGrants.roleId, roleId), roleGrantInForce),
          ),
      "authorization.role.grants_in_force",
    )

  /** Whether a grant in force reaches the person, also through a team. */
  const holdsRole = ({ tenantId, roleId }: RoleKey, userAccountId: string) =>
    database
      .query((db) => {
        const reached = roleHolders(db)

        return db
          .select({ roleId: reached.roleId })
          .from(reached)
          .where(
            and(
              eq(reached.tenantId, tenantId),
              eq(reached.roleId, roleId),
              eq(reached.userAccountId, userAccountId),
            ),
          )
          .limit(1)
      }, "authorization.role.held_by")
      .pipe(Effect.map((rows) => rows.length > 0))

  /** Refuses capabilities that a grant for this one legal entity or warehouse cannot give. */
  const requireLimitable = (
    { tenantId, roleId }: RoleKey,
    capabilities: Iterable<Capability>,
    { warehouseId }: { readonly warehouseId: string | null },
  ) => {
    const beyond =
      warehouseId === null
        ? tenantOnlyCapabilities(capabilities)
        : beyondWarehouseCapabilities(capabilities)

    return beyond.length === 0
      ? Effect.void
      : Effect.fail(new RoleCannotBeLimited({ tenantId, roleId, capabilities: beyond }))
  }

  /** Refuses a recipient that is the caller, that holds nothing now, or that does not exist. */
  const requireRecipient = Effect.fnUntraced(function* (decoded: NewGrant) {
    const { principal, tenantId, roleId, userAccountId, teamId } = decoded
    const toOneself = Effect.fail(new SelfGrantForbidden({ tenantId, roleId }))

    if (userAccountId !== undefined) {
      return yield* userAccountId === principal.userAccountId
        ? toOneself
        : requireActiveMember(authorization, tenantId, userAccountId)
    }

    if (teamId !== undefined) {
      yield* lockTeam(database, { tenantId, teamId })

      if (yield* isInTeam(database, { tenantId, teamId }, principal.userAccountId)) {
        return yield* toOneself
      }
    }
  })

  /** The legal entity that a grant names or that its warehouse belongs to; null for the tenant. */
  const entityOf = Effect.fnUntraced(function* ({
    tenantId,
    legalEntityId,
    warehouseId,
  }: GrantPlace) {
    if (warehouseId !== undefined) {
      return (
        (yield* warehouses.legalEntityOf(tenantId, warehouseId)) ??
        (yield* Effect.fail(new GrantWarehouseNotFound({ tenantId, warehouseId })))
      )
    }

    if (legalEntityId !== undefined && !(yield* legalEntities.exists(tenantId, legalEntityId))) {
      return yield* Effect.fail(new GrantLegalEntityNotFound({ tenantId, legalEntityId }))
    }

    return legalEntityId ?? null
  })

  /** Where a grant holds. Refuses a place that does not exist or that the role cannot be limited to. */
  const placeOf = Effect.fnUntraced(function* (grant: GrantPlace) {
    const legalEntityId = yield* entityOf(grant)
    const place = { legalEntityId, warehouseId: grant.warehouseId ?? null }

    if (legalEntityId !== null) {
      yield* requireLimitable(grant, yield* capabilitiesOf(grant), place)
    }

    return place
  })

  /** Refuses what the holder already has. Emergency access is in the way of emergency access only. */
  const requireNotGranted = Effect.fnUntraced(function* (
    key: RoleKey,
    holder: GrantHolder,
    emergency = false,
  ) {
    const existing = (yield* grantsInForce(key)).find(
      (found) =>
        found.userAccountId === holder.userAccountId &&
        found.teamId === holder.teamId &&
        found.legalEntityId === holder.legalEntityId &&
        found.warehouseId === holder.warehouseId &&
        (emergency || !found.emergency),
    )

    if (existing !== undefined) {
      const { tenantId, roleId } = key

      return yield* Effect.fail(new RoleAlreadyGranted({ tenantId, roleId, grantId: existing.id }))
    }
  })

  /** Checks and writes one grant; the caller has authorized it and checked how long it lasts. */
  const give = (decoded: NewGrant) => {
    const { principal, tenantId, roleId, validTo, emergencyHours } = decoded
    const emergency = emergencyHours !== undefined

    const recipient = {
      userAccountId: decoded.userAccountId ?? null,
      teamId: decoded.teamId ?? null,
    }

    const write = Effect.gen(function* () {
      yield* lockRole(decoded)
      yield* requireRecipient(decoded)
      const place = yield* placeOf(decoded)
      yield* requireNotGranted(decoded, { ...recipient, ...place }, emergency)

      const [created] = yield* database.query(
        (db) =>
          db
            .insert(roleGrants)
            .values({
              tenantId,
              roleId,
              ...recipient,
              ...place,
              validTo: validTo ?? null,
              emergency,
              endsAt: emergency ? sql`now() + make_interval(hours => ${emergencyHours})` : null,
              reason: decoded.reason,
              grantedBy: principal.userAccountId,
            })
            .returning({ id: roleGrants.id }),
        "authorization.role_grant.create",
      )

      return (yield* read(eq(roleGrants.id, created!.id), 1))[0]!
    })

    return database.withTransaction(
      guardDuties(database, tenantId, write),
      "authorization.role_grant.create.atomic",
    )
  }

  return {
    read,
    give,
    grantsInForce,
    holdsRole,
    lockRole,
    placeOf,
    requireLimitable,
    requireNotGranted,
  }
})
