import { sql } from "drizzle-orm"
import * as Effect from "effect/Effect"

import { purchaseOrderLineClosings, purchaseOrderLines } from "../../../../db/schema/procurement.ts"
import type { DatabaseService } from "../../../../framework/foundation/mod.ts"
import type { ClosePurchaseRestCommand, PurchaseMatching } from "./documents-contract.ts"
import {
  PurchaseNothingReceived,
  PurchaseOrderInvalidState,
  PurchaseOrderLineNotFound,
} from "./errors.ts"

/** The units of a line that nobody waits for any more, for a query over `purchaseOrderLines`. */
export const closedUnits = sql<string>`coalesce((
  select ${purchaseOrderLineClosings.quantity} from ${purchaseOrderLineClosings}
  where ${purchaseOrderLineClosings.tenantId} = ${purchaseOrderLines.tenantId}
    and ${purchaseOrderLineClosings.purchaseOrderLineId} = ${purchaseOrderLines.id}
), 0)`

type Line = PurchaseMatching["lines"][number]

/** What was ordered and never received; what went back to the supplier was received (PRC-REST-1). */
export const restOf = ({ ordered, received, closed }: Line) =>
  BigInt(ordered) - BigInt(received) - BigInt(closed)

/** Records that nobody waits for the rest of these lines any more; the caller holds the order. */
export const closeRestOf = Effect.fnUntraced(function* (
  database: DatabaseService,
  { purchaseOrderId, status, lines }: PurchaseMatching,
  { tenantId, purchaseOrderLineIds, reason, principal }: ClosePurchaseRestCommand,
) {
  if (status !== "confirmed") {
    return yield* Effect.fail(new PurchaseOrderInvalidState({ tenantId, purchaseOrderId, status }))
  }

  if (lines.every(({ received }) => received === "0")) {
    return yield* Effect.fail(new PurchaseNothingReceived({ tenantId, purchaseOrderId }))
  }

  const unknown = purchaseOrderLineIds?.find(
    (id) => !lines.some(({ purchaseOrderLineId }) => purchaseOrderLineId === id),
  )

  if (unknown !== undefined) {
    return yield* Effect.fail(
      new PurchaseOrderLineNotFound({ tenantId, purchaseOrderId, purchaseOrderLineId: unknown }),
    )
  }

  const open = lines.filter(
    (line) =>
      restOf(line) > 0n && (purchaseOrderLineIds?.includes(line.purchaseOrderLineId) ?? true),
  )

  if (open.length === 0) return

  yield* database.query(
    (db) =>
      db.insert(purchaseOrderLineClosings).values(
        open.map((line) => ({
          tenantId,
          purchaseOrderId,
          purchaseOrderLineId: line.purchaseOrderLineId,
          quantity: restOf(line).toString(),
          reason,
          closedBy: principal.userAccountId,
        })),
      ),
    "procurement.purchase_order_rest.close",
  )
})
