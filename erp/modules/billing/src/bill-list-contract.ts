import * as Context from "effect/Context"
import * as Schema from "effect/Schema"

import { CalendarDate, FinancialMajorAmount } from "../../../../framework/foundation/mod.ts"
import type { CustomFieldFilterTooBroad } from "../../../../framework/modules/custom-fields/mod.ts"
import { type DocumentList, listPage } from "../../../../framework/modules/list-filters/mod.ts"

const Uuid = Schema.String.check(Schema.isUUID())

const shared = {
  id: Uuid,
  number: Schema.String,
  partyId: Uuid,
  invoiceDate: CalendarDate,
  total: FinancialMajorAmount,
  openAmount: FinancialMajorAmount,
}

export const ListedBill = Schema.Struct({
  ...shared,
  supplierReference: Schema.NullOr(Schema.String),
  dueDate: CalendarDate,
})

export type ListedBill = Schema.Schema.Type<typeof ListedBill>

/** The newest bills first. */
export const BillPage = listPage(ListedBill.fields)

export const ListedInvoice = Schema.Struct({
  ...shared,
  /** Null on an invoice from before its terms were kept. */
  dueDate: Schema.NullOr(CalendarDate),
})

export type ListedInvoice = Schema.Schema.Type<typeof ListedInvoice>

/** The newest customer invoices first. */
export const InvoicePage = listPage(ListedInvoice.fields)

/** The supplier bills of a legal entity, filtered by the fields that Billing declares (BIL-LIST-1). */
export type BillListService = DocumentList<ListedBill, CustomFieldFilterTooBroad>

export const BillListService = Context.Service<BillListService>("tumaata/BillListService")

/** The customer invoices of a legal entity (BIL-LIST-5). */
export type InvoiceListService = DocumentList<ListedInvoice>

export const InvoiceListService = Context.Service<InvoiceListService>("tumaata/InvoiceListService")
