import { and, desc, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { readLog } from "../db/schema.ts"
import { type DatabaseService } from "../../../framework/foundation/mod.ts"
import {
  type AuthorizationService,
  scopedCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { GovernanceCapabilities } from "./capabilities.ts"
import { type ReadLogEntry, ReadLogInput } from "./contract.ts"

type Read = {
  readonly tenantId: string
  readonly reader: string
  readonly target: ReadLogEntry["target"]
  readonly targetId: string | null
  readonly outcome: ReadLogEntry["outcome"]
}

/** Governance's own record of its reads (ADR-0134 decision 5). */
export const makeReadLog = (database: DatabaseService, authorization: AuthorizationService) => {
  const record = (read: Read) =>
    database
      .query((db) => db.insert(readLog).values(read), "governance.read_log.record")
      .pipe(Effect.asVoid)

  const listReads = Effect.fn("GovernanceService.listReads")(function* (
    input: Schema.Codec.Encoded<typeof ReadLogInput>,
  ) {
    const { principal, tenantId, targetId, limit } = yield* scopedCommand(authorization)(
      ReadLogInput,
      GovernanceCapabilities.auditRead,
    )(input)

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const rows = yield* database.query(
          (db) =>
            db
              .select()
              .from(readLog)
              .where(
                and(
                  eq(readLog.tenantId, tenantId),
                  targetId === undefined ? undefined : eq(readLog.targetId, targetId),
                ),
              )
              .orderBy(desc(readLog.occurredAt), desc(readLog.id))
              .limit(limit ?? 100),
          "governance.read_log.list",
        )

        yield* record({
          tenantId,
          reader: principal.userAccountId,
          target: "read_log",
          targetId: null,
          outcome: "read",
        })

        return rows.map((row): ReadLogEntry => ({
          id: row.id,
          reader: row.reader,
          target: row.target,
          targetId: row.targetId,
          outcome: row.outcome,
          occurredAt: row.occurredAt.toISOString(),
        }))
      }),
      "governance.read_log.list.atomic",
    )
  })

  return { record, listReads }
}

export type ReadLog = ReturnType<typeof makeReadLog>
