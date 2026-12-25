import { and, eq, gte, isNull, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { approvalDelegations } from "../../../../db/schema/approvals.ts"
import { Database } from "../../../foundation/mod.ts"
import { contributeMemberWork } from "../../authorization/mod.ts"

/** The decisions a person took over from others, today or later. */
export const ApprovalMemberWorkLive = contributeMemberWork(
  Effect.map(Database, (database) => [
    {
      kind: "approvals.delegation",
      count: ({ tenantId, userAccountId }) =>
        database
          .query(
            (db) =>
              db
                .select({ total: sql<number>`count(*)::int` })
                .from(approvalDelegations)
                .where(
                  and(
                    eq(approvalDelegations.tenantId, tenantId),
                    eq(approvalDelegations.delegate, userAccountId),
                    isNull(approvalDelegations.revokedAt),
                    gte(approvalDelegations.validTo, sql`(now() at time zone 'UTC')::date`),
                  ),
                ),
            "approvals.member_work.delegations",
          )
          .pipe(Effect.map((rows) => rows[0]!.total)),
    },
  ]),
)
