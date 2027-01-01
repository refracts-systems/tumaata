import * as Context from "effect/Context"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  FinancialMajorAmount,
  InstantString,
} from "../../../../framework/foundation/mod.ts"
import { type DocumentList, listPage } from "../../../../framework/modules/list-filters/mod.ts"
import { PurchaseOrderStatus } from "./contract.ts"

const Uuid = Schema.String.check(Schema.isUUID())

export const ListedPurchaseOrder = Schema.Struct({
  id: Uuid,
  /** Null while it is a draft, and on an order from before orders were numbered. */
  number: Schema.NullOr(Schema.String),
  supplierAccountId: Uuid,
  status: PurchaseOrderStatus,
  /** Before tax. */
  total: FinancialMajorAmount,
  createdAt: InstantString,
  confirmedAt: Schema.NullOr(InstantString),
})

export const PurchaseOrderPage = listPage(ListedPurchaseOrder.fields)

export const ListedReceipt = Schema.Struct({
  id: Uuid,
  /** Null on a receipt from before receipts were numbered. */
  number: Schema.NullOr(Schema.String),
  supplierAccountId: Uuid,
  /** Null when it covers several orders (PRC-VRCPT-2). */
  purchaseOrderId: Schema.NullOr(Uuid),
  warehouseId: Uuid,
  /** The day the goods came in, as whoever recorded it said. */
  receivedOn: Schema.NullOr(CalendarDate),
  recordedAt: InstantString,
})

export const ReceiptPage = listPage(ListedReceipt.fields)

export const ListedPurchaseReturn = Schema.Struct({
  id: Uuid,
  number: Schema.String,
  supplierAccountId: Uuid,
  purchaseOrderId: Uuid,
  purchaseOrderNumber: Schema.NullOr(Schema.String),
  warehouseId: Uuid,
  returnDate: CalendarDate,
})

export const PurchaseReturnPage = listPage(ListedPurchaseReturn.fields)

/** The documents of Procurement in one legal entity, the newest first (PRC-LIST-1, PRC-LIST-2). */
export interface PurchaseLists {
  readonly orders: DocumentList<Schema.Schema.Type<typeof ListedPurchaseOrder>>
  readonly receipts: DocumentList<Schema.Schema.Type<typeof ListedReceipt>>
  readonly returns: DocumentList<Schema.Schema.Type<typeof ListedPurchaseReturn>>
}

export const PurchaseLists = Context.Service<PurchaseLists>("tumaata/PurchaseLists")
