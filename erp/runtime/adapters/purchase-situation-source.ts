import * as Effect from "effect/Effect"

import { addDays, daysBetween } from "../../../framework/foundation/mod.ts"
import { PurchaseDocumentService } from "../../modules/procurement/mod.ts"
import {
  contributeSituations,
  type Finding,
  lateOrderSeverity,
} from "../../modules/situations/mod.ts"

/** Tells who recorded the expected day of a purchase that its goods have not come in (ADR-0221). */
export const PurchaseSituationSourceLive = contributeSituations(
  Effect.map(PurchaseDocumentService, (purchases) => [
    {
      type: "arrival_late",
      read: ({ principal, tenantId, legalEntityId }, at) => {
        const today = at.toISOString().slice(0, 10)

        return Effect.map(
          purchases.listDueArrivals({
            principal,
            tenantId,
            legalEntityId,
            until: addDays(today, -1),
          }),
          (late) =>
            new Map(
              late.map(({ purchaseOrderId, expectedOn, recordedBy }): [string, Finding] => [
                purchaseOrderId,
                {
                  subjectType: "procurement.purchase_order",
                  severity: lateOrderSeverity(daysBetween(expectedOn, today)),
                  tell: [recordedBy],
                },
              ]),
            ),
        )
      },
    },
  ]),
)
