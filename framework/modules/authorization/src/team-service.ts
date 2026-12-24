import { and, asc, eq, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Schema from "effect/Schema"

import {
  roleGrants,
  teamMemberships,
  teams,
  tenantMemberships,
} from "../../../../db/schema/authorization.ts"
import { Database, type DatabaseFailure, isDatabaseConstraint } from "../../../foundation/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { guardDuties } from "./duty-conflicts.ts"
import { roleGrantInForce, teamMembershipInForce } from "./effective-grants.ts"
import {
  SelfTeamMembershipForbidden,
  TeamInUse,
  TeamMemberAlreadyAdded,
  TeamMemberNotFound,
  TeamNameTaken,
} from "./errors.ts"
import {
  isInTeam,
  lockTeam,
  requireActiveMember,
  requireNotPast,
  type TeamKey,
  thisTeam,
} from "./recipients.ts"
import { scopedCommand } from "./scoped-command.ts"
import {
  AddTeamMemberInput,
  CreateTeamInput,
  ListTeamsInput,
  RemoveTeamMemberInput,
  type Team,
  TeamInput,
  type TeamMember,
  TeamService,
  UpdateTeamInput,
} from "./team-contract.ts"

const nameTaken = (tenantId: string, name: string) =>
  Effect.mapError((error: DatabaseFailure) =>
    isDatabaseConstraint(error, "teams_name_key") ? new TeamNameTaken({ tenantId, name }) : error,
  )

const toMember = (row: typeof teamMemberships.$inferSelect): TeamMember => ({
  userAccountId: row.userAccountId,
  validTo: row.validTo,
  addedBy: row.addedBy,
  addedAt: row.createdAt.toISOString(),
})

const ofTeam = ({ tenantId, teamId }: TeamKey) =>
  and(eq(teamMemberships.tenantId, tenantId), eq(teamMemberships.teamId, teamId))

export const makeTeamService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)

  const readTeams = (tenantId: string, teamId?: string) =>
    database
      .query(
        (db) =>
          db
            .select({
              id: teams.id,
              name: teams.name,
              owner: teams.owner,
              members: sql<number>`count(distinct ${tenantMemberships.userAccountId})::int`,
            })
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
                eq(tenantMemberships.tenantId, teamMemberships.tenantId),
                eq(tenantMemberships.userAccountId, teamMemberships.userAccountId),
                eq(tenantMemberships.status, "active"),
              ),
            )
            .where(
              and(
                eq(teams.tenantId, tenantId),
                isNull(teams.removedAt),
                teamId === undefined ? undefined : eq(teams.id, teamId),
              ),
            )
            .groupBy(teams.id)
            .orderBy(asc(sql`lower(${teams.name})`)),
        "authorization.team.list",
      )
      .pipe(Effect.map((rows) => rows.map((row): Team => ({ ...row, tenantId }))))

  const list = Effect.fn("TeamService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListTeamsInput>,
  ) {
    const decoded = yield* authorized(ListTeamsInput, AuthorizationCapabilities.teamRead)(input)

    return yield* readTeams(decoded.tenantId)
  })

  const create = Effect.fn("TeamService.create")(function* (
    input: Schema.Codec.Encoded<typeof CreateTeamInput>,
  ) {
    const decoded = yield* authorized(CreateTeamInput, AuthorizationCapabilities.teamCreate)(input)
    const { principal, tenantId, name, owner } = decoded
    yield* requireActiveMember(authorization, tenantId, owner)

    const [team] = yield* database
      .query(
        (db) =>
          db
            .insert(teams)
            .values({ tenantId, name, owner, createdBy: principal.userAccountId })
            .returning({ id: teams.id }),
        "authorization.team.create",
      )
      .pipe(nameTaken(tenantId, name))

    return { id: team!.id, tenantId, name, owner, members: 0 } satisfies Team
  })

  const update = Effect.fn("TeamService.update")(function* (
    input: Schema.Codec.Encoded<typeof UpdateTeamInput>,
  ) {
    const decoded = yield* authorized(UpdateTeamInput, AuthorizationCapabilities.teamUpdate)(input)
    const { tenantId, teamId } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const team = yield* lockTeam(database, decoded)
        const { name = team.name, owner = team.owner } = decoded

        if (owner !== team.owner) yield* requireActiveMember(authorization, tenantId, owner)

        yield* database
          .query(
            (db) =>
              db
                .update(teams)
                .set({ name, owner, updatedAt: sql`now()` })
                .where(thisTeam(decoded)),
            "authorization.team.update",
          )
          .pipe(nameTaken(tenantId, name))

        return (yield* readTeams(tenantId, teamId))[0]!
      }),
      "authorization.team.update.atomic",
    )
  })

  const remove = Effect.fn("TeamService.remove")(function* (
    input: Schema.Codec.Encoded<typeof TeamInput>,
  ) {
    const decoded = yield* authorized(TeamInput, AuthorizationCapabilities.teamUpdate)(input)
    const { principal, tenantId, teamId } = decoded

    yield* database.withTransaction(
      Effect.gen(function* () {
        yield* lockTeam(database, decoded)

        const grants = yield* database.query(
          (db) =>
            db
              .select({ id: roleGrants.id })
              .from(roleGrants)
              .where(
                and(
                  eq(roleGrants.tenantId, tenantId),
                  eq(roleGrants.teamId, teamId),
                  roleGrantInForce,
                ),
              )
              .limit(1),
          "authorization.team.grants",
        )

        if (grants.length > 0) return yield* Effect.fail(new TeamInUse({ tenantId, teamId }))

        yield* database.query(
          (db) =>
            db
              .update(teams)
              .set({ removedAt: sql`now()`, removedBy: principal.userAccountId })
              .where(thisTeam(decoded)),
          "authorization.team.remove",
        )
      }),
      "authorization.team.remove.atomic",
    )
  })

  const listMembers = Effect.fn("TeamService.listMembers")(function* (
    input: Schema.Codec.Encoded<typeof TeamInput>,
  ) {
    const decoded = yield* authorized(TeamInput, AuthorizationCapabilities.teamRead)(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        yield* lockTeam(database, decoded)

        const rows = yield* database.query(
          (db) =>
            db
              .select()
              .from(teamMemberships)
              .where(and(ofTeam(decoded), teamMembershipInForce))
              .orderBy(asc(teamMemberships.id)),
          "authorization.team_membership.list",
        )

        return rows.map(toMember)
      }),
      "authorization.team_membership.list.atomic",
    )
  })

  const addMember = Effect.fn("TeamService.addMember")(function* (
    input: Schema.Codec.Encoded<typeof AddTeamMemberInput>,
  ) {
    const decoded = yield* authorized(
      AddTeamMemberInput,
      AuthorizationCapabilities.teamMembershipAdd,
    )(input)

    const { principal, tenantId, teamId, userAccountId, validTo } = decoded

    if (userAccountId === principal.userAccountId) {
      return yield* Effect.fail(new SelfTeamMembershipForbidden({ tenantId, teamId }))
    }

    yield* requireNotPast(database, tenantId, validTo)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        yield* lockTeam(database, decoded)
        yield* requireActiveMember(authorization, tenantId, userAccountId)

        if (yield* isInTeam(database, decoded, userAccountId)) {
          return yield* Effect.fail(new TeamMemberAlreadyAdded({ tenantId, teamId, userAccountId }))
        }

        const [added] = yield* database.query(
          (db) =>
            db
              .insert(teamMemberships)
              .values({
                tenantId,
                teamId,
                userAccountId,
                validTo: validTo ?? null,
                addedBy: principal.userAccountId,
              })
              .returning(),
          "authorization.team_membership.add",
        )

        return toMember(added!)
      }).pipe((change) => guardDuties(database, tenantId, change)),
      "authorization.team_membership.add.atomic",
    )
  })

  const removeMember = Effect.fn("TeamService.removeMember")(function* (
    input: Schema.Codec.Encoded<typeof RemoveTeamMemberInput>,
  ) {
    const decoded = yield* authorized(
      RemoveTeamMemberInput,
      AuthorizationCapabilities.teamMembershipRemove,
    )(input)

    const { principal, tenantId, teamId, userAccountId } = decoded

    yield* database.withTransaction(
      Effect.gen(function* () {
        yield* lockTeam(database, decoded)

        const removed = yield* database.query(
          (db) =>
            db
              .update(teamMemberships)
              .set({ removedAt: sql`now()`, removedBy: principal.userAccountId })
              .where(
                and(
                  ofTeam(decoded),
                  eq(teamMemberships.userAccountId, userAccountId),
                  teamMembershipInForce,
                ),
              )
              .returning({ id: teamMemberships.id }),
          "authorization.team_membership.remove",
        )

        if (removed.length === 0) {
          return yield* Effect.fail(new TeamMemberNotFound({ tenantId, teamId, userAccountId }))
        }
      }),
      "authorization.team_membership.remove.atomic",
    )
  })

  return {
    list,
    create,
    update,
    remove,
    listMembers,
    addMember,
    removeMember,
  } satisfies TeamService
})

export const TeamsLive = Layer.effect(TeamService, makeTeamService)
