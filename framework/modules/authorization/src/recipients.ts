import { and, eq, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { roles, teamMemberships, teams } from "../../../../db/schema/authorization.ts"
import type { DatabaseService } from "../../../foundation/mod.ts"
import type { AuthorizationService } from "./contract.ts"
import { currentDay, roleHolders, teamMembershipInForce } from "./effective-grants.ts"
import { GrantEndsInPast, RoleNotFound, TeamNotFound, TenantMembershipNotActive } from "./errors.ts"

export type TeamKey = { readonly tenantId: string; readonly teamId: string }

export const thisTeam = ({ tenantId, teamId }: TeamKey) =>
  and(eq(teams.tenantId, tenantId), eq(teams.id, teamId), isNull(teams.removedAt))

/** Locks the team, so that its grants and its members change one after the other. */
export const lockTeam = Effect.fnUntraced(function* (database: DatabaseService, key: TeamKey) {
  const [team] = yield* database.query(
    (db) => db.select().from(teams).where(thisTeam(key)).for("update"),
    "authorization.team.lock",
  )

  return (
    team ?? (yield* Effect.fail(new TeamNotFound({ tenantId: key.tenantId, teamId: key.teamId })))
  )
})

/** The teams a person is in now. */
export const teamsOf = (database: DatabaseService, tenantId: string, userAccountId: string) =>
  database
    .query(
      (db) =>
        db
          .select({ teamId: teamMemberships.teamId })
          .from(teamMemberships)
          .where(
            and(
              eq(teamMemberships.tenantId, tenantId),
              eq(teamMemberships.userAccountId, userAccountId),
              teamMembershipInForce,
            ),
          ),
      "authorization.team.of_member",
    )
    .pipe(Effect.map((rows) => rows.map((row) => row.teamId)))

export const isInTeam = (database: DatabaseService, key: TeamKey, userAccountId: string) =>
  teamsOf(database, key.tenantId, userAccountId).pipe(Effect.map((ids) => ids.includes(key.teamId)))

/** The roles a person holds now, themselves or through a team, in the whole tenant or a part of it. */
export const rolesOf = (database: DatabaseService, tenantId: string, userAccountId: string) =>
  database
    .query((db) => {
      const holders = roleHolders(db)

      return db
        .selectDistinct({ roleId: holders.roleId })
        .from(holders)
        .where(
          and(
            eq(holders.tenantId, tenantId),
            eq(sql`${holders.userAccountId}::text`, userAccountId),
          ),
        )
    }, "authorization.role.of_member")
    .pipe(Effect.map((rows) => rows.map((row) => row.roleId)))

export const requireRole = Effect.fnUntraced(function* (
  database: DatabaseService,
  tenantId: string,
  roleId: string,
) {
  const [role] = yield* database.query(
    (db) =>
      db
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.tenantId, tenantId), eq(roles.id, roleId), isNull(roles.removedAt))),
    "authorization.role.exists",
  )

  if (role === undefined) return yield* Effect.fail(new RoleNotFound({ tenantId, roleId }))
})

export const requireActiveMember = Effect.fnUntraced(function* (
  authorization: AuthorizationService,
  tenantId: string,
  userAccountId: string,
) {
  const member = yield* authorization.getMember({ tenantId, userAccountId })

  if (member.status !== "active") {
    return yield* Effect.fail(new TenantMembershipNotActive({ tenantId, userAccountId }))
  }
})

/** Refuses a last day that is already past in UTC; a grant without one holds until it is ended. */
export const requireNotPast = Effect.fnUntraced(function* (
  database: DatabaseService,
  tenantId: string,
  validTo: string | undefined,
) {
  if (validTo === undefined) return

  const [day] = yield* database.query(
    (db) =>
      db
        .select({ past: sql<boolean>`${validTo}::date < ${currentDay}` })
        .from(sql`(select 1) as one`),
    "authorization.grant.last_day",
  )

  if (day?.past === true) return yield* Effect.fail(new GrantEndsInPast({ tenantId, validTo }))
})
