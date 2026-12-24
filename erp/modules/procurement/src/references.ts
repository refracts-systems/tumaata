import { and, eq, inArray, type SQL } from "drizzle-orm"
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
  reachingCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { ProcurementCapabilities } from "./capabilities.ts"
import { type DocumentFacts, FindReferencesInput } from "./documents-contract.ts"

const dayOf = (instant: Date | null): string | null => instant?.toISOString().slice(0, 10) ?? null

type Asked = {
  readonly tenantId: string
  readonly ids: ReadonlyArray<string>
  /** Limits the orders to the legal entities the caller may read (ADR-0187). */
  readonly ofReach: SQL | undefined
}

/** Reads what a list shows of purchase orders, receipts, or returns it links to, by id. */
export const makeFindReferences = Effect.gen(function* () {
  const database = yield* Database
  const reaching = reachingCommand(yield* AuthorizationService)

  const supplierOfOrder = and(
    eq(supplierAccounts.tenantId, purchaseOrders.tenantId),
    eq(supplierAccounts.id, purchaseOrders.supplierAccountId),
  )

  // A receipt or a return belongs to the legal entity and supplier of its purchase order.
  const ofOrder = {
    legalEntityId: purchaseOrders.legalEntityId,
    supplierRelationshipId: supplierAccounts.supplierRelationshipId,
  }

  const orderFacts = ({ tenantId, ids, ofReach }: Asked) =>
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
          .where(
            and(
              eq(purchaseOrders.tenantId, tenantId),
              inArray(purchaseOrders.id, [...ids]),
              ofReach,
            ),
          ),
      "procurement.purchase_order.references",
    )

  const receiptFacts = ({ tenantId, ids, ofReach }: Asked) =>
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
            and(
              eq(purchaseReceipts.tenantId, tenantId),
              inArray(purchaseReceipts.id, [...ids]),
              ofReach,
            ),
          ),
      "procurement.receipt.references",
    )

  const returnFacts = ({ tenantId, ids, ofReach }: Asked) =>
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
            and(
              eq(purchaseReturns.tenantId, tenantId),
              inArray(purchaseReturns.id, [...ids]),
              ofReach,
            ),
          ),
      "procurement.return.references",
    )

  return Effect.fn("PurchaseDocumentService.findReferences")(function* (
    input: Schema.Codec.Encoded<typeof FindReferencesInput>,
  ) {
    const { decoded, within } = yield* reaching(
      FindReferencesInput,
      ProcurementCapabilities.purchaseOrderRead,
    )(input)

    if (decoded.ids.length === 0) return []

    const asked = { ...decoded, ofReach: within(purchaseOrders.legalEntityId) }

    switch (decoded.type) {
      case "procurement.purchase_order":
        return (yield* orderFacts(asked)).map(({ at, ...row }): DocumentFacts => ({
          ...row,
          date: dayOf(at),
        }))
      case "procurement.receipt":
        return (yield* receiptFacts(asked)).map(({ at, ...row }): DocumentFacts => ({
          ...row,
          state: "received",
          amount: null,
          date: dayOf(at),
        }))
      case "procurement.return":
        return (yield* returnFacts(asked)).map((row): DocumentFacts => ({
          ...row,
          state: "returned",
          amount: null,
        }))
    }
  })
})
