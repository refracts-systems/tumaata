import { and, eq } from "drizzle-orm"

import { billingSources } from "../../../../db/schema/billing.ts"
import type { DatabaseService } from "../../../../framework/foundation/mod.ts"

/** Locks a billed source, so concurrent documents for it wait for each other. */
export const makeSourceLock =
  (database: DatabaseService) => (tenantId: string, sourceType: string, sourceId: string) =>
    database.transaction(async (tx) => {
      await tx
        .insert(billingSources)
        .values({ tenantId, sourceType, sourceId })
        .onConflictDoNothing()
      await tx
        .select()
        .from(billingSources)
        .where(
          and(
            eq(billingSources.tenantId, tenantId),
            eq(billingSources.sourceType, sourceType),
            eq(billingSources.sourceId, sourceId),
          ),
        )
        .for("update")
    }, "billing.source.lock")
