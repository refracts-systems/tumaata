import { sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { ticketEvents, type tickets } from "../db/schema.ts"
import type { DatabaseService } from "../../../framework/foundation/mod.ts"
import type { TicketEventKind } from "./contract.ts"

export type TicketRow = typeof tickets.$inferSelect

export const makeTicketHistory = (database: DatabaseService) => {
  /** The database clock decides what is overdue (ADR-0126). */
  const databaseNow = database
    .query((db) => db.execute(sql`select now()::text as now`), "helpdesk.clock")
    .pipe(Effect.map((rows) => new Date(String(rows[0]?.["now"]))))

  /** Writes one history row per changed ticket, in the caller's transaction (ADR-0190). */
  const record = (
    changed: ReadonlyArray<TicketRow>,
    event: { readonly kind: TicketEventKind; readonly actor: string; readonly note?: string },
    now: Date,
  ) =>
    changed.length === 0
      ? Effect.void
      : database
          .query(
            (db) =>
              db.insert(ticketEvents).values(
                changed.map((row) => ({
                  tenantId: row.tenantId,
                  ticketId: row.id,
                  kind: event.kind,
                  actor: event.actor,
                  status: row.status,
                  assignee: row.assignee,
                  tier: row.tier,
                  note: event.note ?? null,
                  occurredAt: now,
                })),
              ),
            "helpdesk.ticket.record",
          )
          .pipe(Effect.asVoid)

  return { databaseNow, record }
}

export type TicketHistory = ReturnType<typeof makeTicketHistory>
