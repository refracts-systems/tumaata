import { eq } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { accessPolicies } from "../../../../db/schema/authorization.ts"
import type { DatabaseService } from "../../../foundation/mod.ts"
import { type AccessPolicy, defaultAccessPolicy } from "./emergency-contract.ts"
import { EmergencyTooLong } from "./errors.ts"

/** What the tenant set for access, or the defaults. */
export const readAccessPolicy = (database: DatabaseService, tenantId: string) =>
  database
    .query(
      (db) =>
        db
          .select({
            emergencyHours: accessPolicies.emergencyHours,
            reviewMonths: accessPolicies.reviewMonths,
          })
          .from(accessPolicies)
          .where(eq(accessPolicies.tenantId, tenantId)),
      "authorization.access_policy.get",
    )
    .pipe(Effect.map(([policy]): AccessPolicy => policy ?? defaultAccessPolicy))

/** Refuses emergency access that is longer than the tenant allows now. */
export const requireAllowedHours = Effect.fnUntraced(function* (
  database: DatabaseService,
  tenantId: string,
  hours: number,
) {
  const { emergencyHours: allowedHours } = yield* readAccessPolicy(database, tenantId)

  if (hours > allowedHours) {
    return yield* Effect.fail(new EmergencyTooLong({ tenantId, allowedHours }))
  }
})
