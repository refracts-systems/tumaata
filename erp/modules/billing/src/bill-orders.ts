import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm"

import { invoiceLines, invoices } from "../../../../db/schema/billing.ts"
import type { DatabaseService } from "../../../../framework/foundation/mod.ts"

export const ORDER = "procurement.purchase_order"

/** The source of a bill that joins several orders; each of its lines names its own (BIL-BILL-7). */
export const SUPPLIER_ACCOUNT = "procurement.supplier_account"

/** The purchase order of a bill line: its own, or the one order of its bill. */
const orderOfLine = sql<string>`coalesce(${invoiceLines.orderId},
  case when ${invoices.sourceType} = ${ORDER} then ${invoices.sourceId} end)`

/** Bill lines of any purchase order; a bill without an order, such as an opening item, has none. */
export const chargesOrders = () =>
  and(
    eq(invoices.kind, "supplier_bill"),
    or(eq(invoices.sourceType, ORDER), isNotNull(invoiceLines.orderId)),
  )

/** Bill lines of one purchase order, on whichever bill they stand. */
export const chargesOrder = (purchaseOrderId: string) =>
  and(
    eq(invoices.kind, "supplier_bill"),
    or(
      and(eq(invoices.sourceType, ORDER), eq(invoices.sourceId, purchaseOrderId)),
      eq(invoiceLines.orderId, purchaseOrderId),
    ),
  )

/** The purchase orders of these bills, in the order in which every command locks them. */
export const makeOrdersOfBills =
  (database: DatabaseService) => (tenantId: string, billIds: ReadonlyArray<string>) =>
    database.query(async (db) => {
      if (billIds.length === 0) return []

      const rows = await db
        .selectDistinct({ orderId: orderOfLine })
        .from(invoices)
        .innerJoin(
          invoiceLines,
          and(
            eq(invoiceLines.tenantId, invoices.tenantId),
            eq(invoiceLines.invoiceId, invoices.id),
          ),
        )
        .where(
          and(eq(invoices.tenantId, tenantId), inArray(invoices.id, [...billIds]), chargesOrders()),
        )

      return rows.map(({ orderId }) => orderId).toSorted()
    }, "billing.supplier_bill.orders")
