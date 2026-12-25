import { eq, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { capabilityUses } from "../../../../db/schema/authorization.ts"
import type { DatabaseService } from "../../../foundation/mod.ts"
import { currentDay } from "./effective-grants.ts"

type Use = {
  readonly tenantId: string
  readonly principal: { readonly userAccountId: string }
  readonly capability: string
}

/** Whether this use of today is kept already, so that a check writes at most once a day (ADR-0225). */
export const usedToday = ({ tenantId, principal, capability }: Use) => sql<boolean>`exists (
  select 1 from ${capabilityUses}
  where ${capabilityUses.tenantId} = ${tenantId}
    and ${capabilityUses.userAccountId} = ${principal.userAccountId}
    and ${capabilityUses.capability} = ${capability}
    and ${capabilityUses.lastUsedOn} = ${currentDay}
)`

/**
 * Keeps the day a person used a capability. It never waits: when another transaction is keeping the same
 * use, that one does, and two long transactions cannot stop each other here. A use whose transaction is
 * rolled back did not happen.
 */
export const recordUse = (database: DatabaseService, { tenantId, principal, capability }: Use) => {
  const { userAccountId } = principal
  const key = `capability-use:${tenantId}:${userAccountId}:${capability}`

  return database
    .query(
      (db) =>
        db
          .insert(capabilityUses)
          .select(
            sql`select ${tenantId}::uuid, ${userAccountId}::uuid, ${capability}, ${currentDay}, ${currentDay}
              where pg_try_advisory_xact_lock(hashtextextended(${key}, 0))`,
          )
          .onConflictDoUpdate({
            target: [
              capabilityUses.tenantId,
              capabilityUses.userAccountId,
              capabilityUses.capability,
            ],
            set: { lastUsedOn: sql`excluded.last_used_on` },
          }),
      "authorization.capability_use.record",
    )
    .pipe(Effect.asVoid)
}

/** The last day each person used each capability, and since when uses are kept for the tenant. */
export const readUses = Effect.fnUntraced(function* (database: DatabaseService, tenantId: string) {
  const uses = yield* database.query(
    (db) => db.select().from(capabilityUses).where(eq(capabilityUses.tenantId, tenantId)),
    "authorization.capability_use.list",
  )

  const last = new Map(
    uses.map((use) => [`${use.userAccountId}:${use.capability}`, use.lastUsedOn] as const),
  )

  return {
    knownSince:
      uses
        .map(({ firstUsedOn }) => firstUsedOn)
        .toSorted()
        .at(0) ?? null,
    lastDay: (userAccountId: string, capability: string) =>
      last.get(`${userAccountId}:${capability}`) ?? null,
  }
})
