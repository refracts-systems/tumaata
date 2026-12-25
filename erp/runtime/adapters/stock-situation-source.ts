import * as Effect from "effect/Effect"

import { InventoryCapabilities, StockKeepingService } from "../../modules/inventory/mod.ts"
import {
  contributeSituations,
  type Finding,
  lotDateSeverity,
} from "../../modules/situations/mod.ts"

/**
 * Tells of a warehouse with usable stock whose lots are near their date (ADR-0227). One situation stands
 * for the whole list, because the work is to go through it.
 */
export const StockSituationSourceLive = contributeSituations(
  Effect.map(StockKeepingService, (stock) => [
    {
      type: "lot_date_near",
      read: ({ principal, tenantId, legalEntityId }, at) =>
        Effect.map(
          stock.lotsNearDate({
            principal,
            tenantId,
            legalEntityId,
            on: at.toISOString().slice(0, 10),
          }),
          (near) => {
            const byWarehouse = Map.groupBy(near, ({ warehouseId }) => warehouseId)

            return new Map(
              [...byWarehouse].map(([warehouseId, found]): [string, Finding] => [
                warehouseId,
                {
                  subjectType: "inventory.warehouse",
                  severity: lotDateSeverity(Math.min(...found.map(({ daysLeft }) => daysLeft))),
                  notify: InventoryCapabilities.conditionHold,
                },
              ]),
            )
          },
        ),
    },
  ]),
)
