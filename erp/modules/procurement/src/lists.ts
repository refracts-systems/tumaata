import { and, eq, type SQL, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { numberText } from "../../../../db/schema/common.ts"
import {
  purchaseOrderLines,
  purchaseOrders,
  purchaseReceiptLines,
  purchaseReceipts,
  purchaseReturnLines,
  purchaseReturns,
  supplierAccounts,
} from "../../../../db/schema/procurement.ts"
import { documentList } from "../../../../framework/modules/list-filters/mod.ts"
import { ProcurementCapabilities } from "./capabilities.ts"
import { PurchaseLists } from "./lists-contract.ts"

const supplier = { kind: "reference", target: "procurement.supplier_account" } as const
const productTarget = "product.product"

const ordersList = documentList({
  name: "procurement.purchase_order_list",
  read: ProcurementCapabilities.purchaseOrderRead,
  documents: {
    table: purchaseOrders,
    id: purchaseOrders.id,
    tenantId: purchaseOrders.tenantId,
    legalEntityId: purchaseOrders.legalEntityId,
  },
  order: { newest: purchaseOrders.createdAt, instant: true },
  search: numberText(purchaseOrders),
  fields: {
    supplier: { ...supplier, column: purchaseOrders.supplierAccountId },
    status: {
      kind: "choice",
      options: {
        draft: sql`${purchaseOrders.status} = 'draft'`,
        confirmed: sql`${purchaseOrders.status} = 'confirmed'`,
        cancelled: sql`${purchaseOrders.status} = 'cancelled'`,
      },
    },
    created: { kind: "date", column: purchaseOrders.createdAt, instant: true },
    confirmed: { kind: "date", nullable: true, column: purchaseOrders.confirmedAt, instant: true },
    // Every order is in the currency of its legal entity (PRC-CUR-1).
    total: { kind: "money", column: purchaseOrders.total },
  },
  ranked: { supplier: purchaseOrders.supplierAccountId },
  lines: {
    table: purchaseOrderLines,
    tenantId: purchaseOrderLines.tenantId,
    documentId: purchaseOrderLines.purchaseOrderId,
    id: purchaseOrderLines.id,
    product: purchaseOrderLines.itemId,
    productTarget,
    quantity: purchaseOrderLines.quantity,
    description: purchaseOrderLines.description,
    unitPrice: purchaseOrderLines.unitPrice,
  },
  page: async (db, { where, orderBy, limit, position }) => {
    const rows = await db
      .select({
        document: {
          id: purchaseOrders.id,
          number: purchaseOrders.number,
          supplierAccountId: purchaseOrders.supplierAccountId,
          status: purchaseOrders.status,
          total: purchaseOrders.total,
          createdAt: purchaseOrders.createdAt,
          confirmedAt: purchaseOrders.confirmedAt,
        },
        position,
      })
      .from(purchaseOrders)
      .where(where)
      .orderBy(...orderBy)
      .limit(limit)

    return rows.map(({ document, position: at }) => ({
      position: at,
      document: {
        ...document,
        createdAt: document.createdAt.toISOString(),
        confirmedAt: document.confirmedAt?.toISOString() ?? null,
      },
    }))
  },
})

const ordersOfReceipt = sql`${purchaseReceiptLines}
    inner join ${purchaseOrders} on ${purchaseOrders.tenantId} = ${purchaseReceiptLines.tenantId}
      and ${purchaseOrders.id} = ${purchaseReceiptLines.purchaseOrderId}
    where ${purchaseReceiptLines.tenantId} = ${purchaseReceipts.tenantId}
      and ${purchaseReceiptLines.receiptId} = ${purchaseReceipts.id}`

/** The orders of a receipt are those of its lines, and all of them are of one supplier (PRC-VRCPT-2). */
const fromSupplier = (reference: SQL) =>
  sql`exists (select from ${ordersOfReceipt} and ${reference})`

const receiptsList = documentList({
  name: "procurement.receipt_list",
  read: ProcurementCapabilities.purchaseOrderRead,
  documents: {
    table: purchaseReceipts,
    id: purchaseReceipts.id,
    tenantId: purchaseReceipts.tenantId,
    legalEntityId: purchaseReceipts.legalEntityId,
  },
  order: { newest: purchaseReceipts.receivedAt, instant: true },
  search: numberText(purchaseReceipts),
  fields: {
    supplier: { ...supplier, column: purchaseOrders.supplierAccountId, beside: fromSupplier },
    warehouse: {
      kind: "reference",
      target: "inventory.warehouse",
      column: purchaseReceipts.warehouseId,
    },
    received_on: { kind: "date", nullable: true, column: purchaseReceipts.receivedOn },
  },
  ranked: { warehouse: purchaseReceipts.warehouseId },
  lines: {
    table: purchaseReceiptLines,
    tenantId: purchaseReceiptLines.tenantId,
    documentId: purchaseReceiptLines.receiptId,
    id: purchaseReceiptLines.id,
    product: purchaseReceiptLines.itemId,
    productTarget,
    quantity: purchaseReceiptLines.quantity,
  },
  page: async (db, { where, orderBy, limit, position }) => {
    const rows = await db
      .select({
        document: {
          id: purchaseReceipts.id,
          number: purchaseReceipts.number,
          supplierAccountId: sql<string>`(
          select ${purchaseOrders.supplierAccountId} from ${ordersOfReceipt} limit 1
        )`,
          purchaseOrderId: purchaseReceipts.purchaseOrderId,
          warehouseId: purchaseReceipts.warehouseId,
          receivedOn: purchaseReceipts.receivedOn,
          recordedAt: purchaseReceipts.receivedAt,
        },
        position,
      })
      .from(purchaseReceipts)
      .where(where)
      .orderBy(...orderBy)
      .limit(limit)

    return rows.map(({ document, position: at }) => ({
      position: at,
      document: { ...document, recordedAt: document.recordedAt.toISOString() },
    }))
  },
})

/** The order of a return, which has its supplier and its legal entity. */
const orderOfReturn = (holds: SQL) =>
  sql`exists (
    select from ${purchaseOrders}
    inner join ${supplierAccounts} on ${supplierAccounts.tenantId} = ${purchaseOrders.tenantId}
      and ${supplierAccounts.id} = ${purchaseOrders.supplierAccountId}
    where ${purchaseOrders.tenantId} = ${purchaseReturns.tenantId}
      and ${purchaseOrders.id} = ${purchaseReturns.purchaseOrderId}
      and ${holds}
  )`

const returnsList = documentList({
  name: "procurement.return_list",
  read: ProcurementCapabilities.purchaseOrderRead,
  documents: {
    table: purchaseReturns,
    id: purchaseReturns.id,
    tenantId: purchaseReturns.tenantId,
  },
  // An order confirmed before it recorded a legal entity belongs to that of its supplier.
  only: ({ legalEntityId }) =>
    orderOfReturn(
      sql`coalesce(${purchaseOrders.legalEntityId}, ${supplierAccounts.legalEntityId}) = ${legalEntityId}`,
    ),
  order: { newest: purchaseReturns.returnDate },
  search: numberText(purchaseReturns),
  fields: {
    supplier: { ...supplier, column: purchaseOrders.supplierAccountId, beside: orderOfReturn },
    order: {
      kind: "reference",
      target: "procurement.purchase_order",
      column: purchaseReturns.purchaseOrderId,
    },
    warehouse: {
      kind: "reference",
      target: "inventory.warehouse",
      column: purchaseReturns.warehouseId,
    },
    return_date: { kind: "date", column: purchaseReturns.returnDate },
  },
  ranked: { warehouse: purchaseReturns.warehouseId },
  lines: {
    table: purchaseReturnLines,
    beside: {
      table: purchaseOrderLines,
      on: sql`${purchaseOrderLines.tenantId} = ${purchaseReturnLines.tenantId} and ${purchaseOrderLines.id} = ${purchaseReturnLines.purchaseOrderLineId}`,
    },
    tenantId: purchaseReturnLines.tenantId,
    documentId: purchaseReturnLines.returnId,
    id: purchaseReturnLines.id,
    product: purchaseOrderLines.itemId,
    productTarget,
    quantity: purchaseReturnLines.quantity,
    description: purchaseOrderLines.description,
  },
  page: (db, { where, orderBy, limit, position }) =>
    db
      .select({
        document: {
          id: purchaseReturns.id,
          number: purchaseReturns.number,
          supplierAccountId: purchaseOrders.supplierAccountId,
          purchaseOrderId: purchaseReturns.purchaseOrderId,
          purchaseOrderNumber: purchaseOrders.number,
          warehouseId: purchaseReturns.warehouseId,
          returnDate: purchaseReturns.returnDate,
        },
        position,
      })
      .from(purchaseReturns)
      .innerJoin(
        purchaseOrders,
        and(
          eq(purchaseOrders.tenantId, purchaseReturns.tenantId),
          eq(purchaseOrders.id, purchaseReturns.purchaseOrderId),
        ),
      )
      .where(where)
      .orderBy(...orderBy)
      .limit(limit),
})

export const PurchaseListsLive = Layer.effect(
  PurchaseLists,
  Effect.all({ orders: ordersList, receipts: receiptsList, returns: returnsList }),
)
