import * as Context from "effect/Context"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  FinancialMajorAmount,
  InstantString,
} from "../../../../framework/foundation/mod.ts"
import type { CustomFieldFilterTooBroad } from "../../../../framework/modules/custom-fields/mod.ts"
import { type DocumentList, listPage } from "../../../../framework/modules/list-filters/mod.ts"
import { PartyBalance } from "../../party/mod.ts"
import { QuotationStatus, SalesOrderStatus } from "./contract.ts"
import { ReturnOrigin, ReturnStatus } from "./returns-contract.ts"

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

export const ListedReturn = Schema.Struct({
  id: Uuid,
  number: Schema.String,
  customerId: Uuid,
  customerName: Schema.String,
  orderId: Uuid,
  deliveryId: Uuid,
  origin: ReturnOrigin,
  status: ReturnStatus,
  requestedOn: CalendarDate,
  acceptedOn: Schema.NullOr(CalendarDate),
})

export const ReturnPage = listPage(ListedReturn.fields)

export const ListedCustomer = Schema.Struct({
  id: Uuid,
  name: Schema.String,
  email: Schema.String,
  partyId: Schema.NullOr(Uuid),
  customerGroupId: Schema.NullOr(Uuid),
  customerGroupName: Schema.NullOr(Schema.String),
  priceListId: Schema.NullOr(Uuid),
  /** Null without a limit. */
  creditLimit: Schema.NullOr(FinancialMajorAmount),
  /** Null for a reader who may not read the invoices. */
  balance: Schema.NullOr(PartyBalance),
})

export const CustomerPage = listPage(ListedCustomer.fields)

/** The documents of Sales in one legal entity, the newest first, and its customers by name (SAL-LIST-1..3). */
export interface SalesLists {
  readonly orders: DocumentList<Schema.Schema.Type<typeof ListedOrder>>
  readonly quotations: DocumentList<Schema.Schema.Type<typeof ListedQuotation>>
  readonly deliveries: DocumentList<Schema.Schema.Type<typeof ListedDelivery>>
  readonly returns: DocumentList<Schema.Schema.Type<typeof ListedReturn>>
  readonly customers: DocumentList<
    Schema.Schema.Type<typeof ListedCustomer>,
    CustomFieldFilterTooBroad
  >
}

export const SalesLists = Context.Service<SalesLists>("tumaata/SalesLists")
