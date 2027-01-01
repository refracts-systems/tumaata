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

export const ListedCreditNote = Schema.Struct({
  ...shared,
  /** What no invoice or refund has used yet is in `openAmount`. */
  supplierReference: Schema.NullOr(Schema.String),
  /** The document it corrects; null on one of the previous system. */
  creditedInvoiceId: Schema.NullOr(Uuid),
})

/** The newest credit notes first. */
export const CreditNotePage = listPage(ListedCreditNote.fields)

type CreditNoteList = DocumentList<Schema.Schema.Type<typeof ListedCreditNote>>

/** The credit notes of a legal entity, given to customers and got from suppliers (BIL-LIST-6). */
export interface CreditNoteLists {
  readonly customer: CreditNoteList
  readonly supplier: CreditNoteList
}

export const CreditNoteLists = Context.Service<CreditNoteLists>("tumaata/CreditNoteLists")

/** The supplier bills of a legal entity, filtered by the fields that Billing declares (BIL-LIST-1). */
export type BillListService = DocumentList<ListedBill, CustomFieldFilterTooBroad>

export const BillListService = Context.Service<BillListService>("tumaata/BillListService")

/** The customer invoices of a legal entity (BIL-LIST-5). */
export type InvoiceListService = DocumentList<ListedInvoice>

export const InvoiceListService = Context.Service<InvoiceListService>("tumaata/InvoiceListService")
