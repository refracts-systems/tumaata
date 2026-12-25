import { sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { orderLineClosings, orderLines } from "../../../../db/schema/sales.ts"
import type { DatabaseService } from "../../../../framework/foundation/mod.ts"
import type { CloseOrderRestCommand, OrderFulfillment } from "./documents-contract.ts"
import { OrderLineNotFound, OrderNothingDelivered, SalesOrderInvalidState } from "./errors.ts"

/** The units of an order line that will not be delivered any more, for a query over `orderLines`. */
export const closedUnits = sql<string>`coalesce((
  select ${orderLineClosings.quantity} from ${orderLineClosings}
  where ${orderLineClosings.tenantId} = ${orderLines.tenantId}
    and ${orderLineClosings.orderLineId} = ${orderLines.id}
), 0)`

type Line = OrderFulfillment["lines"][number]

/**
 * What was never delivered of a line. Deliveries fill the order first, so what is owed as a replacement
 * is not part of it (SAL-REST-1).
 */
const restOf = ({ quantity, delivered, closed }: Line) =>
  BigInt(quantity) - BigInt(delivered) - BigInt(closed)

/** Records that the rest of these lines will not be delivered; the caller holds the order. */
export const closeRestOf = Effect.fnUntraced(function* (
  database: DatabaseService,
  order: OrderFulfillment,
  { orderLineIds, reason, principal }: CloseOrderRestCommand,
) {
  const { tenantId, orderId, status, lines } = order

  if (status !== "confirmed") {
    return yield* Effect.fail(new SalesOrderInvalidState({ tenantId, orderId, status }))
  }

  if (lines.every(({ delivered }) => delivered === "0")) {
    return yield* Effect.fail(new OrderNothingDelivered({ tenantId, orderId }))
  }

  const unknown = orderLineIds?.find((id) => !lines.some(({ orderLineId }) => orderLineId === id))

  if (unknown !== undefined) {
    return yield* Effect.fail(new OrderLineNotFound({ tenantId, orderId, orderLineId: unknown }))
  }

  const open = lines.filter(
    (line) => restOf(line) > 0n && (orderLineIds?.includes(line.orderLineId) ?? true),
  )

  if (open.length === 0) return

  yield* database.query(
    (db) =>
      db.insert(orderLineClosings).values(
        open.map((line) => ({
          tenantId,
          orderLineId: line.orderLineId,
          quantity: restOf(line).toString(),
          reason,
          closedBy: principal.userAccountId,
        })),
      ),
    "sales.order_rest.close",
  )
})
