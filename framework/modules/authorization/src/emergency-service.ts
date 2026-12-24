import { and, asc, desc, eq, inArray, isNull, not, type SQL, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Schema from "effect/Schema"

import {
  accessPolicies,
  emergencyReviews,
  emergencyUses,
  roleGrants,
} from "../../../../db/schema/authorization.ts"
import { Database, omitUndefined } from "../../../foundation/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"
import { AuthorizationService } from "./contract.ts"
import { roleGrantInForce } from "./effective-grants.ts"
import {
  AccessPolicyInput,
  defaultEmergencyHours,
  type EmergencyAccess,
  EmergencyAccessService,
  GiveEmergencyAccessInput,
  ListEmergencyAccessInput,
  ReviewEmergencyAccessInput,
  SetAccessPolicyInput,
} from "./emergency-contract.ts"
import { EmergencyReviewRefused, EmergencyTooLong, RoleGrantNotFound } from "./errors.ts"
import { makeRoleGrants } from "./role-grants.ts"
import { scopedCommand } from "./scoped-command.ts"

export const makeEmergencyAccessService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)
  const grants = yield* makeRoleGrants

  const readPolicy = (tenantId: string) =>
    database
      .query(
        (db) =>
          db
            .select({ emergencyHours: accessPolicies.emergencyHours })
            .from(accessPolicies)
            .where(eq(accessPolicies.tenantId, tenantId)),
        "authorization.access_policy.get",
      )
      .pipe(Effect.map(([policy]) => policy ?? { emergencyHours: defaultEmergencyHours }))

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

    const { principal, tenantId, roleId, userAccountId, legalEntityId, hours, reason } = decoded
    const { emergencyHours: allowedHours } = yield* readPolicy(tenantId)

    if (hours > allowedHours) {
      return yield* Effect.fail(new EmergencyTooLong({ tenantId, allowedHours }))
    }

    const grant = yield* grants.give({
      principal,
      tenantId,
      roleId,
      userAccountId,
      ...omitUndefined({ legalEntityId }),
      reason,
      emergencyHours: hours,
    })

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

    return yield* readPolicy(tenantId)
  })

  const setPolicy = Effect.fn("EmergencyAccessService.setPolicy")(function* (
    input: Schema.Codec.Encoded<typeof SetAccessPolicyInput>,
  ) {
    const { principal, tenantId, emergencyHours } = yield* authorized(
      SetAccessPolicyInput,
      AuthorizationCapabilities.accessPolicyConfigure,
    )(input)

    const values = { emergencyHours, updatedBy: principal.userAccountId, updatedAt: sql`now()` }

    yield* database.query(
      (db) =>
        db
          .insert(accessPolicies)
          .values({ tenantId, ...values })
          .onConflictDoUpdate({ target: accessPolicies.tenantId, set: values }),
      "authorization.access_policy.set",
    )

    return { emergencyHours }
  })

  return { give, list, review, policy, setPolicy } satisfies EmergencyAccessService
})

export const EmergencyAccessLive = Layer.effect(EmergencyAccessService, makeEmergencyAccessService)
