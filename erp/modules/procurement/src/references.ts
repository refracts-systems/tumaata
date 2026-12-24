import { and, eq, inArray } from "drizzle-orm"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import {
  purchaseOrders,
  purchaseReceipts,
  purchaseReturns,
  supplierAccounts,
} from "../../../../db/schema/procurement.ts"
import { Database } from "../../../../framework/foundation/mod.ts"
import {
  AuthorizationService,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { ProcurementCapabilities } from "./capabilities.ts"
import { type DocumentFacts, FindReferencesInput } from "./documents-contract.ts"

const dayOf = (instant: Date | null): string | null => instant?.toISOString().slice(0, 10) ?? null

/** Reads what a list shows of purchase orders, receipts, or returns it links to, by id. */
export const makeFindReferences = Effect.gen(function* () {
  const database = yield* Database
  const authorized = scopedCommand(yield* AuthorizationService)

  const supplierOfOrder = and(
    eq(supplierAccounts.tenantId, purchaseOrders.tenantId),
    eq(supplierAccounts.id, purchaseOrders.supplierAccountId),
  )

  // A receipt or a return belongs to the legal entity and supplier of its purchase order.
  const ofOrder = {
    legalEntityId: purchaseOrders.legalEntityId,
    supplierRelationshipId: supplierAccounts.supplierRelationshipId,
  }

  const orderFacts = (tenantId: string, ids: ReadonlyArray<string>) =>
    database.query(
      (db) =>
        db
          .select({
            ...ofOrder,
            id: purchaseOrders.id,
            number: purchaseOrders.number,
            state: purchaseOrders.status,
            amount: purchaseOrders.total,
            at: purchaseOrders.confirmedAt,
          })
          .from(purchaseOrders)
          .innerJoin(supplierAccounts, supplierOfOrder)
          .where(and(eq(purchaseOrders.tenantId, tenantId), inArray(purchaseOrders.id, [...ids]))),
      "procurement.purchase_order.references",
    )

  const receiptFacts = (tenantId: string, ids: ReadonlyArray<string>) =>
    database.query(
      (db) =>
        db
          .select({
            ...ofOrder,
            id: purchaseReceipts.id,
            number: purchaseReceipts.number,
            at: purchaseReceipts.receivedAt,
          })
          .from(purchaseReceipts)
          .innerJoin(
            purchaseOrders,
            and(
              eq(purchaseOrders.tenantId, purchaseReceipts.tenantId),
              eq(purchaseOrders.id, purchaseReceipts.purchaseOrderId),
            ),
          )
          .innerJoin(supplierAccounts, supplierOfOrder)
          .where(
            and(eq(purchaseReceipts.tenantId, tenantId), inArray(purchaseReceipts.id, [...ids])),
          ),
      "procurement.receipt.references",
    )

  const returnFacts = (tenantId: string, ids: ReadonlyArray<string>) =>
    database.query(
      (db) =>
        db
          .select({
            ...ofOrder,
            id: purchaseReturns.id,
            number: purchaseReturns.number,
            date: purchaseReturns.returnDate,
          })
          .from(purchaseReturns)
          .innerJoin(
            purchaseOrders,
            and(
              eq(purchaseOrders.tenantId, purchaseReturns.tenantId),
              eq(purchaseOrders.id, purchaseReturns.purchaseOrderId),
            ),
          )
          .innerJoin(supplierAccounts, supplierOfOrder)
          .where(
            and(eq(purchaseReturns.tenantId, tenantId), inArray(purchaseReturns.id, [...ids])),
          ),
      "procurement.return.references",
    )

  return Effect.fn("PurchaseDocumentService.findReferences")(function* (
    input: Schema.Codec.Encoded<typeof FindReferencesInput>,
  ) {
    const decoded = yield* authorized(
      FindReferencesInput,
      ProcurementCapabilities.purchaseOrderRead,
    )(input)

    const { tenantId, ids } = decoded

    if (ids.length === 0) return []

    switch (decoded.type) {
      case "procurement.purchase_order":
        return (yield* orderFacts(tenantId, ids)).map(({ at, ...row }): DocumentFacts => ({
          ...row,
          date: dayOf(at),
        }))
      case "procurement.receipt":
        return (yield* receiptFacts(tenantId, ids)).map(({ at, ...row }): DocumentFacts => ({
          ...row,
          state: "received",
          amount: null,
          date: dayOf(at),
        }))
      case "procurement.return":
        return (yield* returnFacts(tenantId, ids)).map((row): DocumentFacts => ({
          ...row,
          state: "returned",
          amount: null,
        }))
    }
  })
})
