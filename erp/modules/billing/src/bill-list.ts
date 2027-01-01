import { type SQL, sql } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { billHolds, billSearchText, invoiceLines, invoices } from "../../../../db/schema/billing.ts"
import { CustomFieldService } from "../../../../framework/modules/custom-fields/mod.ts"
import { type ListFields, documentList } from "../../../../framework/modules/list-filters/mod.ts"
import { SUPPLIER_BILL } from "./bill-fields.ts"
import { BillListService, CreditNoteLists, InvoiceListService } from "./bill-list-contract.ts"
import { BillingCapabilities } from "./capabilities.ts"

/** The bill was held for this when it was posted, whether or not the hold has ended since. */
const isHeld = (reason: SQL) =>
  sql`exists (
    select from ${billHolds}
    where ${billHolds.tenantId} = ${invoices.tenantId}
      and ${billHolds.invoiceId} = ${invoices.id}
      and ${reason}
  )`

const amounts: ListFields = {
  total: { kind: "money", column: invoices.total },
  open_amount: { kind: "money", column: invoices.openAmount },
  payment: {
    kind: "choice",
    options: {
      open: sql`${invoices.openAmount} > 0`,
      settled: sql`${invoices.openAmount} = 0`,
    },
  },
}

/** What a bill can be filtered by. An index serves every field, or the fields that it is asked with. */
const billFields: ListFields = {
  supplier: { kind: "reference", target: "party.party", column: invoices.partyId },
  bill_date: { kind: "date", column: invoices.invoiceDate },
  due_date: { kind: "date", column: invoices.dueDate },
  ...amounts,
  held_for: {
    kind: "choice",
    nullable: true,
    beside: isHeld,
    options: {
      quantity: sql`${billHolds.quantityDifference} > 0`,
      price: sql`${billHolds.priceDifference} > 0`,
      lookalike: sql`${billHolds.similarInvoiceId} is not null`,
    },
  },
}

const invoiceFields: ListFields = {
  customer: { kind: "reference", target: "party.party", column: invoices.partyId },
  invoice_date: { kind: "date", column: invoices.invoiceDate },
  due_date: { kind: "date", nullable: true, column: invoices.dueDate },
  ...amounts,
}

const listed = {
  read: BillingCapabilities.documentRead,
  documents: {
    table: invoices,
    id: invoices.id,
    tenantId: invoices.tenantId,
    legalEntityId: invoices.legalEntityId,
  },
  order: { newest: invoices.invoiceDate },
  search: billSearchText(invoices),
  lines: {
    table: invoiceLines,
    tenantId: invoiceLines.tenantId,
    documentId: invoiceLines.invoiceId,
    id: invoiceLines.id,
    product: invoiceLines.productId,
    productTarget: "product.product",
    quantity: invoiceLines.quantity,
    description: invoiceLines.description,
    unitPrice: invoiceLines.unitPrice,
  },
}

const shown = {
  id: invoices.id,
  number: invoices.number,
  partyId: invoices.partyId,
  invoiceDate: invoices.invoiceDate,
  total: invoices.total,
  openAmount: invoices.openAmount,
}

export const BillListLive = Layer.effect(
  BillListService,
  Effect.gen(function* () {
    const customFields = yield* CustomFieldService

    return yield* documentList({
      ...listed,
      name: "billing.bill_list",
      // Written out, so that the partial indexes of the bills are used.
      only: sql`${invoices.kind} = 'supplier_bill'`,
      fields: billFields,
      ranked: { supplier: invoices.partyId },
      custom: {
        fields: (tenantId) => customFields.listFilters({ tenantId, documentType: SUPPLIER_BILL }),
        match: (question) =>
          customFields.matchDocuments({ ...question, documentType: SUPPLIER_BILL }),
      },
      page: (db, { where, orderBy, limit, position }) =>
        db
          .select({
            document: {
              ...shown,
              supplierReference: invoices.supplierReference,
              // Every supplier bill has one (BIL-BILL-8); the column also serves credit notes.
              dueDate: sql<string>`${invoices.dueDate}`,
            },
            position,
          })
          .from(invoices)
          .where(where)
          .orderBy(...orderBy)
          .limit(limit),
    })
  }),
)

export const InvoiceListLive = Layer.effect(
  InvoiceListService,
  documentList({
    ...listed,
    name: "billing.invoice_list",
    only: sql`${invoices.kind} = 'customer_invoice'`,
    fields: invoiceFields,
    ranked: { customer: invoices.partyId },
    page: (db, { where, orderBy, limit, position }) =>
      db
        .select({ document: { ...shown, dueDate: invoices.dueDate }, position })
        .from(invoices)
        .where(where)
        .orderBy(...orderBy)
        .limit(limit),
  }),
)

const creditNotes = (side: "customer" | "supplier") => {
  const party = { kind: "reference", target: "party.party", column: invoices.partyId } as const

  return documentList({
    ...listed,
    name: `billing.${side}_credit_note_list`,
    // Written out, so that the partial indexes of the credit notes are used.
    only:
      side === "customer"
        ? sql`${invoices.kind} = 'customer_credit_note'`
        : sql`${invoices.kind} = 'supplier_credit_note'`,
    fields: {
      [side]: party,
      credit_date: { kind: "date", column: invoices.invoiceDate },
      total: { kind: "money", column: invoices.total },
      open_amount: { kind: "money", column: invoices.openAmount },
      use: {
        kind: "choice",
        options: {
          rest: sql`${invoices.openAmount} > 0`,
          used: sql`${invoices.openAmount} = 0`,
        },
      },
      credited: {
        kind: "reference",
        target: side === "customer" ? "billing.customer_invoice" : "billing.supplier_bill",
        nullable: true,
        column: invoices.creditedInvoiceId,
      },
    },
    ranked: { [side]: invoices.partyId },
    page: (db, { where, orderBy, limit, position }) =>
      db
        .select({
          document: {
            ...shown,
            supplierReference: invoices.supplierReference,
            creditedInvoiceId: invoices.creditedInvoiceId,
          },
          position,
        })
        .from(invoices)
        .where(where)
        .orderBy(...orderBy)
        .limit(limit),
  })
}

export const CreditNoteListsLive = Layer.effect(
  CreditNoteLists,
  Effect.all({ customer: creditNotes("customer"), supplier: creditNotes("supplier") }),
)
