import * as Context from "effect/Context"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  FinancialMajorAmount,
  InstantString,
} from "../../../../framework/foundation/mod.ts"
import { type DocumentList, listPage } from "../../../../framework/modules/list-filters/mod.ts"
import { QuotationStatus, SalesOrderStatus } from "./contract.ts"

const Uuid = Schema.String.check(Schema.isUUID())

const shared = {
  id: Uuid,
  /** Null while it is a draft. */
  number: Schema.NullOr(Schema.String),
  customerId: Uuid,
  customerName: Schema.String,
  /** Before tax. */
  total: FinancialMajorAmount,
  /** Null when it is in the currency of the legal entity. */
  currency: Schema.NullOr(Schema.String),
  createdAt: InstantString,
}

export const ListedOrder = Schema.Struct({
  ...shared,
  status: SalesOrderStatus,
  confirmedAt: Schema.NullOr(InstantString),
})

export const OrderPage = listPage(ListedOrder.fields)

export const ListedQuotation = Schema.Struct({
  ...shared,
  status: QuotationStatus,
  validUntil: Schema.NullOr(CalendarDate),
})

export const QuotationPage = listPage(ListedQuotation.fields)

export const ListedDelivery = Schema.Struct({
  id: Uuid,
  number: Schema.String,
  customerId: Uuid,
  customerName: Schema.String,
  /** Null when it carries goods of several orders (SAL-DLV-3). */
  orderId: Schema.NullOr(Uuid),
  warehouseId: Uuid,
  deliveryDate: CalendarDate,
})

export const DeliveryPage = listPage(ListedDelivery.fields)

/** The documents of Sales in one legal entity, the newest first (SAL-LIST-1). */
export interface SalesLists {
  readonly orders: DocumentList<Schema.Schema.Type<typeof ListedOrder>>
  readonly quotations: DocumentList<Schema.Schema.Type<typeof ListedQuotation>>
  readonly deliveries: DocumentList<Schema.Schema.Type<typeof ListedDelivery>>
}

export const SalesLists = Context.Service<SalesLists>("tumaata/SalesLists")
