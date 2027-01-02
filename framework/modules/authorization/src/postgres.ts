import { and, asc, eq, ilike, inArray, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  emergencyActions,
  emergencyUses,
  memberships,
  teamMemberships,
  teams,
  tenantMemberships,
} from "../../../../db/schema/authorization.ts"
import {
  DatabaseFailure,
  type DatabaseService,
  isDatabaseConstraint,
  omitUndefined,
} from "../../../foundation/mod.ts"
import {
  applicationOf,
  countApplicationChange,
  readApplicationPlaces,
} from "./application-grants.ts"
import { AuthorizationCapabilities, isKnownCapability } from "./capabilities.ts"
import { recordUse, usedToday } from "./capability-use.ts"
import {
  AddTenantMembershipInput,
  CapabilityHoldersInput,
  AuthorizationDecision,
  AuthorizationInput,
  LegalEntityReachInput,
  AuthorizationService,
  type DirectCapabilityGrant,
  GrantCapabilityInput,
  type LegalEntityReach,
  type WarehouseReach,
  ListAccessibleTenantsInput,
  ListTenantMembershipsInput,
  TenantMembership,
  TenantMembershipInput,
} from "./contract.ts"
import { CurrentAction } from "./current-action.ts"
import {
  AuthorizationDenied,
  CapabilityAlreadyGranted,
  TenantMembershipAlreadyExists,
  TenantMembershipNotActive,
  TenantMembershipNotFound,
  TenantMembershipUserAccountNotFound,
} from "./errors.ts"
import { guardDuties } from "./duty-conflicts.ts"
import { effectiveGrants, teamMembershipInForce } from "./effective-grants.ts"
import { requireSoleAdministrator } from "./self-grant.ts"
import { toTenantMembership } from "./store.ts"

const memberColumns = {
  userAccountId: tenantMemberships.userAccountId,
  tenantId: tenantMemberships.tenantId,
  status: tenantMemberships.status,
}

const escapeLikePattern = (value: string): string => value.replace(/[\\%_]/g, "\\$&")

/** The active members who hold a capability now, in the whole tenant or in the entity named. */
const readHolders = (
  database: DatabaseService,
  { tenantId, capability, legalEntityId }: Schema.Schema.Type<typeof CapabilityHoldersInput>,
) =>
  database
    .query((db) => {
      const { held, active, covers } = effectiveGrants(db)

      return db
        .selectDistinct({ userAccountId: held.userAccountId })
        .from(held)
        .innerJoin(tenantMemberships, active)
        .where(
          and(
            eq(held.tenantId, tenantId),
            eq(held.capability, capability),
            covers(omitUndefined({ legalEntityId: legalEntityId ?? undefined })),
          ),
        )
        .orderBy(asc(held.userAccountId))
    }, "authorization.holders.list")
    .pipe(Effect.map((rows) => rows.map((row) => row.userAccountId)))

type HeldPlace = {
  readonly legalEntityId: string | null
  readonly warehouseId: string | null
  readonly emergency: boolean
  readonly roleGrantId: string | null
}

/** Where a set of grants of one capability reaches, with the single warehouses it names. */
const placesOf = (grants: ReadonlyArray<HeldPlace>): WarehouseReach => {
  if (grants.some(({ legalEntityId }) => legalEntityId === null)) return "tenant"

  const limited = grants.flatMap(({ legalEntityId, warehouseId }) =>
    legalEntityId === null ? [] : [{ legalEntityId, warehouseId }],
  )

  const legalEntityIds = new Set(
    limited.flatMap(({ legalEntityId, warehouseId }) =>
      warehouseId === null ? [legalEntityId] : [],
    ),
  )

  // A warehouse of a legal entity that is reached whole adds nothing.
  const warehouses = new Map(
    limited.flatMap(({ legalEntityId, warehouseId }) =>
      warehouseId === null || legalEntityIds.has(legalEntityId)
        ? []
        : [[warehouseId, { warehouseId, legalEntityId }] as const],
    ),
  )

  return { legalEntityIds: [...legalEntityIds], warehouses: [...warehouses.values()] }
}

const sizeOf = (reach: WarehouseReach) =>
  reach === "tenant"
    ? Number.POSITIVE_INFINITY
    : reach.legalEntityIds.length + reach.warehouses.length

/**
 * Keeps that a capability was used that only emergency access gave, and in which request, for its
 * review (ADR-0199, ADR-0245).
 */
const recordEmergencyUse = (
  database: DatabaseService,
  { tenantId, capability }: { readonly tenantId: string; readonly capability: string },
  grantIds: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const uses = grantIds.map((grantId) => ({ tenantId, grantId, capability }))
    const action = yield* CurrentAction

    yield* database.query(
      (db) =>
        db
          .insert(emergencyUses)
          .values(uses)
          .onConflictDoUpdate({
            target: [emergencyUses.tenantId, emergencyUses.grantId, emergencyUses.capability],
            set: { lastUsedAt: sql`now()` },
          }),
      "authorization.emergency_access.use",
    )

    if (action === null) return

    yield* database.query(
      (db) =>
        db
          .insert(emergencyActions)
          .values(uses.map((use) => ({ ...use, ...action })))
          .onConflictDoNothing(),
      "authorization.emergency_access.action",
    )
  })

/**
 * Whether a person may act in this place, by their own grants or those of their roles and teams. Emergency
 * access is for that person alone, never for an application that acts for them (ADR-0316).
 */
const authorizePerson = Effect.fnUntraced(function* (
  database: DatabaseService,
  decoded: Schema.Schema.Type<typeof AuthorizationInput>,
) {
  const rows = yield* database.query((db) => {
    const { held, active, covers } = effectiveGrants(db)

    return (
      db
        .select({
          source: held.source,
          teamId: held.teamId,
          roleGrantId: held.roleGrantId,
          emergency: held.emergency,
          legalEntityId: held.legalEntityId,
          warehouseId: held.warehouseId,
          used: usedToday(decoded),
        })
        .from(held)
        .innerJoin(tenantMemberships, active)
        .where(
          and(
            eq(held.userAccountId, decoded.principal.userAccountId),
            eq(held.tenantId, decoded.tenantId),
            eq(held.capability, decoded.capability),
            covers(decoded),
            decoded.principal.applicationId === undefined ? undefined : eq(held.emergency, false),
          ),
        )
        // The widest grant names the reach of the decision, and an emergency one only when no
        // other grant would do.
        .orderBy(
          asc(held.emergency),
          sql`${held.legalEntityId} nulls first`,
          sql`${held.warehouseId} nulls first`,
          asc(held.source),
        )
        .limit(1)
    )
  }, "authorization.check")

  const [found] = rows

  if (found === undefined) {
    return yield* Effect.fail(
      new AuthorizationDenied({ tenantId: decoded.tenantId, capability: decoded.capability }),
    )
  }

  const emergencyGrantId = found.emergency ? (found.roleGrantId ?? undefined) : undefined

  if (emergencyGrantId !== undefined) {
    yield* recordEmergencyUse(database, decoded, [emergencyGrantId])
  } else if (!found.used) {
    yield* recordUse(database, decoded)
  }

  return {
    allowed: true as const,
    tenantId: decoded.tenantId,
    capability: decoded.capability,
    grant: found.source,
    ...omitUndefined({
      emergencyGrantId,
      teamId: found.teamId ?? undefined,
      legalEntityId: found.legalEntityId ?? undefined,
      warehouseId: found.warehouseId ?? undefined,
    }),
  } satisfies Schema.Schema.Type<typeof AuthorizationDecision>
})

/** Whether an application may act in this place, and the person it acts for too; no warehouse limits one. */
const authorizeApplication = Effect.fnUntraced(function* (
  database: DatabaseService,
  question: Schema.Schema.Type<typeof AuthorizationInput>,
  applicationId: string,
) {
  const { principal, tenantId, capability, legalEntityId } = question
  const places = yield* readApplicationPlaces(database, question, applicationId)
  const everywhere = places.includes(null)

  if (!everywhere && (legalEntityId === undefined || !places.includes(legalEntityId))) {
    return yield* Effect.fail(new AuthorizationDenied({ tenantId, capability }))
  }

  const decision =
    principal.applicationId === undefined
      ? { allowed: true as const, tenantId, capability, grant: "application" as const }
      : yield* authorizePerson(database, question)

  yield* countApplicationChange(database, question, applicationId)

  return everywhere ? decision : { ...decision, ...omitUndefined({ legalEntityId }) }
})

/** The part of a reach that lies in these legal entities; null among them is the whole tenant. */
const reachWithin = (
  reach: WarehouseReach,
  places: ReadonlyArray<string | null>,
): WarehouseReach => {
  if (places.includes(null)) return reach

  const legalEntityIds = places.flatMap((place) => place ?? [])

  return reach === "tenant"
    ? { legalEntityIds, warehouses: [] }
    : {
        legalEntityIds: reach.legalEntityIds.filter((id) => legalEntityIds.includes(id)),
        warehouses: reach.warehouses.filter(({ legalEntityId }) =>
          legalEntityIds.includes(legalEntityId),
        ),
      }
}

/** Where a person holds a capability through the grants that count; nowhere is a refusal. */
const readPersonReach = Effect.fnUntraced(function* (
  database: DatabaseService,
  decoded: Schema.Schema.Type<typeof LegalEntityReachInput>,
  counts: (grant: HeldPlace) => boolean,
) {
  const { principal, tenantId, capability } = decoded

  const grants = (yield* database.query((db) => {
    const { held, active } = effectiveGrants(db)

    return db
      .selectDistinct({
        legalEntityId: held.legalEntityId,
        warehouseId: held.warehouseId,
        emergency: held.emergency,
        roleGrantId: held.roleGrantId,
        used: usedToday(decoded),
      })
      .from(held)
      .innerJoin(tenantMemberships, active)
      .where(
        and(
          eq(held.userAccountId, principal.userAccountId),
          eq(held.tenantId, tenantId),
          eq(held.capability, capability),
        ),
      )
  }, "authorization.reach")).filter(counts)

  if (grants.length === 0) {
    return yield* Effect.fail(new AuthorizationDenied({ tenantId, capability }))
  }

  if (grants.some(({ emergency, used }) => !emergency && !used)) yield* recordUse(database, decoded)

  const reach = placesOf(grants)

  // Emergency access counts as used when it is what lets the person see more.
  if (sizeOf(reach) > sizeOf(placesOf(grants.filter(({ emergency }) => !emergency)))) {
    yield* recordEmergencyUse(
      database,
      decoded,
      grants.flatMap(({ emergency, roleGrantId }) =>
        emergency && roleGrantId !== null ? [roleGrantId] : [],
      ),
    )
  }

  return reach
})

/** The same for an application, and for one that acts for a person only where both may. */
const readReach = Effect.fnUntraced(function* (
  database: DatabaseService,
  input: Schema.Codec.Encoded<typeof LegalEntityReachInput>,
  counts: (grant: HeldPlace) => boolean,
) {
  const decoded = yield* Schema.decodeUnknownEffect(LegalEntityReachInput)(input)
  const { principal, tenantId, capability } = decoded
  const applicationId = applicationOf(principal)

  if (applicationId === undefined) return yield* readPersonReach(database, decoded, counts)

  const places = yield* readApplicationPlaces(database, decoded, applicationId)

  const person: WarehouseReach =
    principal.applicationId === undefined
      ? "tenant"
      : yield* readPersonReach(database, decoded, (grant) => !grant.emergency && counts(grant))

  const reach = reachWithin(person, places)

  if (sizeOf(reach) === 0) {
    return yield* Effect.fail(new AuthorizationDenied({ tenantId, capability }))
  }

  yield* countApplicationChange(database, decoded, applicationId)

  return reach
})

const readMember = (
  database: DatabaseService,
  input: Schema.Codec.Encoded<typeof TenantMembershipInput>,
) =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(TenantMembershipInput)(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select(memberColumns)
          .from(tenantMemberships)
          .where(
            and(
              eq(tenantMemberships.userAccountId, decoded.userAccountId),
              eq(tenantMemberships.tenantId, decoded.tenantId),
            ),
          ),
      "authorization.member.get",
    )

    const member = rows[0]

    if (member === undefined) return yield* Effect.fail(new TenantMembershipNotFound(decoded))

    return toTenantMembership(member)
  })

export const makePostgresAuthorizationService = (
  database: DatabaseService,
): AuthorizationService => ({
  authorize: Effect.fn("AuthorizationService.authorize")(
    (input: Schema.Codec.Encoded<typeof AuthorizationInput>) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(AuthorizationInput)(input)

        const applicationId = applicationOf(decoded.principal)

        return yield* applicationId === undefined
          ? authorizePerson(database, decoded)
          : authorizeApplication(database, decoded, applicationId)
      }),
  ),
  legalEntityReach: Effect.fn("AuthorizationService.legalEntityReach")(
    (input: Schema.Codec.Encoded<typeof LegalEntityReachInput>) =>
      // A grant for one warehouse says nothing about the legal entity around it.
      readReach(database, input, ({ warehouseId }) => warehouseId === null).pipe(
        Effect.map((reach): LegalEntityReach =>
          reach === "tenant" ? reach : reach.legalEntityIds,
        ),
      ),
  ),
  warehouseReach: Effect.fn("AuthorizationService.warehouseReach")(
    (input: Schema.Codec.Encoded<typeof LegalEntityReachInput>) =>
      readReach(database, input, () => true),
  ),
  addMember: Effect.fn("AuthorizationService.addMember")(
    (input: Schema.Codec.Encoded<typeof AddTenantMembershipInput>) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(AddTenantMembershipInput)(input)

        const rows = yield* database
          .query(
            (db) => db.insert(tenantMemberships).values(decoded).returning(memberColumns),
            "authorization.member.add",
          )
          .pipe(
            Effect.mapError((error) => {
              if (isDatabaseConstraint(error, "tenant_memberships_user_account_id_fkey", "23503")) {
                return new TenantMembershipUserAccountNotFound({
                  userAccountId: decoded.userAccountId,
                })
              }

              if (isDatabaseConstraint(error, "tenant_memberships_pkey")) {
                return new TenantMembershipAlreadyExists(decoded)
              }

              return error
            }),
          )

        return toTenantMembership(rows[0]!)
      }),
  ),
  getMember: Effect.fn("AuthorizationService.getMember")(
    (input: Schema.Codec.Encoded<typeof TenantMembershipInput>) => readMember(database, input),
  ),
  listMembers: Effect.fn("AuthorizationService.listMembers")(
    (input: Schema.Codec.Encoded<typeof ListTenantMembershipsInput>) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(ListTenantMembershipsInput)(input)

        const rows = yield* database.query(
          (db) =>
            db
              .select(memberColumns)
              .from(tenantMemberships)
              .where(
                and(
                  eq(tenantMemberships.tenantId, decoded.tenantId),
                  decoded.search === undefined
                    ? undefined
                    : ilike(
                        sql`${tenantMemberships.userAccountId}::text`,
                        `%${escapeLikePattern(decoded.search)}%`,
                      ),
                  decoded.status === undefined
                    ? undefined
                    : eq(tenantMemberships.status, decoded.status),
                  decoded.userAccountIds === undefined
                    ? undefined
                    : // As text, so an id that is no UUID matches nobody instead of failing the read.
                      inArray(sql`${tenantMemberships.userAccountId}::text`, [
                        ...decoded.userAccountIds,
                      ]),
                ),
              )
              .orderBy(asc(tenantMemberships.userAccountId))
              .limit(decoded.limit ?? 200),
          "authorization.member.list",
        )

        return rows.map(toTenantMembership)
      }),
  ),
  listAccessibleTenants: Effect.fn("AuthorizationService.listAccessibleTenants")(
    (input: Schema.Codec.Encoded<typeof ListAccessibleTenantsInput>) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(ListAccessibleTenantsInput)(input)

        const rows = yield* database.query(
          (db) =>
            db
              .select(memberColumns)
              .from(tenantMemberships)
              .where(
                and(
                  eq(tenantMemberships.userAccountId, decoded.userAccountId),
                  eq(tenantMemberships.status, "active"),
                ),
              )
              .orderBy(asc(tenantMemberships.tenantId)),
          "authorization.member.listAccessibleTenants",
        )

        return rows.map(toTenantMembership)
      }),
  ),
  listActiveMemberIds: Effect.fn("AuthorizationService.listActiveMemberIds")((tenantId: string) =>
    database
      .query(
        (db) =>
          db
            .select({ userAccountId: tenantMemberships.userAccountId })
            .from(tenantMemberships)
            .where(
              and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.status, "active")),
            )
            .orderBy(asc(tenantMemberships.userAccountId)),
        "authorization.member.active_ids",
      )
      .pipe(Effect.map((rows) => rows.map((row) => row.userAccountId))),
  ),
  listTeamMemberIds: Effect.fn("AuthorizationService.listTeamMemberIds")(function* ({
    tenantId,
    teamId,
  }: {
    readonly tenantId: string
    readonly teamId: string
  }) {
    const rows = yield* database.query(
      (db) =>
        db
          .select({ userAccountId: tenantMemberships.userAccountId })
          .from(teams)
          .leftJoin(
            teamMemberships,
            and(
              eq(teamMemberships.tenantId, teams.tenantId),
              eq(teamMemberships.teamId, teams.id),
              teamMembershipInForce,
            ),
          )
          .leftJoin(
            tenantMemberships,
            and(
              eq(tenantMemberships.tenantId, teams.tenantId),
              eq(tenantMemberships.userAccountId, teamMemberships.userAccountId),
              eq(tenantMemberships.status, "active"),
            ),
          )
          .where(and(eq(teams.tenantId, tenantId), eq(teams.id, teamId), isNull(teams.removedAt)))
          .orderBy(asc(tenantMemberships.userAccountId)),
      "authorization.team.member_ids",
    )

    return rows.length === 0
      ? null
      : rows.flatMap(({ userAccountId }) => (userAccountId === null ? [] : [userAccountId]))
  }),
  listCapabilityHolders: Effect.fn("AuthorizationService.listCapabilityHolders")(
    (input: Schema.Codec.Encoded<typeof CapabilityHoldersInput>) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(CapabilityHoldersInput)(input)

        return yield* readHolders(database, decoded)
      }),
  ),
  listEffectiveCapabilities: Effect.fn("AuthorizationService.listEffectiveCapabilities")(
    (input: Schema.Codec.Encoded<typeof TenantMembershipInput>) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(TenantMembershipInput)(input)

        const rows = yield* database.query((db) => {
          const { held, active } = effectiveGrants(db)

          return db
            .selectDistinct({
              capability: held.capability,
              legalEntityId: held.legalEntityId,
              warehouseId: held.warehouseId,
            })
            .from(held)
            .innerJoin(tenantMemberships, active)
            .where(
              and(
                eq(held.userAccountId, decoded.userAccountId),
                eq(held.tenantId, decoded.tenantId),
              ),
            )
            .orderBy(asc(held.capability))
        }, "authorization.effective.list")

        const known = (found: typeof rows) =>
          found.flatMap(({ capability }) => (isKnownCapability(capability) ? [capability] : []))

        const byPlace = Map.groupBy(rows, (row) => row.warehouseId ?? row.legalEntityId)
        const places = [...byPlace.values()].map((found) => ({ ...found[0]!, held: known(found) }))

        return {
          tenant: known(byPlace.get(null) ?? []),
          legalEntities: places.flatMap(({ legalEntityId, warehouseId, held }) =>
            legalEntityId === null || warehouseId !== null
              ? []
              : [{ legalEntityId, capabilities: held }],
          ),
          warehouses: places.flatMap(({ legalEntityId, warehouseId, held }) =>
            legalEntityId === null || warehouseId === null
              ? []
              : [{ warehouseId, legalEntityId, capabilities: held }],
          ),
        }
      }),
  ),
  listDirectGrants: Effect.fn("AuthorizationService.listDirectGrants")(
    (input: Schema.Codec.Encoded<typeof TenantMembershipInput>) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(TenantMembershipInput)(input)
        yield* readMember(database, decoded)

        const rows = yield* database.query(
          (db) =>
            db
              .select({ capability: memberships.capability, grantedBy: memberships.grantedBy })
              .from(memberships)
              .where(
                and(
                  eq(memberships.userAccountId, decoded.userAccountId),
                  eq(memberships.tenantId, decoded.tenantId),
                ),
              )
              .orderBy(asc(memberships.capability)),
          "authorization.grant.list",
        )

        return rows.map(({ capability, grantedBy }): DirectCapabilityGrant => ({
          ...decoded,
          // SAFETY: grants are written only from a decoded DirectCapabilityGrant capability.
          capability: capability as DirectCapabilityGrant["capability"],
          scope: "tenant",
          ...omitUndefined({ grantedBy: grantedBy ?? undefined }),
        }))
      }),
  ),
  suspendMember: Effect.fn("AuthorizationService.suspendMember")(
    (input: Schema.Codec.Encoded<typeof TenantMembershipInput>) =>
      updateStatus(database, input, "suspended", "authorization.member.suspend"),
  ),
  activateMember: Effect.fn("AuthorizationService.activateMember")(
    (input: Schema.Codec.Encoded<typeof TenantMembershipInput>) =>
      updateStatus(database, input, "active", "authorization.member.activate"),
  ),
  removeMember: Effect.fn("AuthorizationService.removeMember")(
    (input: Schema.Codec.Encoded<typeof TenantMembershipInput>) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(TenantMembershipInput)(input)

        const rows = yield* database.query(
          (db) =>
            db
              .delete(tenantMemberships)
              .where(
                and(
                  eq(tenantMemberships.userAccountId, decoded.userAccountId),
                  eq(tenantMemberships.tenantId, decoded.tenantId),
                ),
              )
              .returning({ userAccountId: tenantMemberships.userAccountId }),
          "authorization.member.remove",
        )

        if (rows[0] === undefined) return yield* Effect.fail(new TenantMembershipNotFound(decoded))
      }),
  ),
  grant: Effect.fn("AuthorizationService.grant")(
    (input: Schema.Codec.Encoded<typeof GrantCapabilityInput>) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(GrantCapabilityInput)(input)
        const member = yield* readMember(database, decoded)

        if (member.status !== "active") {
          return yield* Effect.fail(
            new TenantMembershipNotActive({
              userAccountId: decoded.userAccountId,
              tenantId: decoded.tenantId,
            }),
          )
        }

        if (decoded.grantedBy === decoded.userAccountId) {
          yield* requireSoleAdministrator(
            decoded,
            yield* readHolders(database, {
              tenantId: decoded.tenantId,
              capability: AuthorizationCapabilities.capabilityGrant,
            }),
          )
        }

        const insert = database
          .query((db) => db.insert(memberships).values(decoded), "authorization.grant")
          .pipe(
            Effect.mapError((error) =>
              isDatabaseConstraint(error, "memberships_pkey")
                ? new CapabilityAlreadyGranted(decoded)
                : isDatabaseConstraint(error, "memberships_tenant_membership_fkey", "23503")
                  ? new TenantMembershipNotFound({
                      userAccountId: decoded.userAccountId,
                      tenantId: decoded.tenantId,
                    })
                  : error,
            ),
          )

        yield* database.withTransaction(
          guardDuties(database, decoded.tenantId, insert),
          "authorization.grant.atomic",
        )
      }),
  ),
})

const updateStatus = (
  database: DatabaseService,
  input: Schema.Codec.Encoded<typeof TenantMembershipInput>,
  status: "active" | "suspended",
  operation: string,
) =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(TenantMembershipInput)(input)

    const rows = yield* database.query(
      (db) =>
        db
          .update(tenantMemberships)
          .set({ status })
          .where(
            and(
              eq(tenantMemberships.userAccountId, decoded.userAccountId),
              eq(tenantMemberships.tenantId, decoded.tenantId),
            ),
          )
          .returning(memberColumns),
      operation,
    )

    const member = rows[0]

    if (member === undefined) return yield* Effect.fail(new TenantMembershipNotFound(decoded))

    return toTenantMembership(member)
  })

export type PostgresAuthorizationService = ReturnType<typeof makePostgresAuthorizationService>

export type PostgresAuthorizationFailure =
  | AuthorizationDenied
  | CapabilityAlreadyGranted
  | TenantMembershipAlreadyExists
  | TenantMembershipNotActive
  | TenantMembershipNotFound
  | TenantMembershipUserAccountNotFound
  | DatabaseFailure
  | Schema.SchemaError

export type { TenantMembership }
