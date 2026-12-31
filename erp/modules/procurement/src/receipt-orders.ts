import { and, eq, exists, sql } from "drizzle-orm"

import {
  purchaseOrders,
  purchaseReceiptLines,
  purchaseReceipts,
} from "../../../../db/schema/procurement.ts"
import type { DrizzleTransaction } from "../../../../framework/foundation/mod.ts"

type Reads = Pick<DrizzleTransaction, "select">

/** The orders a receipt brings goods for are the orders of its lines (PRC-VRCPT-2). */
export const linesForOrder = (db: Reads, order = purchaseOrders) =>
  db
    .select({ one: sql`1` })
    .from(purchaseReceiptLines)
    .where(
      and(
        eq(purchaseReceiptLines.tenantId, order.tenantId),
        eq(purchaseReceiptLines.purchaseOrderId, order.id),
      ),
    )

/** Whether the receipt of the outer query has a line for this order. */
export const receiptHasOrder = (db: Reads, purchaseOrderId: string) =>
  exists(
    db
      .select({ one: sql`1` })
      .from(purchaseReceiptLines)
      .where(
        and(
          eq(purchaseReceiptLines.tenantId, purchaseReceipts.tenantId),
          eq(purchaseReceiptLines.receiptId, purchaseReceipts.id),
          eq(purchaseReceiptLines.purchaseOrderId, purchaseOrderId),
        ),
      ),
  )

/**
 * One order of the receipt of the outer query. All of them have the same supplier account and legal entity, so
 * any one of them says whose receipt it is.
 */
export const anOrderOfReceipt = sql`${purchaseOrders.id} = (
  select ${purchaseReceiptLines.purchaseOrderId} from ${purchaseReceiptLines}
  where ${purchaseReceiptLines.tenantId} = ${purchaseReceipts.tenantId}
    and ${purchaseReceiptLines.receiptId} = ${purchaseReceipts.id}
  limit 1
)`
