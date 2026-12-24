import * as Context from "effect/Context"
import * as Effect from "effect/Effect"

import type { DatabaseFailure } from "../../../../framework/foundation/mod.ts"
import type { Principal } from "../../../../framework/modules/auth/mod.ts"
import type { AuthorizationDenied } from "../../../../framework/modules/authorization/mod.ts"
import {
  type OwnerPrintLayout,
  ownerPrintLayoutLayer,
} from "../../../../framework/modules/print-layouts/mod.ts"
import { type LegalEntityNotFound, type PartyNotFound, PartyService } from "../../party/mod.ts"
import { type CustomerGroupNotFound, CustomerGroupService } from "../../sales/mod.ts"
import { BillingCapabilities } from "./capabilities.ts"

/** The print layout of customer invoices, released through the billing manifest (ADR-0173). */
export type BillingInvoiceLayout = OwnerPrintLayout<
  | LegalEntityNotFound
  | PartyNotFound
  | CustomerGroupNotFound
  | AuthorizationDenied
  | DatabaseFailure
>

export const BillingInvoiceLayout = Context.Service<BillingInvoiceLayout>(
  "tumaata/BillingInvoiceLayout",
)

export const BillingInvoiceLayoutLive = ownerPrintLayoutLayer(
  BillingInvoiceLayout,
  Effect.gen(function* () {
    const parties = yield* PartyService
    const groups = yield* CustomerGroupService

    return {
      documentType: "billing.customer_invoice",
      configure: BillingCapabilities.printLayoutConfigure,
      read: BillingCapabilities.documentRead,
      legalEntityExists: (principal: Principal, tenantId: string, legalEntityId: string) =>
        parties
          .getLegalEntity({ principal, tenantId, legalEntityId })
          .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error))),
      partyExists: (principal: Principal, tenantId: string, partyId: string) =>
        parties
          .getDetail({ principal, tenantId, partyId })
          .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error))),
      customerGroupExists: (principal: Principal, tenantId: string, customerGroupId: string) =>
        groups
          .getGroup({ principal, tenantId, customerGroupId })
          .pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error))),
    }
  }),
)
