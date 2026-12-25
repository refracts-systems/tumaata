import { and, eq, inArray, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { Database } from "../../../framework/foundation/mod.ts"
import { contributeMemberWork } from "../../../framework/modules/authorization/mod.ts"
import { tickets } from "../db/schema.ts"

/** The unresolved tickets a person works on. */
export const TicketMemberWorkLive = contributeMemberWork(
  Effect.map(Database, (database) => [
    {
      kind: "helpdesk.ticket",
      count: ({ tenantId, userAccountId }) =>
        database
          .query(
            (db) =>
              db
                .select({ total: sql<number>`count(*)::int` })
                .from(tickets)
                .where(
                  and(
                    eq(tickets.tenantId, tenantId),
                    eq(tickets.assignee, userAccountId),
                    inArray(tickets.status, ["open", "in_progress", "waiting"]),
                  ),
                ),
            "helpdesk.member_work",
          )
          .pipe(Effect.map((rows) => rows[0]!.total)),
    },
  ]),
)
