import { and, asc, desc, eq, gt, inArray, isNull, not, type SQL, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Schema from "effect/Schema"

import {
  accessPolicies,
  emergencyActions,
  emergencyReviews,
  emergencyUses,
  roleGrants,
} from "../../../../db/schema/authorization.ts"
import { Database } from "../../../foundation/mod.ts"
import { readAccessPolicy, requireAllowedHours } from "./access-policy.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { roleGrantInForce } from "./effective-grants.ts"
import {
  AccessPolicyInput,
  type EmergencyAccess,
  EmergencyAccessService,
  EmergencyActionsInput,
  GiveEmergencyAccessInput,
  ListEmergencyAccessInput,
  ReviewEmergencyAccessInput,
  SetAccessPolicyInput,
} from "./emergency-contract.ts"
import { EmergencyReviewRefused, RoleGrantNotFound } from "./errors.ts"
import { makeRoleGrants } from "./role-grants.ts"
import { changeRule } from "./rule-change.ts"
import { scopedCommand } from "./scoped-command.ts"

export const makeEmergencyAccessService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)
  const grants = yield* makeRoleGrants

  /** The emergency grants of a filter with their uses and reviews, the newest first. */
  const read = Effect.fnUntraced(function* (tenantId: string, filter: SQL | undefined, limit = 1) {
    const found = yield* database.query(
      (db) =>
        db
          .select({ id: roleGrants.id, review: emergencyReviews })
          .from(roleGrants)
          .leftJoin(
            emergencyReviews,
            and(
              eq(emergencyReviews.tenantId, roleGrants.tenantId),
              eq(emergencyReviews.grantId, roleGrants.id),
            ),
          )
          .where(and(eq(roleGrants.tenantId, tenantId), eq(roleGrants.emergency, true), filter))
          .orderBy(desc(roleGrants.id))
          .limit(limit),
      "authorization.emergency_access.list",
    )

    const ids = found.map(({ id }) => id)

    if (ids.length === 0) return []

    const uses = yield* database.query(
      (db) =>
        db
          .select()
          .from(emergencyUses)
          .where(and(eq(emergencyUses.tenantId, tenantId), inArray(emergencyUses.grantId, ids)))
          .orderBy(asc(emergencyUses.firstUsedAt), asc(emergencyUses.capability)),
      "authorization.emergency_access.uses",
    )

    const byId = new Map(
      (yield* grants.read(inArray(roleGrants.id, ids), ids.length)).map((grant) => [
        grant.id,
        grant,
      ]),
    )

    return found.map(({ id, review }): EmergencyAccess => ({
      grant: byId.get(id)!,
      uses: uses
        .filter(({ grantId }) => grantId === id)
        .map(({ capability, firstUsedAt, lastUsedAt }) => ({
          capability,
          firstUsedAt: firstUsedAt.toISOString(),
          lastUsedAt: lastUsedAt.toISOString(),
        })),
      review:
        review === null
          ? null
          : {
              justified: review.justified,
              note: review.note,
              reviewedBy: review.reviewedBy,
              reviewedAt: review.createdAt.toISOString(),
            },
    }))
  })

  const give = Effect.fn("EmergencyAccessService.give")(function* (
    input: Schema.Codec.Encoded<typeof GiveEmergencyAccessInput>,
  ) {
    const decoded = yield* authorized(
      GiveEmergencyAccessInput,
      AuthorizationCapabilities.emergencyGrant,
    )(input)

    const { hours, ...asked } = decoded
    yield* requireAllowedHours(database, asked.tenantId, hours)

    const grant = yield* grants.give({ ...asked, emergencyHours: hours })

    return { grant, uses: [], review: null } satisfies EmergencyAccess
  })

  const list = Effect.fn("EmergencyAccessService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListEmergencyAccessInput>,
  ) {
    const { tenantId, toReview, limit } = yield* authorized(
      ListEmergencyAccessInput,
      AuthorizationCapabilities.emergencyReview,
    )(input)

    return yield* read(
      tenantId,
      toReview === true ? and(isNull(emergencyReviews.grantId), not(roleGrantInForce!)) : undefined,
      limit ?? 100,
    )
  })

  const actions = Effect.fn("EmergencyAccessService.actions")(function* (
    input: Schema.Codec.Encoded<typeof EmergencyActionsInput>,
  ) {
    const { tenantId, grantId, after, limit } = yield* authorized(
      EmergencyActionsInput,
      AuthorizationCapabilities.emergencyReview,
    )(input)

    const [found] = yield* read(tenantId, eq(roleGrants.id, grantId))

    if (found === undefined) return yield* Effect.fail(new RoleGrantNotFound({ tenantId, grantId }))

    const rows = yield* database.query(
      (db) =>
        db
          .select({
            id: emergencyActions.id,
            capability: emergencyActions.capability,
            requestId: emergencyActions.requestId,
            method: emergencyActions.method,
            path: emergencyActions.path,
            at: emergencyActions.createdAt,
          })
          .from(emergencyActions)
          .where(
            and(
              eq(emergencyActions.tenantId, tenantId),
              eq(emergencyActions.grantId, grantId),
              after === undefined ? undefined : gt(emergencyActions.id, after),
            ),
          )
          .orderBy(asc(emergencyActions.id))
          .limit(limit ?? 200),
      "authorization.emergency_access.actions",
    )

    return rows.map(({ at, ...action }) => ({ ...action, at: at.toISOString() }))
  })

  const review = Effect.fn("EmergencyAccessService.review")(function* (
    input: Schema.Codec.Encoded<typeof ReviewEmergencyAccessInput>,
  ) {
    const { principal, tenantId, grantId, justified, note } = yield* authorized(
      ReviewEmergencyAccessInput,
      AuthorizationCapabilities.emergencyReview,
    )(input)

    const refuse = (reason: EmergencyReviewRefused["reason"]) =>
      Effect.fail(new EmergencyReviewRefused({ tenantId, grantId, reason }))

    const [found] = yield* read(tenantId, eq(roleGrants.id, grantId))

    if (found === undefined) return yield* Effect.fail(new RoleGrantNotFound({ tenantId, grantId }))

    if (found.grant.userAccountId === principal.userAccountId) return yield* refuse("own_access")

    if (found.grant.inForce) return yield* refuse("still_in_force")

    const written = yield* database.query(
      (db) =>
        db
          .insert(emergencyReviews)
          .values({ tenantId, grantId, justified, note, reviewedBy: principal.userAccountId })
          .onConflictDoNothing()
          .returning({ grantId: emergencyReviews.grantId }),
      "authorization.emergency_access.review",
    )

    return written.length === 0
      ? yield* refuse("already_reviewed")
      : (yield* read(tenantId, eq(roleGrants.id, grantId)))[0]!
  })

  const policy = Effect.fn("EmergencyAccessService.policy")(function* (
    input: Schema.Codec.Encoded<typeof AccessPolicyInput>,
  ) {
    const { tenantId } = yield* authorized(
      AccessPolicyInput,
      AuthorizationCapabilities.roleRead,
    )(input)

    return yield* readAccessPolicy(database, tenantId)
  })

  const setPolicy = Effect.fn("EmergencyAccessService.setPolicy")(function* (
    input: Schema.Codec.Encoded<typeof SetAccessPolicyInput>,
  ) {
    const { principal, tenantId, emergencyHours, reviewMonths, ...note } = yield* authorized(
      SetAccessPolicyInput,
      AuthorizationCapabilities.accessPolicyConfigure,
    )(input)

    const policy = { emergencyHours, reviewMonths }
    const values = { ...policy, updatedBy: principal.userAccountId, updatedAt: sql`now()` }

    yield* changeRule(database, {
      tenantId,
      changedBy: principal.userAccountId,
      rule: "authorization.access_policy",
      note,
      read: readAccessPolicy(database, tenantId),
      write: database.query(
        (db) =>
          db
            .insert(accessPolicies)
            .values({ tenantId, ...values })
            .onConflictDoUpdate({ target: accessPolicies.tenantId, set: values }),
        "authorization.access_policy.set",
      ),
    })

    return policy
  })

  return { give, list, actions, review, policy, setPolicy } satisfies EmergencyAccessService
})

export const EmergencyAccessLive = Layer.effect(EmergencyAccessService, makeEmergencyAccessService)
