import { ne } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { tenantMemberships } from "../../../../db/schema/authorization.ts"
import type { Database } from "../../../foundation/mod.ts"

/**
 * Whether people of another tenant use this deployment too. What belongs to the whole deployment, such
 * as the sign-in rules, is one tenant's only while it is alone there.
 */
export const hasOtherTenants = (
  database: Pick<Effect.Success<typeof Database>, "query">,
  tenantId: string,
) =>
  database
    .query(
      (db) =>
        db
          .select({ tenantId: tenantMemberships.tenantId })
          .from(tenantMemberships)
          .where(ne(tenantMemberships.tenantId, tenantId))
          .limit(1),
      "authorization.other_tenants",
    )
    .pipe(Effect.map((others) => others.length > 0))
