import * as Context from "effect/Context"
import * as Effect from "effect/Effect"

import type { DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import {
  type OwnerPrintLayout,
  ownerPrintLayoutLayer,
} from "../../../../framework/modules/print-layouts/mod.ts"
import { type LegalEntityNotFound, PartyService } from "../../party/mod.ts"
import { ProcurementCapabilities } from "./capabilities.ts"

/** The print layout of purchase orders, released through the procurement manifest (ADR-0173). */
export type PurchaseOrderLayout = OwnerPrintLayout<
  LegalEntityNotFound | AuthorizationDenied | DatabaseFailure
>

export const PurchaseOrderLayout = Context.Service<PurchaseOrderLayout>(
  "tumaata/PurchaseOrderLayout",
)

export const PurchaseOrderLayoutLive = ownerPrintLayoutLayer(
  PurchaseOrderLayout,
  Effect.gen(function* () {
    const parties = yield* PartyService

    return {
      documentType: "procurement.purchase_order",
      configure: ProcurementCapabilities.printLayoutConfigure,
      read: ProcurementCapabilities.purchaseOrderRead,
      legalEntityExists: (principal: Principal, tenantId: string, legalEntityId: string) =>
        parties
          .getLegalEntity({ principal, tenantId, legalEntityId })
          .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error))),
    }
  }),
)
