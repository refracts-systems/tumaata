import { and, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { billVarianceRequests } from "../../../../db/schema/billing.ts"
import {
  type DatabaseService,
  requireExactMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import type { BillPurchaseOrderInput } from "./contract.ts"

type SupplierBill = Pick<
  Schema.Schema.Type<typeof BillPurchaseOrderInput>,
  "purchaseOrderId" | "billDate" | "supplierReference" | "lines"
>

/** Everything a supplier bill states, so that two spellings of the same bill are equal. */
export const billContent = (bill: SupplierBill) =>
  JSON.stringify({
    purchaseOrderId: bill.purchaseOrderId.toLowerCase(),
    billDate: bill.billDate,
    supplierReference: bill.supplierReference,
    lines: bill.lines
      .map((line) => [
        line.purchaseOrderLineId.toLowerCase(),
        BigInt(line.quantity).toString(),
        requireExactMajorToMinor(line.unitPrice, 2).toString(),
      ])
      .toSorted((left, right) => (left.join() < right.join() ? -1 : 1)),
  })

/** Which bill each variance approval was asked for (BIL-BILL-2). */
export const makeBillVarianceRequests = (database: DatabaseService) => ({
  /** Keeps the content of a new request; the first one recorded for a request stays. */
  record: (tenantId: string, approvalRequestId: string, billId: string, content: string) =>
    database.query(
      (db) =>
        db
          .insert(billVarianceRequests)
          .values({ tenantId, approvalRequestId, billId, content })
          .onConflictDoNothing(),
      "billing.bill_variance.record",
    ),
  /** Whether the request was made for exactly this content; not when none was recorded. */
  isFor: (tenantId: string, approvalRequestId: string, content: string) =>
    database
      .query(
        (db) =>
          db
            .select({ content: billVarianceRequests.content })
            .from(billVarianceRequests)
            .where(
              and(
                eq(billVarianceRequests.tenantId, tenantId),
                eq(billVarianceRequests.approvalRequestId, approvalRequestId),
              ),
            ),
        "billing.bill_variance.find",
      )
      .pipe(Effect.map(([asked]) => asked?.content === content)),
})
