import { and, eq, exists, sql } from "drizzle-orm"

import { deliveries, deliveryLines, orders } from "../../../../db/schema/sales.ts"
import type { DrizzleTransaction } from "../../../../framework/foundation/mod.ts"

type Reads = Pick<DrizzleTransaction, "select" | "selectDistinct">

/** The orders of a delivery are those of its lines (SAL-DLV-3). Joined, it gives a row for each of them. */
export const deliveredOrders = (db: Reads) =>
  db
    .selectDistinct({
      tenantId: deliveryLines.tenantId,
      deliveryId: deliveryLines.deliveryId,
      orderId: deliveryLines.orderId,
    })
    .from(deliveryLines)
    .as("delivered_orders")

/** Something of the order of the outer query was delivered. */
export const orderWasDelivered = (db: Reads) =>
  exists(
    db
      .select({ one: sql`1` })
      .from(deliveryLines)
      .where(
        and(eq(deliveryLines.tenantId, orders.tenantId), eq(deliveryLines.orderId, orders.id)),
      ),
  )

/**
 * One order of the delivery of the outer query. All of them have the same customer, so any one of them says who
 * received it.
 */
export const anOrderOfDelivery = sql`${orders.id} = (
  select ${deliveryLines.orderId} from ${deliveryLines}
  where ${deliveryLines.tenantId} = ${deliveries.tenantId}
    and ${deliveryLines.deliveryId} = ${deliveries.id}
  limit 1
)`
