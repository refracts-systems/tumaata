import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { PrintedForm } from "../../../../framework/modules/document-templates/mod.ts"
import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  Uuid,
  PositiveQuantity,
  SignedAmount,
  DottedName,
  TrimmedText,
} from "../../../../framework/foundation/mod.ts"
import {
  type ApprovalLegalEntityMismatch,
  type ApprovalRateMissing,
  ApprovalRequest,
  ApprovalStatus,
  type ApprovalSubject,
} from "../../../../framework/modules/approvals/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  RuleChangeNote,
} from "../../../../framework/modules/authorization/mod.ts"
import type { EventIdempotencyConflict } from "../../../../framework/modules/messaging/mod.ts"
import {
  type PrintLayoutNotFound,
  type PrintLayoutRefused,
  PrintLayoutVersion,
} from "../../../../framework/modules/print-layouts/mod.ts"
import type { DocumentCurrencyMismatch, PostEntryFailure } from "../../accounting/mod.ts"
import type { ProductNotFound } from "../../product/mod.ts"
import type {
  CustomerLegalEntityRequired,
  ReturnNotFound,
  SalesOrderInvalidState,
  SalesOrderNotFound,
} from "../../sales/mod.ts"
import {
  DocumentBillingAddress,
  type PartyNotFound,
  type PartyRelationshipNotFound,
} from "../../party/mod.ts"
import type { PurchaseOrderInvalidState, PurchaseOrderNotFound } from "../../procurement/mod.ts"
import type { TaxCodeNotFound } from "../../tax/mod.ts"
import type * as BillingErrors from "./errors.ts"
import { LookalikeAction, LookalikeKind } from "./lookalikes.ts"

const Quantity = PositiveQuantity
const SourceType = DottedName
const ScopedInput = { principal: Principal, tenantId: Uuid }

export const InvoiceKind = Schema.Literals([
  "customer_invoice",
  "customer_credit_note",
  "supplier_bill",
  "supplier_credit_note",
])

export type InvoiceKind = Schema.Schema.Type<typeof InvoiceKind>

/** Receivable documents raise what customers owe; payable documents what is owed to suppliers. */
export const BillingSide = Schema.Literals(["receivable", "payable"])

export type BillingSide = Schema.Schema.Type<typeof BillingSide>

export const sideOf = (kind: InvoiceKind): BillingSide =>
  kind === "customer_invoice" || kind === "customer_credit_note" ? "receivable" : "payable"

export const isCreditNote = (kind: InvoiceKind) =>
  kind === "customer_credit_note" || kind === "supplier_credit_note"

export const BillingDocumentLine = Schema.Struct({
  id: Uuid,
  productId: Schema.NullOr(Uuid),
  description: Schema.String,
  quantity: Quantity,
  unitPrice: FinancialMajorAmount,
  netAmount: FinancialMajorAmount,
  taxCodeId: Schema.NullOr(Uuid),
  taxAmount: FinancialMajorAmount,
  sourceLineId: Schema.NullOr(Uuid),
  /** Value cleared from goods received not invoiced; zero outside supplier documents. */
  matchedValue: FinancialMajorAmount,
  /** On a document that joins several orders: what this line charges (BIL-MONTH-1, BIL-BILL-7). */
  orderId: Schema.optionalKey(Uuid),
  deliveryId: Schema.optionalKey(Uuid),
})

export const BillingDocument = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  legalEntityId: Uuid,
  kind: InvoiceKind,
  partyId: Uuid,
  number: Schema.String,
  invoiceDate: CalendarDate,
  /** Until when the supplier is paid (BIL-BILL-8). */
  dueDate: Schema.optionalKey(CalendarDate),
  subtotal: FinancialMajorAmount,
  taxTotal: FinancialMajorAmount,
  total: FinancialMajorAmount,
  openAmount: FinancialMajorAmount,
  sourceType: Schema.NullOr(SourceType),
  sourceId: Schema.NullOr(Uuid),
  creditedInvoiceId: Schema.NullOr(Uuid),
  supplierReference: Schema.NullOr(Schema.String),
  /** The cutover date of a document from the previous system; such a document has no lines. */
  openedOn: Schema.optionalKey(CalendarDate),
  journalEntryId: Uuid,
  lines: Schema.Array(BillingDocumentLine),
})

export type BillingDocument = Schema.Schema.Type<typeof BillingDocument>

/** An open document; credit notes carry a negative open amount. */
export const OpenItem = Schema.Struct({
  invoiceId: Uuid,
  kind: InvoiceKind,
  number: Schema.String,
  partyId: Uuid,
  invoiceDate: CalendarDate,
  dueDate: Schema.optionalKey(CalendarDate),
  total: FinancialMajorAmount,
  openAmount: SignedAmount,
})

export type OpenItem = Schema.Schema.Type<typeof OpenItem>

export const InvoiceSalesOrderInput = Schema.Struct({
  ...ScopedInput,
  orderId: Uuid,
  invoiceDate: CalendarDate,
  /** Client-chosen id that makes a retried command return the posted invoice. */
  invoiceId: Schema.optionalKey(Uuid),
})

const Fingerprint = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))

const CombinedInvoiceFields = {
  legalEntityId: Uuid,
  /** Only what could be invoiced on or before this day. */
  through: CalendarDate,
  /** Deliveries that somebody keeps off this invoice; the next proposal has them again. */
  excludeDeliveryIds: Schema.optionalKey(Schema.Array(Uuid).check(Schema.isMaxLength(500))),
}

export const ProposeCombinedInvoicesInput = Schema.Struct({
  ...ScopedInput,
  ...CombinedInvoiceFields,
  /** This customer, whatever its cadence; every customer with one invoice a month when omitted. */
  customerId: Schema.optionalKey(Uuid),
})

export const CombinedInvoiceLine = Schema.Struct({
  orderId: Uuid,
  orderNumber: Schema.NullOr(Schema.String),
  orderLineId: Uuid,
  deliveryId: Uuid,
  deliveryNumber: Schema.String,
  productId: Uuid,
  quantity: Quantity,
  unitPrice: FinancialMajorAmount,
  taxCodeId: Schema.NullOr(Uuid),
  description: Schema.NullOr(Schema.String),
})

/** An invoice that could be posted now; it is computed again each time and stored nowhere. */
export const CombinedInvoiceProposal = Schema.Struct({
  customerId: Uuid,
  partyId: Uuid,
  currency: Schema.String,
  /** Days until it is due. Orders on other terms or in another currency get their own invoice. */
  netDays: Schema.Int,
  /** Before tax. */
  subtotal: FinancialMajorAmount,
  lines: Schema.Array(CombinedInvoiceLine),
  /** Names exactly these lines; posting refuses when they are no longer what is due. */
  fingerprint: Fingerprint,
})

export type CombinedInvoiceProposal = Schema.Schema.Type<typeof CombinedInvoiceProposal>

export const CombinedInvoiceProposals = Schema.Struct({
  proposals: Schema.Array(CombinedInvoiceProposal),
  leftOut: Schema.Array(
    Schema.Struct({
      customerId: Uuid,
      orderId: Uuid,
      orderLineId: Uuid,
      deliveryId: Uuid,
      deliveryNumber: Schema.String,
      quantity: Schema.String,
      reason: Schema.Literals(["after_cutoff", "not_proven", "excluded", "facts_missing"]),
    }),
  ),
})

export type CombinedInvoiceProposals = Schema.Schema.Type<typeof CombinedInvoiceProposals>

export const PostCombinedInvoiceInput = Schema.Struct({
  ...ScopedInput,
  ...CombinedInvoiceFields,
  customerId: Uuid,
  fingerprint: Fingerprint,
  invoiceDate: CalendarDate,
  /** Client-chosen id that makes a retried command return the posted invoice. */
  invoiceId: Schema.optionalKey(Uuid),
}).check(
  Schema.makeFilter(({ invoiceDate, through }) => invoiceDate >= through, {
    expected: "an invoice date on or after the last day it covers",
  }),
)

const SupplierBillFields = {
  billDate: CalendarDate,
  /** What the paper says; left out, the payment terms of the supplier give it (BIL-BILL-8). */
  dueDate: Schema.optionalKey(CalendarDate),
  supplierReference: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(128)),
}

const BilledOrderFields = {
  purchaseOrderId: Uuid,
  lines: Schema.Array(
    Schema.Struct({
      purchaseOrderLineId: Uuid,
      quantity: Quantity,
      unitPrice: FinancialMajorAmount,
    }),
  ).check(Schema.isMinLength(1)),
}

/** A supplier bill matched against a purchase order and its receipts (three-way match). */
export const BillPurchaseOrderInput = Schema.Struct({
  ...ScopedInput,
  /** Client-chosen id; an approved variance request is keyed by it. */
  billId: Schema.optionalKey(Uuid),
  ...SupplierBillFields,
  ...BilledOrderFields,
})

/** One supplier bill that asks for lines of several purchase orders of that supplier (BIL-BILL-7). */
export const BillPurchaseOrdersInput = Schema.Struct({
  ...ScopedInput,
  /** Client-chosen id; an approved variance request is keyed by it. */
  billId: Schema.optionalKey(Uuid),
  ...SupplierBillFields,
  orders: Schema.Array(Schema.Struct(BilledOrderFields)).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(50),
    Schema.makeFilter(
      (orders) =>
        new Set(orders.map(({ purchaseOrderId }) => purchaseOrderId)).size === orders.length,
      { expected: "each purchase order once" },
    ),
  ),
})

/** Approval subject for paying a bill that differs from its order or looks like another (BIL-BILL-2). */
export const BillVarianceSubject = "billing.supplier_bill_variance"

export const RequestBillVarianceInput = Schema.Struct({
  ...ScopedInput,
  /** A posted bill whose payment is held. */
  billId: Uuid,
  /** Why it should be paid as it is, for the approver. */
  reason: TrimmedText(300),
})

/** What the approver answers for, and the request that counts; no request when nothing holds the bill. */
export const BillVarianceRequest = Schema.Struct({
  billId: Uuid,
  amount: FinancialMajorAmount,
  approval: Schema.NullOr(ApprovalRequest),
})

export type BillVarianceRequest = Schema.Schema.Type<typeof BillVarianceRequest>

/** Where the value goes of goods that never came: the supplier owes it, or it is lost (ADR-0263). */
export const MissingGoodsOutcome = Schema.Literals(["claim", "loss"])

export type MissingGoodsOutcome = Schema.Schema.Type<typeof MissingGoodsOutcome>

/**
 * What happens to the input tax of units that never came (ADR-0265): a person looks at it, it stays deducted, it
 * waits for the supplier to change its document, or it is lost with the goods.
 */
export const InputTaxOutcome = Schema.Literals(["review", "stays", "awaits_document", "lost"])

export type InputTaxOutcome = Schema.Schema.Type<typeof InputTaxOutcome>

export const MissingGoodsSubject = {
  subjectType: "billing.missing_goods",
  measures: [{ name: "outcome", kind: "choice", choices: MissingGoodsOutcome.literals }],
} as const satisfies ApprovalSubject

/** Units of an order line that a supplier billed, that are not here, and that nobody decided about. */
export const MissingGoods = Schema.Struct({
  purchaseOrderId: Uuid,
  purchaseOrderLineId: Uuid,
  partyId: Uuid,
  productId: Schema.NullOr(Uuid),
  description: Schema.String,
  /** What the bills charged, less credit notes. */
  billed: Schema.String,
  /** What came, less what went back. */
  here: Schema.String,
  missing: Quantity,
  unitPrice: FinancialMajorAmount,
  /** The missing units at the price of the order, as goods received not invoiced holds them. */
  value: FinancialMajorAmount,
  /** Input tax that the bills declared on the missing units. */
  inputTax: FinancialMajorAmount,
  /** What happens to that tax with each outcome; `review` as soon as one of the tax codes says so. */
  inputTaxOutcomes: Schema.Struct({ claim: InputTaxOutcome, loss: InputTaxOutcome }),
  /** The day of the oldest bill whose units are not here. */
  since: CalendarDate,
  bills: Schema.Array(
    Schema.Struct({
      invoiceId: Uuid,
      number: Schema.String,
      supplierReference: Schema.NullOr(Schema.String),
      /** What is still to be paid; a credit note is the first remedy while it is not zero. */
      openAmount: FinancialMajorAmount,
    }),
  ),
})

export type MissingGoods = Schema.Schema.Type<typeof MissingGoods>

export const MissingGoodsClearing = Schema.Struct({
  id: Uuid,
  legalEntityId: Uuid,
  purchaseOrderId: Uuid,
  partyId: Uuid,
  outcome: MissingGoodsOutcome,
  reason: Schema.String,
  value: FinancialMajorAmount,
  /** Input tax of the units. */
  inputTax: FinancialMajorAmount,
  /** The part of it that is lost with the goods, and is posted with them. */
  lostTax: FinancialMajorAmount,
  requestedBy: Schema.String,
  /** Null until it is approved and posted. */
  postingDate: Schema.NullOr(CalendarDate),
  lines: Schema.Array(
    Schema.Struct({
      purchaseOrderLineId: Uuid,
      quantity: Quantity,
      unitPrice: FinancialMajorAmount,
      /** Units it still explains: not those that came, were credited, or were taken back. */
      left: Schema.String,
    }),
  ),
  /** The bills of the units, and what happens to the input tax of each: the tax return of its day is concerned. */
  bills: Schema.Array(
    Schema.Struct({
      invoiceId: Uuid,
      number: Schema.String,
      supplierReference: Schema.NullOr(Schema.String),
      billDate: CalendarDate,
      purchaseOrderLineId: Uuid,
      quantity: Quantity,
      left: Schema.String,
      inputTax: FinancialMajorAmount,
      inputTaxOutcome: InputTaxOutcome,
    }),
  ),
  approval: Schema.NullOr(Schema.Struct({ requestId: Uuid, status: ApprovalStatus })),
})

export type MissingGoodsClearing = Schema.Schema.Type<typeof MissingGoodsClearing>

export const MissingGoodsInput = Schema.Struct({ ...ScopedInput, legalEntityId: Uuid })

export const MissingGoodsClearingInput = Schema.Struct({ ...ScopedInput, clearingId: Uuid })

export const RequestMissingGoodsInput = Schema.Struct({
  ...MissingGoodsClearingInput.fields,
  purchaseOrderId: Uuid,
  outcome: MissingGoodsOutcome,
  /** Why, for the approver and for whoever reads the books later. */
  reason: TrimmedText(300),
  lines: Schema.Array(Schema.Struct({ purchaseOrderLineId: Uuid, quantity: Quantity }))
    .check(Schema.isMinLength(1))
    .check(
      Schema.makeFilter(
        (lines) => new Set(lines.map((line) => line.purchaseOrderLineId)).size === lines.length,
        { expected: "each order line once" },
      ),
    ),
})

export const ClearMissingGoodsInput = Schema.Struct({
  ...MissingGoodsClearingInput.fields,
  postingDate: CalendarDate,
})

export const TakeBackMissingGoodsInput = Schema.Struct({
  ...ClearMissingGoodsInput.fields,
  reason: RequestMissingGoodsInput.fields.reason,
})

/** How far a bill may differ before its payment waits: the smaller of the two counts. */
export const BillTolerance = Schema.Struct({
  /** Of what the billed lines cost on the order. */
  percent: Schema.String.check(Schema.isPattern(/^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/)),
  amount: FinancialMajorAmount,
})

export type BillTolerance = Schema.Schema.Type<typeof BillTolerance>

/** What a legal entity does with a bill that looks like an earlier one of the supplier (ADR-0261). */
export const BillLookalikeRules = Schema.Struct({
  /** The same number. A warning is not enough for the strongest sign of a second bill. */
  sameNumber: Schema.Literals(["hold", "refuse"]),
  /** The same number without punctuation and leading zeros. */
  otherWriting: LookalikeAction,
  /** The same date and total, and a number that is one character apart. */
  oneCharacter: LookalikeAction,
  /** The same date and total, and any other number. */
  sameDayTotal: LookalikeAction,
})

export type BillLookalikeRules = Schema.Schema.Type<typeof BillLookalikeRules>

export const ConfigureBillLookalikeRulesPayload = Schema.Struct({
  ...BillLookalikeRules.fields,
  ...RuleChangeNote,
})

export const ConfigureBillLookalikeRulesInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  ...ConfigureBillLookalikeRulesPayload.fields,
})

/** The rules that count now, and who set them; nobody did while the defaults count. */
export const BillLookalikeSettings = Schema.Struct({
  ...BillLookalikeRules.fields,
  configuredBy: Schema.NullOr(Schema.String),
  configuredAt: Schema.NullOr(Schema.String),
})

export type BillLookalikeSettings = Schema.Schema.Type<typeof BillLookalikeSettings>

/** The cases that one supplier is treated differently in; at least one. The limits are the same. */
export const BillLookalikeOverrides = Schema.Struct({
  sameNumber: Schema.optionalKey(BillLookalikeRules.fields.sameNumber),
  otherWriting: Schema.optionalKey(LookalikeAction),
  oneCharacter: Schema.optionalKey(LookalikeAction),
  sameDayTotal: Schema.optionalKey(LookalikeAction),
})

export type BillLookalikeOverrides = Schema.Schema.Type<typeof BillLookalikeOverrides>

/** What a legal entity decided for one supplier instead of its own settings (ADR-0264). */
export const BillException = Schema.Struct({
  id: Uuid,
  partyId: Uuid,
  lookalikes: BillLookalikeOverrides,
  /** Its last day; null on the row that ended the exception before. */
  validTo: Schema.NullOr(CalendarDate),
  reason: Schema.String,
  configuredBy: Schema.String,
  configuredAt: Schema.String,
  /** Whether it counts now, a later row took its place, its last day is over, or it is an end itself. */
  state: Schema.Literals(["counts", "replaced", "expired", "ending"]),
})

export type BillException = Schema.Schema.Type<typeof BillException>

export const BillExceptionsInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  partyId: Schema.optionalKey(Uuid),
})

export const EndBillExceptionInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  partyId: Uuid,
  /** Why this supplier, for whoever reads the bills later. */
  reason: TrimmedText(300),
})

export const SetBillExceptionInput = Schema.Struct({
  ...EndBillExceptionInput.fields,
  validTo: CalendarDate,
  lookalikes: BillLookalikeOverrides.check(
    Schema.makeFilter((cases) => Object.values(cases).length > 0, {
      expected: "at least one case",
    }),
  ),
})

/** What is on the paper, before it is posted. */
export const CheckSupplierInvoiceInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  partyId: Uuid,
  supplierReference: SupplierBillFields.supplierReference,
  billDate: CalendarDate,
  /** With tax, as the supplier asks. */
  total: FinancialMajorAmount,
})

/** An earlier bill that this one looks like, the strictest first. */
export const BillLookalike = Schema.Struct({
  billId: Uuid,
  number: Schema.String,
  supplierReference: Schema.NullOr(Schema.String),
  kind: LookalikeKind,
  action: LookalikeAction,
  /** The exception for the supplier that chose the action; null when the legal entity's setting did. */
  exceptionId: Schema.NullOr(Uuid),
})

export type BillLookalike = Schema.Schema.Type<typeof BillLookalike>

export const BillLookalikesInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  /** Only those of this bill. */
  billId: Schema.optionalKey(Uuid),
})

/** A posted bill that looked like an earlier one. */
export const RecordedLookalike = Schema.Struct({
  billId: Uuid,
  number: Schema.String,
  partyId: Uuid,
  supplierReference: Schema.NullOr(Schema.String),
  total: FinancialMajorAmount,
  earlier: BillLookalike,
})

export type RecordedLookalike = Schema.Schema.Type<typeof RecordedLookalike>

export const BillToleranceInput = Schema.Struct({ ...ScopedInput, legalEntityId: Uuid })

export const ConfigureBillTolerancePayload = Schema.Struct({
  ...BillTolerance.fields,
  ...RuleChangeNote,
})

export const ConfigureBillToleranceInput = Schema.Struct({
  ...BillToleranceInput.fields,
  ...ConfigureBillTolerancePayload.fields,
})

export const CreditInvoiceInput = Schema.Struct({
  ...ScopedInput,
  invoiceId: Uuid,
  creditNoteId: Schema.optionalKey(Uuid),
  creditDate: CalendarDate,
  lines: Schema.Array(Schema.Struct({ invoiceLineId: Uuid, quantity: Quantity })).check(
    Schema.isMinLength(1),
  ),
})

export const CreditReturnInput = Schema.Struct({
  ...ScopedInput,
  returnId: Uuid,
  creditDate: CalendarDate,
})

export const ApplySettlementInput = Schema.Struct({
  ...ScopedInput,
  invoiceId: Uuid,
  amount: FinancialMajorAmount,
  source: Schema.Struct({ type: SourceType, id: Uuid }),
  /** The business date the amount is applied, which open items as of a date respect. */
  settledOn: CalendarDate,
})

export const ReleaseSettlementInput = Schema.Struct({
  ...ScopedInput,
  invoiceId: Uuid,
  source: Schema.Struct({ type: SourceType, id: Uuid }),
  /** The business date the amount is open again, never before it was settled. */
  releasedOn: CalendarDate,
})

/** Uses what is left of a credit note for another document of the same party. */
export const ApplyCreditInput = Schema.Struct({
  ...ScopedInput,
  creditNoteId: Uuid,
  invoiceId: Uuid,
  amount: FinancialMajorAmount.check(
    Schema.makeFilter((value) => /[1-9]/.test(value), { expected: "a positive amount" }),
  ),
  appliedOn: CalendarDate,
})

export const GetBillingDocumentInput = Schema.Struct({ ...ScopedInput, invoiceId: Uuid })

/** `layoutId` prints this once with a layout chosen by hand (ADR-0175); nothing records it. */
export const PrintBillingDocumentInput = Schema.Struct({
  ...ScopedInput,
  invoiceId: Uuid,
  layoutId: Schema.optionalKey(Uuid),
})

/**
 * A document as it prints: the print layout version it was issued with, or null for the built-in
 * sheet, and the facts its issuance snapshot fixed (ADR-0173). Only customer invoices have either.
 */
export const PrintedDocument = Schema.Struct({
  document: BillingDocument,
  layout: Schema.NullOr(PrintLayoutVersion),
  /** The document in the form its layout names (ADR-0235); without one the browser sheet prints. */
  form: Schema.NullOr(PrintedForm),
  issuance: Schema.NullOr(
    Schema.Struct({
      dueDate: CalendarDate,
      paymentTerms: Schema.NullOr(Schema.String),
      billingAddress: Schema.NullOr(DocumentBillingAddress),
    }),
  ),
})

export type PrintedDocument = Schema.Schema.Type<typeof PrintedDocument>

export const ListOpenItemsInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  side: BillingSide,
  partyId: Schema.optionalKey(Uuid),
  asOf: CalendarDate,
})

export const ListBillingDocumentsInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  partyId: Schema.optionalKey(Uuid),
  side: Schema.optionalKey(BillingSide),
  from: Schema.optionalKey(CalendarDate),
  to: Schema.optionalKey(CalendarDate),
  /** Only documents raised from this source document or charging this order, or crediting this invoice. */
  sourceId: Schema.optionalKey(Uuid),
  creditedInvoiceId: Schema.optionalKey(Uuid),
})

export const NumberLookupInput = Schema.Struct({ ...ScopedInput, number: TrimmedText(64) })

/** A document found by its number: where to open it, not proof that the caller may. */
export const NumberCandidate = Schema.Struct({
  type: Schema.Literals([
    "billing.customer_invoice",
    "billing.customer_credit_note",
    "billing.supplier_bill",
    "billing.supplier_credit_note",
  ]),
  id: Uuid,
  number: Schema.String,
  legalEntityId: Uuid,
})

export type NumberCandidate = Schema.Schema.Type<typeof NumberCandidate>

export const FindReferencesInput = Schema.Struct({
  ...ScopedInput,
  ids: Schema.Array(Uuid).check(Schema.isMaxLength(100)),
})

/** What a list shows of a billing document it links to. */
export const DocumentFacts = Schema.Struct({
  id: Uuid,
  type: NumberCandidate.fields.type,
  number: Schema.String,
  legalEntityId: Uuid,
  partyId: Uuid,
  total: Schema.String,
  openAmount: Schema.String,
  date: CalendarDate,
})

export type DocumentFacts = Schema.Schema.Type<typeof DocumentFacts>

export const PipelineFactsInput = Schema.Struct({ ...ScopedInput, legalEntityId: Uuid })

export const HeldBillsInput = Schema.Struct({ ...ScopedInput, legalEntityId: Uuid })

/** A posted supplier bill whose payment waits, and why (BIL-BILL-2). */
export const HeldBill = Schema.Struct({
  invoiceId: Uuid,
  number: Schema.String,
  partyId: Uuid,
  invoiceDate: CalendarDate,
  supplierReference: Schema.NullOr(Schema.String),
  total: FinancialMajorAmount,
  openAmount: FinancialMajorAmount,
  /** Units billed that were not here when the bill was posted, at the billed price. */
  quantityDifference: FinancialMajorAmount,
  /** What the units that were here cost more than on the order. */
  priceDifference: FinancialMajorAmount,
  tolerance: FinancialMajorAmount,
  /** An earlier bill of the supplier with a number that looks like this one. */
  similarInvoiceId: Schema.NullOr(Uuid),
  /** What the approver answers for: the difference, or the whole bill when it may be a second one. */
  atStake: FinancialMajorAmount,
  /** Null when nobody was asked, because no step of the policy covers it. */
  approval: Schema.NullOr(Schema.Struct({ requestId: Uuid, status: ApprovalStatus })),
})

export type HeldBill = Schema.Schema.Type<typeof HeldBill>

export const NetSalesInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  from: CalendarDate,
  to: CalendarDate,
})

/** Customer invoices less customer credit notes dated in a period, before tax. */
export const NetSales = Schema.Struct({
  legalEntityId: Uuid,
  from: CalendarDate,
  to: CalendarDate,
  netSales: SignedAmount,
})

export type NetSales = Schema.Schema.Type<typeof NetSales>

export const LargestInvoicesInput = Schema.Struct({
  ...NetSalesInput.fields,
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
})

/** A customer invoice of a period with its amount before tax, as net sales counts it. */
export const LargestInvoice = Schema.Struct({
  invoiceId: Uuid,
  number: Schema.String,
  partyId: Uuid,
  invoiceDate: CalendarDate,
  subtotal: FinancialMajorAmount,
})

export type LargestInvoice = Schema.Schema.Type<typeof LargestInvoice>

export const CounterpartyTradeInput = Schema.Struct({
  ...NetSalesInput.fields,
  partyIds: Schema.Array(Uuid),
})

/**
 * What a legal entity sold to and bought from one party in a period, before tax: invoices less
 * credit notes, and supplier bills less supplier credit notes, by document date.
 */
export const CounterpartyTrade = Schema.Struct({
  partyId: Uuid,
  netSales: SignedAmount,
  netPurchases: SignedAmount,
})

export type CounterpartyTrade = Schema.Schema.Type<typeof CounterpartyTrade>

/**
 * How many documents are at a stage, the invoice date of the oldest, and their value with tax: what
 * is still open of open documents, the total of settled ones.
 */
export const StageFacts = Schema.Struct({
  count: Schema.Int,
  oldestDate: Schema.NullOr(CalendarDate),
  value: Schema.String,
})

/** One document at a stage; `value` is on the same basis as the stage's. */
export const StagedDocument = Schema.Struct({
  id: Uuid,
  date: CalendarDate,
  value: Schema.String,
})

export type StagedDocument = Schema.Schema.Type<typeof StagedDocument>

export const BillingStageInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  kind: Schema.Literals(["customer_invoice", "supplier_bill"]),
  open: Schema.Boolean,
  limit: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 101 }))),
})

/** Invoices and bills of one legal entity by whether anything is still open (Yard, E3). */
export const BillingPipelineFacts = Schema.Struct({
  customerInvoiced: StageFacts,
  customerPaid: StageFacts,
  supplierBilled: StageFacts,
  supplierPaid: StageFacts,
})

export type BillingPipelineFacts = Schema.Schema.Type<typeof BillingPipelineFacts>

export const BilledQuantitiesInput = Schema.Struct({
  ...ScopedInput,
  side: BillingSide,
  sourceLineIds: Schema.Array(Uuid).check(Schema.isMaxLength(5000)),
})

/** The quantity billed per order line (receivable) or purchase order line (payable, net of credits). */
export const BilledQuantity = Schema.Struct({ sourceLineId: Uuid, quantity: Schema.String })

export type BilledQuantity = Schema.Schema.Type<typeof BilledQuantity>

/** The most bytes of one retained source document; the database enforces the same limit. */
export const MaxImportedArtifactBytes = 10_485_760

// The base64 text of the largest document, so an oversized payload is refused before it is decoded.
const MaxImportedArtifactBase64 = Math.ceil(MaxImportedArtifactBytes / 3) * 4

const ImportedArtifactContent = Schema.String.check(
  Schema.isMaxLength(MaxImportedArtifactBase64),
).pipe(
  Schema.decodeTo(
    Schema.Uint8ArrayFromBase64.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MaxImportedArtifactBytes),
    ),
  ),
)

/** A lowercase slug naming the system that issued the document, such as `legacy_erp`. */
const SourceSystem = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9._-]*$/),
  Schema.isMaxLength(64),
)

const Filename = TrimmedText(255).check(Schema.isPattern(/^[^/\\\p{Cc}]+$/u))

const MediaType = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/),
  Schema.isMaxLength(127),
)

/** What is known about retained bytes; the bytes themselves leave only through a read. */
export const ImportedArtifact = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  invoiceId: Schema.NullOr(Uuid),
  sourceSystem: SourceSystem,
  sourceReference: TrimmedText(256),
  filename: Filename,
  mediaType: MediaType,
  /** SHA-256 of the bytes as lowercase hex, computed by the server. */
  contentHash: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  byteSize: Schema.Int,
  importedBy: Schema.String,
})

export type ImportedArtifact = Schema.Schema.Type<typeof ImportedArtifact>

export const ImportArtifactResult = Schema.Struct({
  /** True when the same source document was retained before and its record is returned. */
  duplicate: Schema.Boolean,
  artifact: ImportedArtifact,
})

export type ImportArtifactResult = Schema.Schema.Type<typeof ImportArtifactResult>

/** A retained document with its bytes, for download. */
export const ImportedArtifactDownload = Schema.Struct({
  ...ImportedArtifact.fields,
  content: Schema.Uint8ArrayFromBase64,
})

export type ImportedArtifactDownload = Schema.Schema.Type<typeof ImportedArtifactDownload>

/**
 * Retains the bytes of a document the incumbent system issued (ADR-0120). The hash is computed
 * from the bytes, never taken from the caller.
 */
export const ImportArtifactInput = Schema.Struct({
  ...ScopedInput,
  sourceSystem: SourceSystem,
  sourceReference: TrimmedText(256),
  /** The posted invoice the bytes evidence, when tumaata holds one. */
  invoiceId: Schema.optionalKey(Uuid),
  filename: Filename,
  mediaType: MediaType,
  /** The document bytes as base64 text. */
  content: ImportedArtifactContent,
})

export const GetImportedArtifactInput = Schema.Struct({ ...ScopedInput, artifactId: Uuid })

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export type InvoiceFailure =
  | BillingErrors.NothingToInvoice
  | BillingErrors.InvoiceIssuanceFactsMissing
  | BillingErrors.InvoiceIssuanceConflict
  | DocumentCurrencyMismatch
  | import("../../party/mod.ts").LegalEntityNotFound
  | import("../../party/mod.ts").PartyNotFound
  | EventIdempotencyConflict
  | SalesOrderNotFound
  | SalesOrderInvalidState
  | CustomerLegalEntityRequired
  | ProductNotFound
  | TaxCodeNotFound
  | PostEntryFailure
  | CommonFailure

type SupplierBillFailure =
  | BillingErrors.BillingDocumentIdInUse
  | BillingErrors.SupplierInvoiceAlreadyBilled
  | BillingErrors.BillDueBeforeItsDate
  | BillingErrors.BillLineNotOnOrder
  | ApprovalLegalEntityMismatch
  | ApprovalRateMissing
  | BillingErrors.NothingToInvoice
  | PurchaseOrderNotFound
  | PurchaseOrderInvalidState
  | PartyRelationshipNotFound
  | ProductNotFound
  | TaxCodeNotFound
  | PostEntryFailure
  | CommonFailure

type CombinedReadFailure = SalesOrderNotFound | CustomerLegalEntityRequired | CommonFailure

/**
 * Posted invoices, credit notes, and supplier bills with their open amounts (ADR-0102), and the
 * retained bytes of documents an incumbent system issued (ADR-0120).
 */
export interface BillingService {
  /** Invoices the delivered, not yet invoiced quantities of a confirmed sales order. */
  readonly invoiceSalesOrder: (
    input: Schema.Codec.Encoded<typeof InvoiceSalesOrderInput>,
  ) => Effect.Effect<BillingDocument, InvoiceFailure>
  /** The invoices that join the deliveries of a customer, and what each leaves out (BIL-MONTH-1). */
  readonly proposeCombinedInvoices: (
    input: Schema.Codec.Encoded<typeof ProposeCombinedInvoicesInput>,
  ) => Effect.Effect<CombinedInvoiceProposals, CombinedReadFailure>
  /** Posts a proposal as it was shown. */
  readonly postCombinedInvoice: (
    input: Schema.Codec.Encoded<typeof PostCombinedInvoiceInput>,
  ) => Effect.Effect<BillingDocument, BillingErrors.CombinedInvoiceChanged | InvoiceFailure>
  /**
   * Posts what the supplier asks for purchase order lines; a difference in price posts as variance. The
   * payment of a bill that differs by more than allowed, or looks like another, is held.
   */
  readonly billPurchaseOrder: (
    input: Schema.Codec.Encoded<typeof BillPurchaseOrderInput>,
  ) => Effect.Effect<BillingDocument, SupplierBillFailure>
  /** Posts one bill for lines of several orders of one supplier account: one number, one debt, one hold. */
  readonly billPurchaseOrders: (
    input: Schema.Codec.Encoded<typeof BillPurchaseOrdersInput>,
  ) => Effect.Effect<BillingDocument, BillingErrors.BillOrdersOfOneSupplier | SupplierBillFailure>
  /** Asks for the payment of a held bill as it is, when the policy named nobody at posting. */
  readonly requestBillVariance: (
    input: Schema.Codec.Encoded<typeof RequestBillVarianceInput>,
  ) => Effect.Effect<
    BillVarianceRequest,
    | ApprovalLegalEntityMismatch
    | ApprovalRateMissing
    | BillingErrors.BillingDocumentNotFound
    | BillingErrors.BillVariancePolicyMissing
    | CommonFailure
  >
  /** What was billed and is not here, the longest waiting first (BIL-MISSING-1). */
  readonly listMissingGoods: (
    input: Schema.Codec.Encoded<typeof MissingGoodsInput>,
  ) => Effect.Effect<ReadonlyArray<MissingGoods>, CommonFailure>
  /** What was asked and decided about missing goods, the newest first. */
  readonly listMissingGoodsClearings: (
    input: Schema.Codec.Encoded<typeof MissingGoodsInput>,
  ) => Effect.Effect<ReadonlyArray<MissingGoodsClearing>, CommonFailure>
  readonly getMissingGoodsClearing: (
    input: Schema.Codec.Encoded<typeof MissingGoodsClearingInput>,
  ) => Effect.Effect<MissingGoodsClearing, BillingErrors.BillingDocumentNotFound | CommonFailure>
  /** Asks somebody else to agree that units are claimed from the supplier or lost. */
  readonly requestMissingGoods: (
    input: Schema.Codec.Encoded<typeof RequestMissingGoodsInput>,
  ) => Effect.Effect<
    MissingGoodsClearing,
    | ApprovalLegalEntityMismatch
    | ApprovalRateMissing
    | BillingErrors.BillingDocumentIdInUse
    | BillingErrors.BillingDocumentNotFound
    | BillingErrors.GoodsNotMissing
    | BillingErrors.MissingGoodsPolicyMissing
    | CommonFailure
  >
  /** Posts an approved clearing, when its units are still missing. */
  readonly clearMissingGoods: (
    input: Schema.Codec.Encoded<typeof ClearMissingGoodsInput>,
  ) => Effect.Effect<
    MissingGoodsClearing,
    | BillingErrors.BillingDocumentNotFound
    | BillingErrors.GoodsNotMissing
    | BillingErrors.MissingGoodsApprovalRequired
    | PostEntryFailure
    | CommonFailure
  >
  /** Puts back what is left of a posted clearing, so that something else can be decided. */
  readonly takeBackMissingGoods: (
    input: Schema.Codec.Encoded<typeof TakeBackMissingGoodsInput>,
  ) => Effect.Effect<
    MissingGoodsClearing,
    BillingErrors.BillingDocumentNotFound | PostEntryFailure | CommonFailure
  >
  readonly getBillTolerance: (
    input: Schema.Codec.Encoded<typeof BillToleranceInput>,
  ) => Effect.Effect<BillTolerance, CommonFailure>
  /** Sets it for the bills posted from now on. */
  readonly getBillLookalikeRules: (
    input: Schema.Codec.Encoded<typeof BillToleranceInput>,
  ) => Effect.Effect<BillLookalikeSettings, CommonFailure>
  /** What happens with a bill that looks like an earlier one, from the next bill on. */
  readonly configureBillLookalikeRules: (
    input: Schema.Codec.Encoded<typeof ConfigureBillLookalikeRulesInput>,
  ) => Effect.Effect<BillLookalikeSettings, CommonFailure>
  /** The exceptions for single suppliers, the newest first, with those that no longer count. */
  readonly listBillExceptions: (
    input: Schema.Codec.Encoded<typeof BillExceptionsInput>,
  ) => Effect.Effect<ReadonlyArray<BillException>, CommonFailure>
  /** Treats the bills of one supplier differently until a day; returns the rows of the supplier. */
  readonly setBillException: (
    input: Schema.Codec.Encoded<typeof SetBillExceptionInput>,
  ) => Effect.Effect<
    ReadonlyArray<BillException>,
    BillingErrors.BillExceptionPeriodInvalid | PartyNotFound | CommonFailure
  >
  readonly endBillException: (
    input: Schema.Codec.Encoded<typeof EndBillExceptionInput>,
  ) => Effect.Effect<ReadonlyArray<BillException>, PartyNotFound | CommonFailure>
  /** The earlier bills that this paper looks like, before it is posted. */
  readonly checkSupplierInvoice: (
    input: Schema.Codec.Encoded<typeof CheckSupplierInvoiceInput>,
  ) => Effect.Effect<ReadonlyArray<BillLookalike>, CommonFailure>
  /** The posted bills that looked like an earlier one, the newest first. */
  readonly listBillLookalikes: (
    input: Schema.Codec.Encoded<typeof BillLookalikesInput>,
  ) => Effect.Effect<ReadonlyArray<RecordedLookalike>, CommonFailure>
  readonly configureBillTolerance: (
    input: Schema.Codec.Encoded<typeof ConfigureBillToleranceInput>,
  ) => Effect.Effect<BillTolerance, CommonFailure>
  /** Fails when the payment of this document is held; needs the document-read capability. */
  readonly requirePayable: (
    input: Schema.Codec.Encoded<typeof GetBillingDocumentInput>,
  ) => Effect.Effect<
    void,
    BillingErrors.BillingDocumentNotFound | BillingErrors.BillPaymentHeld | CommonFailure
  >
  /** Credits invoice lines and applies the credit to the invoice's open amount. */
  readonly creditInvoice: (
    input: Schema.Codec.Encoded<typeof CreditInvoiceInput>,
  ) => Effect.Effect<
    BillingDocument,
    | BillingErrors.BillingDocumentNotFound
    | BillingErrors.BillingDocumentIdInUse
    | BillingErrors.CreditExceedsInvoice
    | BillingErrors.DocumentNotIssuedHere
    | TaxCodeNotFound
    | PostEntryFailure
    | CommonFailure
  >
  /**
   * Credits what an accepted return settles and an invoice already charged, one credit note per
   * invoice (BIL-RETURN-1). Asked again, it credits what was settled since and returns every note.
   */
  readonly creditReturn: (
    input: Schema.Codec.Encoded<typeof CreditReturnInput>,
  ) => Effect.Effect<
    ReadonlyArray<BillingDocument>,
    | BillingErrors.BillingDocumentNotFound
    | BillingErrors.CreditExceedsInvoice
    | BillingErrors.DocumentNotIssuedHere
    | BillingErrors.NothingToCredit
    | CustomerLegalEntityRequired
    | ReturnNotFound
    | SalesOrderNotFound
    | TaxCodeNotFound
    | PostEntryFailure
    | CommonFailure
  >
  /**
   * Sets the rest of a credit note off against an open document of the same party (BIL-CREDIT-2).
   * Both are on the same control account, so nothing is posted. Returns the credit note.
   */
  readonly applyCredit: (
    input: Schema.Codec.Encoded<typeof ApplyCreditInput>,
  ) => Effect.Effect<
    BillingDocument,
    | BillingErrors.BillingDocumentNotFound
    | BillingErrors.CreditNotApplicable
    | BillingErrors.SettlementExceedsOpenAmount
    | BillingErrors.SettlementConflict
    | CommonFailure
  >
  /** Reduces a document's open amount for a payment or other settlement source. */
  readonly applySettlement: (
    input: Schema.Codec.Encoded<typeof ApplySettlementInput>,
  ) => Effect.Effect<
    BillingDocument,
    | BillingErrors.BillingDocumentNotFound
    | BillingErrors.SettlementExceedsOpenAmount
    | BillingErrors.SettlementConflict
    | BillingErrors.BillPaymentHeld
    | CommonFailure
  >
  /**
   * Opens again what a source settled, once. Only the module that owns the source may ask, in the
   * transaction that cancels it.
   */
  readonly releaseSettlement: (
    input: Schema.Codec.Encoded<typeof ReleaseSettlementInput>,
  ) => Effect.Effect<
    BillingDocument,
    BillingErrors.BillingDocumentNotFound | BillingErrors.SettlementConflict | CommonFailure
  >
  readonly getDocument: (
    input: Schema.Codec.Encoded<typeof GetBillingDocumentInput>,
  ) => Effect.Effect<BillingDocument, BillingErrors.BillingDocumentNotFound | CommonFailure>
  /** The document with the layout version and issuance facts it prints with. */
  readonly getPrintedDocument: (
    input: Schema.Codec.Encoded<typeof PrintBillingDocumentInput>,
  ) => Effect.Effect<
    PrintedDocument,
    | BillingErrors.BillingDocumentNotFound
    | BillingErrors.DocumentNotIssuedHere
    | PrintLayoutNotFound
    | PrintLayoutRefused
    | CommonFailure
  >
  readonly listDocuments: (
    input: Schema.Codec.Encoded<typeof ListBillingDocumentsInput>,
  ) => Effect.Effect<ReadonlyArray<BillingDocument>, CommonFailure>
  readonly listOpenItems: (
    input: Schema.Codec.Encoded<typeof ListOpenItemsInput>,
  ) => Effect.Effect<ReadonlyArray<OpenItem>, CommonFailure>
  /** The invoices, credit notes, and bills with exactly this number, in any legal entity. */
  readonly findByNumber: (
    input: Schema.Codec.Encoded<typeof NumberLookupInput>,
  ) => Effect.Effect<ReadonlyArray<NumberCandidate>, CommonFailure>
  /** Up to 100 billing documents by id; an id the tenant does not have is left out. */
  readonly findReferences: (
    input: Schema.Codec.Encoded<typeof FindReferencesInput>,
  ) => Effect.Effect<ReadonlyArray<DocumentFacts>, CommonFailure>
  /** Counts of customer invoices and supplier bills that are open or settled, with the oldest date. */
  readonly getPipelineFacts: (
    input: Schema.Codec.Encoded<typeof PipelineFactsInput>,
  ) => Effect.Effect<BillingPipelineFacts, CommonFailure>
  /** The documents behind a stage's count: open ones the oldest first, settled ones the newest. */
  readonly listStage: (
    input: Schema.Codec.Encoded<typeof BillingStageInput>,
  ) => Effect.Effect<ReadonlyArray<StagedDocument>, CommonFailure>
  /** Open supplier bills whose payment is held, the largest amount at stake first. */
  readonly listHeldBills: (
    input: Schema.Codec.Encoded<typeof HeldBillsInput>,
  ) => Effect.Effect<ReadonlyArray<HeldBill>, CommonFailure>
  /** What was sold in a period: invoice subtotals less credit note subtotals, by document date. */
  readonly netSales: (
    input: Schema.Codec.Encoded<typeof NetSalesInput>,
  ) => Effect.Effect<NetSales, CommonFailure>
  /** The largest customer invoices behind `netSales`, before tax; credit notes are not listed. */
  readonly largestInvoices: (
    input: Schema.Codec.Encoded<typeof LargestInvoicesInput>,
  ) => Effect.Effect<ReadonlyArray<LargestInvoice>, CommonFailure>
  /** The part of sales and purchases with the given parties; a party without documents has no row. */
  readonly counterpartyTrade: (
    input: Schema.Codec.Encoded<typeof CounterpartyTradeInput>,
  ) => Effect.Effect<ReadonlyArray<CounterpartyTrade>, CommonFailure>
  /** What the given order or purchase order lines have been billed so far. */
  readonly billedQuantities: (
    input: Schema.Codec.Encoded<typeof BilledQuantitiesInput>,
  ) => Effect.Effect<ReadonlyArray<BilledQuantity>, CommonFailure>
  /**
   * Retains the bytes of a document the source system issued. One record per tenant, source system,
   * and source reference: a replay with the same evidence returns the record, different evidence
   * fails. It never renders and never touches rendered invoice artifacts.
   */
  readonly importArtifact: (
    input: Schema.Codec.Encoded<typeof ImportArtifactInput>,
  ) => Effect.Effect<
    ImportArtifactResult,
    BillingErrors.BillingDocumentNotFound | BillingErrors.ImportedArtifactConflict | CommonFailure
  >
  /** Returns a retained document with its bytes, under the document read capability. */
  readonly getImportedArtifact: (
    input: Schema.Codec.Encoded<typeof GetImportedArtifactInput>,
  ) => Effect.Effect<
    ImportedArtifactDownload,
    BillingErrors.ImportedArtifactNotFound | CommonFailure
  >
}

export const BillingService = Context.Service<BillingService>("tumaata/BillingService")
