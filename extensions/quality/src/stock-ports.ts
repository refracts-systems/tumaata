import { and, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import {
  InspectionClaims,
  StockArrivalCheck,
  type StockIdentity,
} from "../../../erp/modules/inventory/mod.ts"
import { Database, omitUndefined, uuidv7 } from "../../../framework/foundation/mod.ts"
import { NumberingService } from "../../../framework/modules/numbering/mod.ts"
import { inspections } from "../db/schema.ts"
import { INSPECTION_TYPE, makeInspectionStore, undecided } from "./store.ts"

const reason = "Inspection on receipt"

/** Opens an inspection for each received item whose rule asks for one (QC-ARR-1). */
const ArrivalsLive = Layer.effect(
  StockArrivalCheck,
  Effect.gen(function* () {
    const store = makeInspectionStore(yield* Database, yield* NumberingService)

    return Effect.fn("Quality.inspectArrivals")(function* ({ principal, lines, ...arrived }) {
      const rules = yield* store.rulesOf(
        arrived.tenantId,
        lines.map(({ itemId }) => itemId),
      )

      return yield* Effect.forEach(
        lines.filter(({ itemId }) => rules.get(itemId)?.onReceipt === true),
        ({ itemId, quantity, identity }) =>
          store
            .create(
              {
                ...arrived,
                ...omitUndefined({ identity }),
                id: uuidv7(),
                itemId,
                quantity,
                reason,
                openedBy: principal.userAccountId,
              },
              rules.get(itemId),
            )
            .pipe(
              Effect.map(({ id }) => ({
                itemId,
                to: "inspection" as const,
                reason,
                source: { type: INSPECTION_TYPE, id },
              })),
            ),
      )
    })
  }),
)

/** The units of every inspection that is not decided. */
const ClaimsLive = Layer.succeed(InspectionClaims, async (tx, { tenantId, itemId }) => {
  const waiting = await tx
    .select({
      warehouseId: inspections.warehouseId,
      quantity: inspections.quantity,
      identity: inspections.identity,
    })
    .from(inspections)
    .where(and(eq(inspections.tenantId, tenantId), eq(inspections.itemId, itemId), undecided))

  return waiting.map(({ identity, ...units }) => ({
    ...units,
    // SAFETY: the column is written only from a validated StockIdentity.
    ...omitUndefined({
      identity: (identity ?? undefined) as typeof StockIdentity.Type | undefined,
    }),
  }))
})

/** What Inventory asks the quality module, in Inventory's own transactions. */
export const QualityStockPortsLive = Layer.mergeAll(ArrivalsLive, ClaimsLive)
