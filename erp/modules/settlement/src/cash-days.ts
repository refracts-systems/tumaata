import { and, desc, eq, inArray, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { cashCloses, cashDrawers } from "../../../../db/schema/settlement.ts"
import type { DatabaseService } from "../../../../framework/foundation/mod.ts"
import { CashDayClosed } from "./errors.ts"

type Entity = { readonly tenantId: string; readonly legalEntityId: string }

/** A counted day is held until a supervisor decides it, so its cash cannot change meanwhile. */
const HOLDING = ["counted", "closed"] as const

/** Reads and locks of the cash days of a legal entity (ADR-0193). */
export const makeCashDays = (database: DatabaseService) => {
  const lock = ({ tenantId, legalEntityId }: Entity, mode: "count" | "pay") => {
    const key = sql`hashtextextended(${`settlement.cash_day:${tenantId}:${legalEntityId}`}, 0)`

    return database.transaction(
      (tx) =>
        tx.execute(
          mode === "count"
            ? sql`select pg_advisory_xact_lock(${key})`
            : sql`select pg_advisory_xact_lock_shared(${key})`,
        ),
      "settlement.cash_day.lock",
    )
  }

  const drawerOf = ({ tenantId, legalEntityId }: Entity) =>
    database
      .query(
        (db) =>
          db
            .select({
              drawerAccountId: cashDrawers.drawerAccountId,
              bankAccountId: cashDrawers.bankAccountId,
            })
            .from(cashDrawers)
            .where(
              and(eq(cashDrawers.tenantId, tenantId), eq(cashDrawers.legalEntityId, legalEntityId)),
            ),
        "settlement.cash_drawer.read",
      )
      .pipe(Effect.map((rows) => rows[0]))

  /** The last day that is counted or closed, with its close. */
  const lastHeld = ({ tenantId, legalEntityId }: Entity) =>
    database
      .query(
        (db) =>
          db
            .select({ id: cashCloses.id, day: cashCloses.day, status: cashCloses.status })
            .from(cashCloses)
            .where(
              and(
                eq(cashCloses.tenantId, tenantId),
                eq(cashCloses.legalEntityId, legalEntityId),
                inArray(cashCloses.status, [...HOLDING]),
              ),
            )
            .orderBy(desc(cashCloses.day))
            .limit(1),
        "settlement.cash_day.last",
      )
      .pipe(Effect.map((rows) => rows[0]))

  /** Refuses a payment through the drawer dated on a counted or closed day, or before it. */
  const requireOpen = (
    entity: Entity,
    payment: { readonly day: string; readonly accountIds: ReadonlyArray<string> },
  ) =>
    Effect.gen(function* () {
      const drawer = yield* drawerOf(entity)

      if (drawer === undefined || !payment.accountIds.includes(drawer.drawerAccountId)) return

      const held = yield* lastHeld(entity)

      if (held !== undefined && payment.day <= held.day) {
        return yield* Effect.fail(
          new CashDayClosed({
            tenantId: entity.tenantId,
            legalEntityId: entity.legalEntityId,
            closedThrough: held.day,
          }),
        )
      }
    })

  return { lock, drawerOf, lastHeld, requireOpen }
}
