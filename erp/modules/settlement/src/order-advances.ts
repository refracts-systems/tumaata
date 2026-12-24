import { and, eq, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { paymentReversals, payments, refundClaims } from "../../../../db/schema/settlement.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import { OrderAdvancesReceived } from "../../sales/mod.ts"

/**
 * Answers Sales, which holds the delivery of an order until its advance is in (ADR-0200). It needs no
 * permission of the caller: whoever delivers learns only that the money is missing.
 */
export const SettlementOrderAdvancesLive = Layer.effect(
  OrderAdvancesReceived,
  Effect.gen(function* () {
    const database = yield* Database

    return {
      received: ({ tenantId, orderId }) =>
        database
          .query(
            (db) =>
              db
                .select({
                  received: sql<string>`coalesce(sum(${payments.amount} - coalesce((
                    select sum(${refundClaims.amount}) from ${refundClaims}
                    where ${refundClaims.tenantId} = ${payments.tenantId}
                      and ${refundClaims.paymentId} = ${payments.id}
                      and not exists (
                        select from ${paymentReversals} undone
                        where undone.tenant_id = ${refundClaims.tenantId}
                          and undone.payment_id = ${refundClaims.refundId}
                      )
                  ), 0)), 0)::numeric(24,2)::text`,
                })
                .from(payments)
                .where(
                  and(
                    eq(payments.tenantId, tenantId),
                    eq(payments.direction, "incoming"),
                    eq(payments.sourceType, "sales.order"),
                    eq(payments.sourceId, orderId),
                    sql`not exists (
                      select from ${paymentReversals}
                      where ${paymentReversals.tenantId} = ${payments.tenantId}
                        and ${paymentReversals.paymentId} = ${payments.id}
                    )`,
                  ),
                ),
            "settlement.order_advances.received",
          )
          .pipe(Effect.map((rows) => rows[0]?.received ?? "0.00")),
    }
  }),
)
