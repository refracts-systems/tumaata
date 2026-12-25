import { and, eq, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { situations } from "../../../../db/schema/situations.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import { contributeMemberWork } from "../../../../framework/modules/authorization/mod.ts"

/** The open situations a person took. */
export const SituationMemberWorkLive = contributeMemberWork(
  Effect.map(Database, (database) => [
    {
      kind: "situations.situation",
      count: ({ tenantId, userAccountId }) =>
        database
          .query(
            (db) =>
              db
                .select({ total: sql<number>`count(*)::int` })
                .from(situations)
                .where(
                  and(
                    eq(situations.tenantId, tenantId),
                    eq(situations.ownerId, userAccountId),
                    isNull(situations.resolvedAt),
                  ),
                ),
            "situations.member_work",
          )
          .pipe(Effect.map((rows) => rows[0]!.total)),
    },
  ]),
)
