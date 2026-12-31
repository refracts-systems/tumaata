import { and, eq } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"

import { invoices } from "../../../../db/schema/billing.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import {
  type OwnerCustomFields,
  ownerCustomFieldsLayer,
} from "../../../../framework/modules/custom-fields/mod.ts"
import { BillingCapabilities } from "./capabilities.ts"
import { BillingDocumentNotFound } from "./errors.ts"

export const SUPPLIER_BILL = "billing.supplier_bill"

/** Custom fields on a supplier bill (BIL-LIST-3). They stand beside the posted bill and change nothing in it. */
export type BillFields = OwnerCustomFields<BillingDocumentNotFound>

export const BillFields = Context.Service<BillFields>("tumaata/BillFields")

export const BillFieldsLive = ownerCustomFieldsLayer(
  BillFields,
  Effect.gen(function* () {
    const database = yield* Database

    return {
      documentType: SUPPLIER_BILL,
      configure: BillingCapabilities.customFieldConfigure,
      read: BillingCapabilities.documentRead,
      write: BillingCapabilities.supplierBillCreate,
      scopeOf: (tenantId: string, invoiceId: string) =>
        database
          .query(
            (db) =>
              db
                .select({ legalEntityId: invoices.legalEntityId })
                .from(invoices)
                .where(
                  and(
                    eq(invoices.tenantId, tenantId),
                    eq(invoices.id, invoiceId),
                    eq(invoices.kind, "supplier_bill"),
                  ),
                )
                .limit(1),
            "billing.supplier_bill.scope",
          )
          .pipe(
            Effect.flatMap(([bill]) =>
              bill === undefined
                ? Effect.fail(new BillingDocumentNotFound({ tenantId, invoiceId }))
                : Effect.succeed(bill),
            ),
          ),
    }
  }),
)
