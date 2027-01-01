import { and, eq, inArray, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { applicationCapabilities, applications } from "../../../../db/schema/authorization.ts"
import type { DatabaseService } from "../../../foundation/mod.ts"
import type { Principal } from "../../auth/mod.ts"
import { isOfferedToApplications } from "./application-capabilities.ts"
import type { Capability } from "./contract.ts"
import { currentDay } from "./effective-grants.ts"
import { AuthorizationDenied } from "./errors.ts"

type Question = {
  readonly principal: Principal
  readonly tenantId: string
  readonly capability: Capability
}

export const isApplication = ({ authentication }: Principal) => authentication === "application"

/**
 * Where an installed application holds a capability: the whole tenant as null, or its legal entities. Nowhere
 * is a refusal. Only the approval counts here, never a grant of a person (ADR-0311).
 */
export const readApplicationPlaces = Effect.fnUntraced(function* (
  database: DatabaseService,
  { principal, tenantId, capability }: Question,
) {
  const held = and(
    eq(applicationCapabilities.tenantId, tenantId),
    eq(applicationCapabilities.applicationId, principal.userAccountId),
    eq(applicationCapabilities.capability, capability),
  )

  const places = yield* database.query(
    (db) =>
      db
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
        .where(held),
    "authorization.application.places",
  )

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
