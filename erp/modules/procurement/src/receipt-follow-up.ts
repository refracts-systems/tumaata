import { and, eq, sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Schema from "effect/Schema"

import {
  purchaseOrderLines,
  purchaseReceiptLines,
  purchaseReturnLines,
} from "../../../../db/schema/procurement.ts"
import { Database, type DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"

/**
 * Told in the transaction of a receipt, after it is stored and posted. Billing ends the hold on a bill whose
 * goods have arrived, and takes back what was decided about them while they were missing, because Procurement
 * knows none of the modules that follow it (ADR-0260, ADR-0263).
 */
export const ReceiptFollowUp = Context.Reference<
  (receipt: {
    readonly principal: Schema.Schema.Type<typeof Principal>
    readonly tenantId: string
    /** Every order that the receipt brings goods for, all of them locked. */
    readonly purchaseOrderIds: ReadonlyArray<string>
    readonly receiptDate: string
  }) => Effect.Effect<void, AuthorizationDenied | DatabaseFailure>
>("tumaata/Procurement/ReceiptFollowUp", { defaultValue: () => () => Effect.void })

/**
 * What came of each line of an order, less what went back. Composed by the runtime for a module that has
 * authorized its own command on the order.
 */
const makeOrderReceiptsReader = Effect.gen(function* () {
  const database = yield* Database

  const unitsOf = (lines: typeof purchaseReceiptLines | typeof purchaseReturnLines) =>
    sql<string>`(
      select coalesce(sum(${lines.quantity}), 0) from ${lines}
      where ${lines.tenantId} = ${purchaseOrderLines.tenantId}
        and ${lines.purchaseOrderLineId} = ${purchaseOrderLines.id}
    )`

  const here = sql<string>`(${unitsOf(purchaseReceiptLines)} - ${unitsOf(purchaseReturnLines)})`

  return {
    /** The orders with a line of which fewer units are here than these. */
    shortOf: Effect.fn("Procurement.readShortOrders")(function* (
      tenantId: string,
      expected: ReadonlyArray<{ readonly purchaseOrderLineId: string; readonly units: string }>,
    ) {
      if (expected.length === 0) return []

      const rows = yield* database.query(
        (db) =>
          db
            .selectDistinct({ purchaseOrderId: purchaseOrderLines.purchaseOrderId })
            .from(purchaseOrderLines)
            .innerJoin(
              sql`json_to_recordset(${JSON.stringify(expected)}::json)
                as expected("purchaseOrderLineId" uuid, units numeric)`,
              sql`expected."purchaseOrderLineId" = ${purchaseOrderLines.id}`,
            )
            .where(and(eq(purchaseOrderLines.tenantId, tenantId), sql`expected.units > ${here}`)),
        "procurement.order_receipts.short",
      )

      return rows.map(({ purchaseOrderId }) => purchaseOrderId)
    }),
    read: Effect.fn("Procurement.readOrderReceipts")(function* (
      tenantId: string,
      purchaseOrderId: string,
    ) {
      return yield* database.query(
        (db) =>
          db
            .select({
              purchaseOrderLineId: purchaseOrderLines.id,
              unitPrice: purchaseOrderLines.unitPrice,
              here: sql<string>`${here}::text`,
            })
            .from(purchaseOrderLines)
            .where(
              and(
                eq(purchaseOrderLines.tenantId, tenantId),
                eq(purchaseOrderLines.purchaseOrderId, purchaseOrderId),
              ),
            ),
        "procurement.order_receipts.read",
      )
    }),
  }
})

export const OrderReceiptsReader = Context.Service<Effect.Success<typeof makeOrderReceiptsReader>>(
  "tumaata/Procurement/OrderReceiptsReader",
)

export const OrderReceiptsReaderLive = Layer.effect(OrderReceiptsReader, makeOrderReceiptsReader)
