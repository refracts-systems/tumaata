import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import {
  applicationCapabilities,
  applicationChanges,
  applicationConsents,
  applicationLimits,
  applications,
} from "../../../../db/schema/authorization.ts"
import type { DatabaseService } from "../../../foundation/mod.ts"
import type { Principal } from "../../auth/mod.ts"
import { isOfferedToApplications } from "./application-capabilities.ts"
import { getCapabilityDefinition } from "./capabilities.ts"
import type { Capability } from "./contract.ts"
import { CurrentAction } from "./current-action.ts"
import { currentDay } from "./effective-grants.ts"
import { AuthorizationDenied } from "./errors.ts"

type Question = {
  readonly principal: Principal
  readonly tenantId: string
  readonly capability: Capability
}

/** Whether an application acts in its own name; one that acts for a person is that person here. */
export const isApplication = ({ authentication }: Principal) => authentication === "application"

/** The application behind a request, in its own name or for a person; undefined for a person alone. */
export const applicationOf = (principal: Principal) =>
  isApplication(principal) ? principal.userAccountId : principal.applicationId

/** The person that an application acts for. */
const personOf = (principal: Principal) =>
  isApplication(principal) ? null : principal.userAccountId

/** What a person agreed to now, while the application is not removed. */
export const consentInForce = (tenantId: string, applicationId: string, userAccountId: string) =>
  and(
    eq(applicationConsents.tenantId, tenantId),
    eq(applicationConsents.applicationId, applicationId),
    eq(applicationConsents.userAccountId, userAccountId),
    isNull(applicationConsents.endedAt),
  )

/**
 * Where an installed application holds a capability: the whole tenant as null, or its legal entities. Nowhere
 * is a refusal. Only the approval counts here, never a grant of a person (ADR-0311); for a person, it is the
 * approval for people as far as that person agreed (ADR-0316).
 */
export const readApplicationPlaces = Effect.fnUntraced(function* (
  database: DatabaseService,
  { principal, tenantId, capability }: Question,
  applicationId: string,
) {
  const person = personOf(principal)

  const held = and(
    eq(applicationCapabilities.tenantId, tenantId),
    eq(applicationCapabilities.applicationId, applicationId),
    eq(applicationCapabilities.capability, capability),
    eq(applicationCapabilities.forPeople, person !== null),
  )

  const places = yield* database.query((db) => {
    const agreed =
      person === null
        ? undefined
        : sql`exists (${db
            .select({ id: applicationConsents.id })
            .from(applicationConsents)
            .where(
              and(
                consentInForce(tenantId, applicationId, person),
                sql`${capability} = any(${applicationConsents.scopes})`,
              ),
            )})`

    return db
      .select({
        legalEntityId: applicationCapabilities.legalEntityId,
        usedToday: sql<boolean>`${applicationCapabilities.lastUsedOn} is not distinct from ${currentDay}`,
      })
      .from(applicationCapabilities)
      .innerJoin(
        applications,
        and(
          eq(applications.tenantId, applicationCapabilities.tenantId),
          eq(applications.id, applicationCapabilities.applicationId),
          isNull(applications.removedAt),
        ),
      )
      .leftJoin(
        applicationLimits,
        and(
          eq(applicationLimits.tenantId, applicationCapabilities.tenantId),
          eq(applicationLimits.applicationId, applicationCapabilities.applicationId),
          eq(applicationLimits.capability, applicationCapabilities.capability),
        ),
      )
      .where(
        and(
          held,
          agreed,
          or(isNull(applicationLimits.until), gte(applicationLimits.until, currentDay)),
        ),
      )
  }, "authorization.application.places")

  if (places.length === 0 || !isOfferedToApplications(capability)) {
    return yield* Effect.fail(new AuthorizationDenied({ tenantId, capability }))
  }

  if (places.some(({ usedToday }) => !usedToday)) {
    // It never waits: when another transaction is keeping the same use, that one does (ADR-0225).
    yield* database.query(
      (db) =>
        db
          .update(applicationCapabilities)
          .set({ lastUsedOn: currentDay })
          .where(
            inArray(
              applicationCapabilities.id,
              db
                .select({ id: applicationCapabilities.id })
                .from(applicationCapabilities)
                .where(held)
                .for("update", { skipLocked: true }),
            ),
          ),
      "authorization.application.use",
    )
  }

  return places.map(({ legalEntityId }) => legalEntityId)
})

/**
 * Keeps that a request of an application changes something, and counts it against the limit of that
 * capability (ADR-0316). One request counts once, however often it asks. A request that is rolled back did
 * not happen, and one over the limit is refused.
 */
export const countApplicationChange = Effect.fnUntraced(function* (
  database: DatabaseService,
  { principal, tenantId, capability }: Question,
  applicationId: string,
) {
  const action = yield* CurrentAction

  if (action === null || getCapabilityDefinition(capability)?.verb === "read") return

  const keep = database.query(
    (db) =>
      db
        .insert(applicationChanges)
        .values({
          ...action,
          tenantId,
          applicationId,
          userAccountId: personOf(principal),
          capability,
        })
        .onConflictDoNothing()
        .returning({ id: applicationChanges.id }),
    "authorization.application.change",
  )

  const limited = and(
    eq(applicationLimits.tenantId, tenantId),
    eq(applicationLimits.applicationId, applicationId),
    eq(applicationLimits.capability, capability),
  )

  const count = database.query(
    (db) =>
      db
        .update(applicationLimits)
        .set({
          counted: sql`case when ${applicationLimits.countedOn} = ${currentDay} then ${applicationLimits.counted} else 0 end + 1`,
          countedOn: currentDay,
        })
        .where(limited)
        .returning({
          over: sql<boolean>`coalesce(${applicationLimits.counted} > ${applicationLimits.perDay}, false)`,
        }),
    "authorization.application.count",
  )

  yield* database.withTransaction(
    Effect.gen(function* () {
      if ((yield* keep).length === 0) return
      const [counted] = yield* count

      if (counted?.over === true) {
        return yield* Effect.fail(
          new AuthorizationDenied({ tenantId, capability, dailyLimit: true }),
        )
      }
    }),
    "authorization.application.change.atomic",
  )
})
