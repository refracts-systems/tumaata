import { and, asc, eq, inArray, isNull, not, or, type SQL, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import {
  accessReviewAnswers,
  accessReviewItems,
  accessReviews,
  dutyRules,
  memberships,
  roleCapabilities,
  roleGrants,
  roles,
  teamMemberships,
  teams,
  tenantMemberships,
} from "../../../../db/schema/authorization.ts"
import type { DatabaseService } from "../../../foundation/mod.ts"
import { readUses } from "./capability-use.ts"
import { readHeldPairs } from "./duty-conflicts.ts"
import {
  currentDay,
  effectiveGrants,
  roleGrantInForce,
  teamMembershipInForce,
} from "./effective-grants.ts"
import type { AccessReviewItem } from "./review-contract.ts"

/** Whether a review still waits for its managers. */
const stillDue = sql<boolean>`${accessReviews.dueOn} >= ${currentDay}`

const capabilityList = sql<
  ReadonlyArray<string>
>`array_agg(distinct ${roleCapabilities.capability} order by ${roleCapabilities.capability})`

/** Every way an active member has access now, with what it gives; emergency access has its own review. */
export const readAccessNow = Effect.fnUntraced(function* (
  database: DatabaseService,
  tenantId: string,
) {
  const activeMember = (
    member: typeof roleGrants.userAccountId | typeof teamMemberships.userAccountId,
  ) =>
    and(
      eq(tenantMemberships.tenantId, tenantId),
      eq(tenantMemberships.userAccountId, member),
      eq(tenantMemberships.status, "active"),
    )

  const ofRole = and(
    eq(roleCapabilities.tenantId, roleGrants.tenantId),
    eq(roleCapabilities.roleId, roleGrants.roleId),
    isNull(roleCapabilities.removedAt),
  )

  const byRole = yield* database.query(
    (db) =>
      db
        .select({
          userAccountId: tenantMemberships.userAccountId,
          roleGrantId: roleGrants.id,
          capabilities: capabilityList,
        })
        .from(roleGrants)
        .innerJoin(tenantMemberships, activeMember(roleGrants.userAccountId))
        .innerJoin(roleCapabilities, ofRole)
        .where(and(eq(roleGrants.tenantId, tenantId), roleGrantInForce, not(roleGrants.emergency)))
        .groupBy(roleGrants.id, tenantMemberships.userAccountId),
    "authorization.access_review.role_grants",
  )

  const byTeam = yield* database.query(
    (db) =>
      db
        .select({
          userAccountId: teamMemberships.userAccountId,
          teamMembershipId: teamMemberships.id,
          capabilities: capabilityList,
        })
        .from(teamMemberships)
        .innerJoin(tenantMemberships, activeMember(teamMemberships.userAccountId))
        .innerJoin(
          roleGrants,
          and(
            eq(roleGrants.tenantId, teamMemberships.tenantId),
            eq(roleGrants.teamId, teamMemberships.teamId),
            roleGrantInForce,
          ),
        )
        .innerJoin(roleCapabilities, ofRole)
        .where(and(eq(teamMemberships.tenantId, tenantId), teamMembershipInForce))
        .groupBy(teamMemberships.id),
    "authorization.access_review.teams",
  )

  const direct = yield* database.query(
    (db) =>
      db
        .select({
          userAccountId: memberships.userAccountId,
          capabilities: sql<
            ReadonlyArray<string>
          >`array_agg(${memberships.capability} order by ${memberships.capability})`,
        })
        .from(memberships)
        .innerJoin(
          tenantMemberships,
          and(
            eq(tenantMemberships.tenantId, memberships.tenantId),
            eq(tenantMemberships.userAccountId, memberships.userAccountId),
            eq(tenantMemberships.status, "active"),
          ),
        )
        .where(eq(memberships.tenantId, tenantId))
        .groupBy(memberships.userAccountId),
    "authorization.access_review.direct",
  )

  return [
    ...byRole.map((row) => ({ ...row, teamMembershipId: null })),
    ...byTeam.map((row) => ({ ...row, roleGrantId: null })),
    ...direct.map((row) => ({ ...row, roleGrantId: null, teamMembershipId: null })),
  ]
})

const finalStates = { keep: "kept", remove: "removed" } as const

/** Where an item stands; a question waits for an administrator only while the review can go on. */
export const reviewItemState = (
  answers: ReadonlyArray<{ readonly answer: "keep" | "remove" | "ask" }>,
  review: { readonly closed: boolean; readonly due: boolean },
): AccessReviewItem["state"] => {
  const last = answers.at(-1)?.answer

  if (last === "keep" || last === "remove") return finalStates[last]

  if (review.closed || !review.due) return "not_reviewed"

  return last === "ask" ? "asked" : "waiting"
}

/** The items of a filter with their answers and the duty conflicts they are part of now. */
export const readReviewItems = Effect.fnUntraced(function* (
  database: DatabaseService,
  tenantId: string,
  filter: SQL | undefined,
) {
  const rows = yield* database.query(
    (db) =>
      db
        .select({
          item: accessReviewItems,
          closed: sql<boolean>`${accessReviews.closedAt} is not null`,
          due: stillDue,
          roleName: roles.name,
          teamName: teams.name,
          legalEntityId: roleGrants.legalEntityId,
          warehouseId: roleGrants.warehouseId,
          grantTo: roleGrants.validTo,
          teamTo: teamMemberships.validTo,
        })
        .from(accessReviewItems)
        .innerJoin(accessReviews, eq(accessReviews.id, accessReviewItems.reviewId))
        .leftJoin(roleGrants, eq(roleGrants.id, accessReviewItems.roleGrantId))
        .leftJoin(roles, eq(roles.id, roleGrants.roleId))
        .leftJoin(teamMemberships, eq(teamMemberships.id, accessReviewItems.teamMembershipId))
        .leftJoin(teams, eq(teams.id, teamMemberships.teamId))
        .where(and(eq(accessReviewItems.tenantId, tenantId), filter))
        .orderBy(asc(accessReviewItems.id)),
    "authorization.access_review.items",
  )

  if (rows.length === 0) return []

  const answers = Map.groupBy(
    yield* database.query(
      (db) =>
        db
          .select()
          .from(accessReviewAnswers)
          .where(
            and(
              eq(accessReviewAnswers.tenantId, tenantId),
              inArray(
                accessReviewAnswers.itemId,
                rows.map(({ item }) => item.id),
              ),
            ),
          )
          .orderBy(asc(accessReviewAnswers.id)),
      "authorization.access_review.answers",
    ),
    ({ itemId }) => itemId,
  )

  const conflicts = yield* readConflicts(database, tenantId)
  const uses = yield* readUses(database, tenantId)

  return rows.map(({ item, closed, due, ...source }): AccessReviewItem => {
    const given = answers.get(item.id) ?? []
    const direct = { source: "direct", sourceName: null } as const
    const role = { source: "role", sourceName: source.roleName } as const
    const team = { source: "team", sourceName: source.teamName } as const
    const lastDay = (capability: string) => uses.lastDay(item.userAccountId, capability)

    return {
      id: item.id,
      reviewId: item.reviewId,
      userAccountId: item.userAccountId,
      ...(item.roleGrantId !== null ? role : item.teamMembershipId !== null ? team : direct),
      legalEntityId: source.legalEntityId,
      warehouseId: source.warehouseId,
      validTo: source.grantTo ?? source.teamTo,
      capabilities: item.capabilities,
      lastUsedOn:
        item.capabilities
          .flatMap((id) => lastDay(id) ?? [])
          .toSorted()
          .at(-1) ?? null,
      unused: item.capabilities.filter((id) => lastDay(id) === null),
      usesKnownSince: uses.knownSince,
      conflicts: conflicts(item),
      reviewerId: item.reviewerId,
      state: reviewItemState(given, { closed, due }),
      answers: given.map(({ answer, note, answeredBy, createdAt }) => ({
        answer,
        note,
        answeredBy,
        answeredAt: createdAt.toISOString(),
      })),
    }
  })
})

/** Finds, for an item, the rules its person breaks now with a capability that the item gives. */
const readConflicts = Effect.fnUntraced(function* (database: DatabaseService, tenantId: string) {
  const pairs = yield* readHeldPairs(database, tenantId)

  const rules = yield* database.query(
    (db) =>
      db
        .select()
        .from(dutyRules)
        .where(and(eq(dutyRules.tenantId, tenantId), isNull(dutyRules.removedAt))),
    "authorization.access_review.rules",
  )

  return (item: { readonly userAccountId: string; readonly capabilities: ReadonlyArray<string> }) =>
    rules.flatMap((rule) => {
      const held = pairs.filter(
        ({ ruleId, userAccountId }) => ruleId === rule.id && userAccountId === item.userAccountId,
      )

      const gives = [rule.firstCapability, rule.secondCapability].some((id) =>
        item.capabilities.includes(id),
      )

      return gives && held.length > 0
        ? [{ ruleId: rule.id, open: held.some(({ excepted }) => !excepted) }]
        : []
    })
})

type EndedAccess = Pick<
  typeof accessReviewItems.$inferSelect,
  "tenantId" | "userAccountId" | "roleGrantId" | "teamMembershipId" | "capabilities"
>

/** Ends the access of an item; access that ended already stays as it is. */
export const endAccess = (database: DatabaseService, item: EndedAccess, by: string) => {
  const { tenantId, userAccountId, roleGrantId, teamMembershipId, capabilities } = item

  return database.query((db) => {
    if (roleGrantId !== null) {
      return db
        .update(roleGrants)
        .set({ revokedAt: sql`now()`, revokedBy: by })
        .where(
          and(
            eq(roleGrants.tenantId, tenantId),
            eq(roleGrants.id, roleGrantId),
            isNull(roleGrants.revokedAt),
          ),
        )
    }

    if (teamMembershipId !== null) {
      return db
        .update(teamMemberships)
        .set({ removedAt: sql`now()`, removedBy: by })
        .where(
          and(
            eq(teamMemberships.tenantId, tenantId),
            eq(teamMemberships.id, teamMembershipId),
            isNull(teamMemberships.removedAt),
          ),
        )
    }

    // Only what the reviewer saw; a capability given since then was not part of the question.
    return db
      .delete(memberships)
      .where(
        and(
          eq(memberships.tenantId, tenantId),
          eq(memberships.userAccountId, userAccountId),
          inArray(memberships.capability, [...capabilities]),
        ),
      )
  }, "authorization.access_review.end_access")
}

/** Whether anybody can still give access, not counting emergency access, which ends by itself. */
export const hasAdministrator = (database: DatabaseService, tenantId: string) =>
  database
    .query((db) => {
      const { held, active } = effectiveGrants(db)

      return db
        .select({ userAccountId: held.userAccountId })
        .from(held)
        .innerJoin(tenantMemberships, active)
        .where(
          and(
            eq(held.tenantId, tenantId),
            isNull(held.legalEntityId),
            not(held.emergency),
            or(
              eq(held.capability, "authorization.role.assign"),
              eq(held.capability, "authorization.capability.grant"),
            ),
          ),
        )
        .limit(1)
    }, "authorization.access_review.administrators")
    .pipe(Effect.map((rows) => rows.length > 0))
