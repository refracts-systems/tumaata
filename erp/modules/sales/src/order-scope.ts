import { and, eq, type AnyColumn, type SQL } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { customers, orders } from "../../../../db/schema/sales.ts"
import type { DatabaseService } from "../../../../framework/foundation/mod.ts"
import { SalesOrderNotFound } from "./errors.ts"

/** The order with the legal entity it belongs to, held so that it is not cancelled meanwhile. */
export const holdOrder = Effect.fnUntraced(function* (
  database: DatabaseService,
  tenantId: string,
  orderId: string,
) {
  const [order] = yield* database.query(
    (db) =>
      db
        .select({
          status: orders.status,
          customerId: orders.customerId,
          legalEntityId: orders.legalEntityId,
          customerEntityId: customers.legalEntityId,
        })
        .from(orders)
        .innerJoin(
          customers,
          and(eq(customers.tenantId, orders.tenantId), eq(customers.id, orders.customerId)),
        )
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
        .for("update", { of: orders }),
    "sales.order.hold",
  )

  return order === undefined
    ? yield* Effect.fail(new SalesOrderNotFound({ tenantId, orderId }))
    : { ...order, legalEntityId: order.legalEntityId ?? order.customerEntityId }
})

/** Refuses an order the reader does not reach as if it did not exist. */
export const requireReadableOrder = Effect.fnUntraced(function* (
  database: DatabaseService,
  input: {
    readonly tenantId: string
    readonly orderId: string
    readonly within: (legalEntityId: AnyColumn) => SQL | undefined
  },
) {
  const { tenantId, orderId, within } = input

  const [order] = yield* database.query(
    (db) =>
      db
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(eq(orders.tenantId, tenantId), eq(orders.id, orderId), within(orders.legalEntityId)),
        ),
    "sales.order.readable",
  )

  if (order === undefined) {
    return yield* Effect.fail(new SalesOrderNotFound({ tenantId, orderId }))
  }
})
