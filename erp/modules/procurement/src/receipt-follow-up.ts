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

/**
 * Told in the transaction of a receipt, after its lines are stored. Billing ends the hold on a bill whose
 * goods have arrived, because Procurement knows none of the modules that follow it (ADR-0260).
 */
export const ReceiptFollowUp = Context.Reference<
  (order: {
    readonly principal: Schema.Schema.Type<typeof Principal>
    readonly tenantId: string
    readonly purchaseOrderId: string
  }) => Effect.Effect<void, DatabaseFailure>
>("tumaata/Procurement/ReceiptFollowUp", { defaultValue: () => () => Effect.void })

/**
 * What came of each line of an order, less what went back. Composed by the runtime for a module that has
 * authorized its own command on the order.
 */
const makeOrderReceiptsReader = Effect.gen(function* () {
  const database = yield* Database

  return {
    read: Effect.fn("Procurement.readOrderReceipts")(function* (
      tenantId: string,
      purchaseOrderId: string,
    ) {
      const unitsOf = (lines: typeof purchaseReceiptLines | typeof purchaseReturnLines) =>
        sql<string>`(
          select coalesce(sum(${lines.quantity}), 0) from ${lines}
          where ${lines.tenantId} = ${purchaseOrderLines.tenantId}
            and ${lines.purchaseOrderLineId} = ${purchaseOrderLines.id}
        )`

      return yield* database.query(
        (db) =>
          db
            .select({
              purchaseOrderLineId: purchaseOrderLines.id,
              unitPrice: purchaseOrderLines.unitPrice,
              here: sql<string>`(${unitsOf(purchaseReceiptLines)} - ${unitsOf(purchaseReturnLines)})::text`,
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
