import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  CalendarDate,
  type DatabaseFailure,
  FinancialMajorAmount,
  Uuid,
  InstantString,
  TrimmedText,
  SignedAmount,
  XlsxFile,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type ApprovalRateMissing,
  ApprovalRequest,
  type ApprovalSubject,
} from "../../../../framework/modules/approvals/mod.ts"
import {
  type AuthorizationDenied,
  RuleChangeNote,
} from "../../../../framework/modules/authorization/mod.ts"
import type {
  AccountingLegalEntityNotFound,
  AccountNotFound,
  PostEntryFailure,
} from "../../accounting/mod.ts"
import type {
  BillingDocumentNotFound,
  SettlementConflict,
  BillPaymentHeld,
  SettlementExceedsOpenAmount,
} from "../../billing/mod.ts"
import type * as SettlementErrors from "./errors.ts"

const Text = TrimmedText(128)
const ScopedInput = { principal: Principal, tenantId: Uuid }

export const SettlementSide = Schema.Literals(["receivable", "payable"])

export type SettlementSide = Schema.Schema.Type<typeof SettlementSide>

export const PaymentDirection = Schema.Literals(["incoming", "outgoing"])

export type PaymentDirection = Schema.Schema.Type<typeof PaymentDirection>

/** What the money is for: documents of the party, an order before its invoice, or giving it back. */
export const PaymentPurpose = Schema.Literals(["settlement", "advance", "refund"])

export type PaymentPurpose = Schema.Schema.Type<typeof PaymentPurpose>

/** The order an advance is for, such as `sales.order`. */
export const AdvanceSource = Schema.Struct({
  type: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_.]*$/)),
  id: Uuid,
})

export const PaymentTerm = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  code: Schema.String,
  name: Text,
  netDays: Schema.Int,
})

export type PaymentTerm = Schema.Schema.Type<typeof PaymentTerm>

export const PaymentTermUsage = Schema.Struct({
  ...PaymentTerm.fields,
  /** Parties that pay the tenant on this term. */
  receivableParties: Schema.Int,
  /** Parties the tenant pays on this term. */
  payableParties: Schema.Int,
})

export type PaymentTermUsage = Schema.Schema.Type<typeof PaymentTermUsage>

export const Allocation = Schema.Struct({ invoiceId: Uuid, amount: FinancialMajorAmount })

const PositiveAmount = FinancialMajorAmount.check(
  Schema.makeFilter((value) => /[1-9]/.test(value), { expected: "a positive amount" }),
)

/**
 * Tax the payer withheld from a receipt, kept as a claim on `accountId`. It settles receivables
 * together with the cash but is not cash received; settlement computes no tax (ADR-0116).
 */
export const Withholding = Schema.Struct({
  amount: PositiveAmount,
  certificateReference: Text,
  accountId: Uuid,
})

/** What a refund gives back: the open rest of a credit note, or money of a payment not used. */
export const RefundClaim = Schema.Union([
  Schema.Struct({ creditNoteId: Uuid, amount: PositiveAmount }),
  Schema.Struct({ paymentId: Uuid, amount: PositiveAmount }),
])

export type RefundClaim = Schema.Schema.Type<typeof RefundClaim>

/** Why and when a payment was undone; its allocations and claims no longer count from that day. */
export const PaymentReversal = Schema.Struct({
  reversedOn: CalendarDate,
  reason: Text,
  reversedBy: Schema.String,
  journalEntryId: Uuid,
})

/** A document that a payment settled until this day, by mistake. */
export const ReleasedAllocation = Schema.Struct({
  ...Allocation.fields,
  releasedOn: CalendarDate,
  reason: Text,
  releasedBy: Schema.String,
})

/** The bank account of the party that the money went to, as it was then. */
export const PayeeAccount = Schema.Struct({
  bankAccountId: Uuid,
  bankName: Schema.String,
  accountNumber: Schema.String,
  accountHolder: Schema.String,
})

export type PayeeAccount = Schema.Schema.Type<typeof PayeeAccount>

export const Payment = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  legalEntityId: Uuid,
  direction: PaymentDirection,
  partyId: Uuid,
  number: Schema.String,
  paymentDate: CalendarDate,
  /** What the payment settles: the cash received plus any withholding. */
  amount: FinancialMajorAmount,
  unallocatedAmount: FinancialMajorAmount,
  cashAccountId: Schema.NullOr(Uuid),
  /** Present only when an outgoing payment names it (ADR-0262). */
  payeeAccount: Schema.optionalKey(PayeeAccount),
  journalEntryId: Uuid,
  /** What the payment settles now; what was taken back is in `released`. */
  allocations: Schema.Array(Allocation),
  /** Present only when a document was taken off the payment (ADR-0216). */
  released: Schema.optionalKey(Schema.Array(ReleasedAllocation)),
  purpose: PaymentPurpose,
  /** Present only on an advance. */
  source: Schema.optionalKey(AdvanceSource),
  /** Present only on a refund. */
  claims: Schema.optionalKey(Schema.Array(RefundClaim)),
  /** What was given back of it by refunds. */
  refundedAmount: FinancialMajorAmount,
  /** Present only when the payer withheld tax from this receipt. */
  withholding: Schema.optionalKey(Withholding),
  /** Present only when the whole payment was undone (ADR-0209). */
  reversal: Schema.optionalKey(PaymentReversal),
})

export type Payment = Schema.Schema.Type<typeof Payment>

const Buckets = {
  current: SignedAmount,
  days1To30: SignedAmount,
  days31To60: SignedAmount,
  days61To90: SignedAmount,
  over90: SignedAmount,
  /** Credit notes and payments not yet applied to a document (negative). */
  unapplied: SignedAmount,
  total: SignedAmount,
}

export const AgingReport = Schema.Struct({
  legalEntityId: Uuid,
  side: SettlementSide,
  asOf: CalendarDate,
  rows: Schema.Array(Schema.Struct({ partyId: Uuid, ...Buckets })),
  totals: Schema.Struct(Buckets),
})

export type AgingReport = Schema.Schema.Type<typeof AgingReport>

export const StatementEntry = Schema.Struct({
  date: CalendarDate,
  kind: Schema.Literals(["invoice", "credit_note", "payment", "advance", "refund", "reversal"]),
  documentId: Uuid,
  number: Schema.String,
  /** Increases what the customer owes when positive. */
  amount: SignedAmount,
  balance: SignedAmount,
})

export const CustomerStatement = Schema.Struct({
  legalEntityId: Uuid,
  partyId: Uuid,
  from: CalendarDate,
  to: CalendarDate,
  openingBalance: SignedAmount,
  entries: Schema.Array(StatementEntry),
  closingBalance: SignedAmount,
})

export type CustomerStatement = Schema.Schema.Type<typeof CustomerStatement>

export const CreatePaymentTermInput = Schema.Struct({
  ...ScopedInput,
  code: Text,
  name: Text,
  netDays: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3650 })),
})

export const ListPaymentTermsInput = Schema.Struct(ScopedInput)

/** The code identifies the term and cannot change. */
export const ChangePaymentTermInput = Schema.Struct({
  ...ScopedInput,
  paymentTermId: Uuid,
  name: CreatePaymentTermInput.fields.name,
  netDays: CreatePaymentTermInput.fields.netDays,
  ...RuleChangeNote,
})

const TermOfParty = {
  ...ScopedInput,
  partyId: Uuid,
  side: SettlementSide,
  paymentTermId: Uuid,
}

/** A choice of a person says why; an import only brings the first term of a side (ADR-0277). */
export const AssignPartyTermInput = Schema.Union([
  /** Fails with `PartyTermAlreadyAssigned` instead of replacing the term of the side. */
  Schema.Struct({ ...TermOfParty, onlyIfNone: Schema.Literal(true) }),
  Schema.Struct({ ...TermOfParty, ...RuleChangeNote }),
])

export const ClearPartyTermInput = Schema.Struct({
  ...ScopedInput,
  partyId: Uuid,
  side: SettlementSide,
  ...RuleChangeNote,
})

export const ListPartyTermsInput = Schema.Struct({
  ...ScopedInput,
  partyIds: Schema.Array(Uuid).check(Schema.isMaxLength(2_000)),
})

export interface PartyTerm {
  readonly partyId: string
  readonly side: Schema.Schema.Type<typeof SettlementSide>
  readonly paymentTermId: string
}

const PaymentFields = {
  ...ScopedInput,
  /** Client-chosen id that makes a retried command return the recorded payment. */
  paymentId: Schema.optionalKey(Uuid),
  legalEntityId: Uuid,
  partyId: Uuid,
  paymentDate: CalendarDate,
  amount: PositiveAmount,
  /** The bank or cash account; the `cash` posting role when omitted. */
  cashAccountId: Schema.optionalKey(Uuid),
  allocations: Schema.Array(Allocation).check(
    Schema.makeFilter(
      (allocations) =>
        new Set(allocations.map((allocation) => allocation.invoiceId)).size === allocations.length,
      { expected: "each document is allocated once per payment" },
    ),
  ),
}

export const ReceivePaymentInput = Schema.Struct({
  ...PaymentFields,
  /** Tax the payer withheld: part of `amount`, so the cash received is `amount` less this. */
  withholding: Schema.optionalKey(Withholding),
})

/** The bank account of the party that the money goes to; money out of a bank account must name it. */
const payeeAccountId = Schema.optionalKey(Uuid)

export const MakePaymentInput = Schema.Struct({ ...PaymentFields, payeeAccountId })

const MoneyFields = {
  paymentId: PaymentFields.paymentId,
  legalEntityId: Uuid,
  partyId: Uuid,
  direction: PaymentDirection,
  paymentDate: CalendarDate,
  cashAccountId: PaymentFields.cashAccountId,
  payeeAccountId,
}

/** Money for an order before its invoice; it settles nothing until it is allocated. */
export const RecordAdvanceInput = Schema.Struct({
  ...ScopedInput,
  ...MoneyFields,
  amount: PositiveAmount,
  source: AdvanceSource,
})

/**
 * What a payment to a supplier states to its approval policy beside its amount (ADR-0258). The choices of
 * each measure go from the least reason to look to the most.
 */
export const PaymentApprovalSubject = {
  subjectType: "settlement.payment",
  measures: [
    { name: "payee", kind: "choice", choices: ["known", "new"] },
    { name: "bank_account", kind: "choice", choices: ["settled", "changed", "unconfirmed"] },
  ],
} as const satisfies ApprovalSubject

/** Why the money should go out, for the approver. */
const RequestReason = TrimmedText(300)

export const RequestPaymentInput = Schema.Struct({
  ...MakePaymentInput.fields,
  /** The id the payment is recorded with once it is approved. */
  paymentId: Uuid,
  reason: RequestReason,
})

export const RequestAdvanceInput = Schema.Struct({
  ...RecordAdvanceInput.fields,
  paymentId: Uuid,
  reason: RequestReason,
})

/** The request that counts for a payment, or null when the policy asks for none. */
export const PaymentApproval = Schema.Struct({
  paymentId: Uuid,
  approval: Schema.NullOr(ApprovalRequest),
})

export type PaymentApproval = Schema.Schema.Type<typeof PaymentApproval>

/** The payment an approver was asked about. */
export const RequestedPayment = Schema.Struct({
  legalEntityId: Uuid,
  partyId: Uuid,
  /** The order an advance is for; null for a payment of bills. */
  source: Schema.NullOr(AdvanceSource),
  amount: FinancialMajorAmount,
  cashAccountId: Schema.NullOr(Uuid),
  allocations: Schema.Array(Allocation),
  /** The bank account the money goes to; null when the payment names none. */
  payeeAccount: Schema.NullOr(PayeeAccount),
  /** The bank accounts that count: the named one, or all that the party had then. */
  bankAccountIds: Schema.Array(Uuid),
})

export const PaymentRequest = Schema.Struct({
  paymentId: Uuid,
  /** The payment is recorded on this day or later. */
  paymentDate: CalendarDate,
  payment: RequestedPayment,
  approval: ApprovalRequest,
})

export type PaymentRequest = Schema.Schema.Type<typeof PaymentRequest>

export const PayeeAccountsInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  partyId: Uuid,
})

/** A bank account of a party that whoever pays can choose. */
export const PayeeAccountChoice = Schema.Struct({
  id: Uuid,
  bankName: Schema.String,
  accountNumber: Schema.String,
  accountHolder: Schema.String,
  currency: Schema.String,
  /** A second person compared it with what the party sent. */
  confirmed: Schema.Boolean,
  /** The last payment of this legal entity to it that was not undone. */
  lastPaidOn: Schema.NullOr(CalendarDate),
  /** The one that was paid last, or else the only confirmed one. */
  proposed: Schema.Boolean,
})

export type PayeeAccountChoice = Schema.Schema.Type<typeof PayeeAccountChoice>

export const PaymentRequestInput = Schema.Struct({ ...ScopedInput, paymentId: Uuid })

export const RefundInput = Schema.Struct({
  ...ScopedInput,
  ...MoneyFields,
  /** The refund is the sum of what it gives back; each document or payment is named once. */
  claims: Schema.Array(RefundClaim).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(200),
    Schema.makeFilter(
      (claims) =>
        new Set(
          claims.map((claim) => ("paymentId" in claim ? claim.paymentId : claim.creditNoteId)),
        ).size === claims.length,
      { expected: "each credit note or payment is refunded once per refund" },
    ),
  ),
})

export const AllocatePaymentInput = Schema.Struct({
  ...ScopedInput,
  paymentId: Uuid,
  /** The business date of the allocation, never before the payment date. */
  allocatedOn: CalendarDate,
  allocations: Schema.Array(Allocation).check(Schema.isMinLength(1)),
})

export const ReversePaymentInput = Schema.Struct({
  ...ScopedInput,
  paymentId: Uuid,
  /** The day it bounced or was found wrong, not before the payment or its last use. */
  reversedOn: CalendarDate,
  reason: Text,
})

export const ReleaseAllocationInput = Schema.Struct({
  ...ScopedInput,
  paymentId: Uuid,
  invoiceId: Uuid,
  /** The day the mistake was found, not before the allocation. */
  releasedOn: CalendarDate,
  reason: Text,
})

export const NumberLookupInput = Schema.Struct({ ...ScopedInput, number: Text })

/** A payment found by its number: where to open it, not proof that the caller may. */
export const NumberCandidate = Schema.Struct({
  type: Schema.Literal("settlement.payment"),
  id: Uuid,
  number: Schema.String,
  legalEntityId: Uuid,
})

export type NumberCandidate = Schema.Schema.Type<typeof NumberCandidate>

export const FindReferencesInput = Schema.Struct({
  ...ScopedInput,
  ids: Schema.Array(Uuid).check(Schema.isMaxLength(100)),
})

/** What a list shows of a payment it links to. */
export const PaymentFacts = Schema.Struct({
  id: Uuid,
  number: Schema.String,
  legalEntityId: Uuid,
  partyId: Uuid,
  amount: Schema.String,
  unallocatedAmount: Schema.String,
  date: CalendarDate,
})

export type PaymentFacts = Schema.Schema.Type<typeof PaymentFacts>

export const ListPaymentsInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  direction: Schema.optionalKey(PaymentDirection),
  partyId: Schema.optionalKey(Uuid),
  /** Only payments that settle this document. */
  invoiceId: Schema.optionalKey(Uuid),
  purpose: Schema.optionalKey(PaymentPurpose),
  /** Only advances for this order. */
  sourceId: Schema.optionalKey(Uuid),
  /** Only payments of which something is left. */
  unused: Schema.optionalKey(Schema.Boolean),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const AgingInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  side: SettlementSide,
  /** Only this party; every one when omitted. */
  partyId: Schema.optionalKey(Uuid),
  asOf: CalendarDate,
})

export const OverdueInput = Schema.Struct({
  ...ScopedInput,
  side: SettlementSide,
  legalEntityId: Uuid,
  /** Only this party; every one when omitted. */
  partyId: Schema.optionalKey(Uuid),
  asOf: CalendarDate,
})

/** An open invoice or bill past its due date by the party's payment terms. */
export const OverdueDocument = Schema.Struct({
  invoiceId: Uuid,
  partyId: Uuid,
  number: Schema.String,
  openAmount: SignedAmount,
  dueDate: CalendarDate,
  daysOverdue: Schema.Int,
})

export type OverdueDocument = Schema.Schema.Type<typeof OverdueDocument>

export const StatementInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  partyId: Uuid,
  from: CalendarDate,
  to: CalendarDate,
})

/** What the bank states for whole days: before the first line of `from`, after the last of `to`. */
export const BankStatementBalances = Schema.Struct({
  from: CalendarDate,
  to: CalendarDate,
  opening: SignedAmount,
  closing: SignedAmount,
}).check(Schema.makeFilter(({ from, to }) => from <= to, { expected: "from not after to" }))

export const BankStatement = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  legalEntityId: Uuid,
  /** The ledger account of the bank the statement belongs to. */
  bankAccountId: Uuid,
  sourceName: Schema.String,
  /** SHA-256 of the file content and its balances; the same statement is never imported twice. */
  checksum: Schema.String,
  /** Null when the statement was imported without balances. */
  balances: Schema.NullOr(BankStatementBalances),
  lineCount: Schema.Int,
  /** Lines that seem to repeat an earlier statement and wait for a decision (SET-BANK-4). */
  suspectedCount: Schema.Int,
})

export type BankStatement = Schema.Schema.Type<typeof BankStatement>

export const BankLineMatch = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  lineId: Uuid,
  paymentId: Uuid,
  amount: FinancialMajorAmount,
  reversed: Schema.Boolean,
})

export type BankLineMatch = Schema.Schema.Type<typeof BankLineMatch>

/** What the statements of a bank account say about its balance (SET-BANK-5). */
export const BankBalances = Schema.Struct({
  /** The last balance the bank stated, and the ledger balance of that day. */
  last: Schema.NullOr(
    Schema.Struct({
      statementId: Uuid,
      sourceName: Schema.String,
      on: CalendarDate,
      bank: SignedAmount,
      book: SignedAmount,
    }),
  ),
  /** Statements that open with another balance than an earlier one leads to, newest first. */
  gaps: Schema.Array(
    Schema.Struct({
      statementId: Uuid,
      sourceName: Schema.String,
      from: CalendarDate,
      opening: SignedAmount,
      expected: SignedAmount,
      /** The earlier statement tells the balance up to this day. */
      knownThrough: CalendarDate,
      earlierStatementId: Uuid,
      earlierSourceName: Schema.String,
    }),
  ),
  /** Statements without balances; what they miss is not in `gaps`. */
  withoutBalances: Schema.Int,
})

export type BankBalances = Schema.Schema.Type<typeof BankBalances>

export const BankReconciliation = Schema.Struct({
  legalEntityId: Uuid,
  bankAccountId: Uuid,
  balances: BankBalances,
  /** Suspected repeats waiting for a decision; `lines` leaves them out (SET-BANK-4). */
  suspectedCount: Schema.Int,
  /** Statement lines with an amount still unmatched, oldest first, without repeats. */
  lines: Schema.Array(
    Schema.Struct({
      id: Uuid,
      statementId: Uuid,
      sourceName: Schema.String,
      lineNumber: Schema.Int,
      bookingDate: CalendarDate,
      description: Schema.String,
      reference: Schema.NullOr(Schema.String),
      /** Positive is money in. */
      amount: SignedAmount,
      unmatchedAmount: FinancialMajorAmount,
    }),
  ),
  /** Payments on the bank account with cash still unmatched, oldest first. */
  payments: Schema.Array(
    Schema.Struct({
      id: Uuid,
      number: Schema.String,
      direction: PaymentDirection,
      partyId: Uuid,
      paymentDate: CalendarDate,
      unmatchedCash: FinancialMajorAmount,
      /** Cash on account: the part of the payment not allocated to documents. */
      unallocatedAmount: FinancialMajorAmount,
    }),
  ),
  /** Active matches ordered by id; use the last id to retrieve the next page. */
  matches: Schema.Array(
    Schema.Struct({
      id: Uuid,
      lineId: Uuid,
      statementId: Uuid,
      paymentId: Uuid,
      paymentNumber: Schema.String,
      bookingDate: CalendarDate,
      description: Schema.String,
      sourceName: Schema.String,
      lineNumber: Schema.Int,
      reference: Schema.NullOr(Schema.String),
      amount: FinancialMajorAmount,
    }),
  ),
})

export type BankReconciliation = Schema.Schema.Type<typeof BankReconciliation>

export const BankLineRepeatStatus = Schema.Literals(["suspected", "repeated", "separate"])

export type BankLineRepeatStatus = Schema.Schema.Type<typeof BankLineRepeatStatus>

/** A line that seems to repeat an earlier one, with what a person decided about it. */
export const BankLineRepeat = Schema.Struct({
  lineId: Uuid,
  statementId: Uuid,
  sourceName: Schema.String,
  lineNumber: Schema.Int,
  bookingDate: CalendarDate,
  description: Schema.String,
  reference: Schema.NullOr(Schema.String),
  /** Positive is money in. The earlier line has the same day and amount. */
  amount: SignedAmount,
  status: BankLineRepeatStatus,
  earlier: Schema.Struct({
    lineId: Uuid,
    sourceName: Schema.String,
    lineNumber: Schema.Int,
    description: Schema.String,
    reference: Schema.NullOr(Schema.String),
  }),
})

export type BankLineRepeat = Schema.Schema.Type<typeof BankLineRepeat>

export const BankRepeatDecision = Schema.Literals(["repeated", "separate"])

export const BankRepeatDecisions = Schema.Struct({
  lines: Schema.Array(Schema.Struct({ lineId: Uuid, status: BankRepeatDecision })),
})

export type BankRepeatDecisions = Schema.Schema.Type<typeof BankRepeatDecisions>

export const ImportBankStatementInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  bankAccountId: Uuid,
  sourceName: TrimmedText(256),
  /** The statement file as CSV text in the profile SET-BANK-1 documents. */
  content: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000_000))),
  /** The same columns in the first sheet of an XLSX file. */
  xlsx: Schema.optionalKey(XlsxFile),
  /** The balances the bank states for the file. With them the file may have no lines. */
  balances: Schema.optionalKey(BankStatementBalances),
}).check(
  Schema.makeFilter(({ content, xlsx }) => (content === undefined) !== (xlsx === undefined), {
    expected: "either content or xlsx",
  }),
)

/** The number of an account as a bank writes it, with or without spaces, dots, and dashes. */
export const RecordBankAccountNumberInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  bankAccountId: Uuid,
  number: TrimmedText(64),
})

export const BankAccountScopeInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  bankAccountId: Uuid,
})

export const BankAccountNumbers = Schema.Struct({
  bankAccountId: Uuid,
  /** The newest first; that one counts (SET-BANK-6). */
  numbers: Schema.Array(
    Schema.Struct({ number: Schema.String, recordedBy: Schema.String, recordedAt: InstantString }),
  ),
})

export type BankAccountNumbers = Schema.Schema.Type<typeof BankAccountNumbers>

export const BankFileFormat = Schema.Literals(["mt940"])

export const ImportBankFileInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  bankAccountId: Uuid,
  sourceName: TrimmedText(256),
  format: BankFileFormat,
  content: Schema.String.check(Schema.isMaxLength(2_000_000)),
})

/** A file of a bank can hold several statements of one account, stored together or not at all. */
export const BankFile = Schema.Struct({ statements: Schema.Array(BankStatement) })

export type BankFile = Schema.Schema.Type<typeof BankFile>

export const MatchBankLineInput = Schema.Struct({
  ...ScopedInput,
  /** Client-chosen id that makes a retried command return the recorded match. */
  matchId: Schema.optionalKey(Uuid),
  lineId: Uuid,
  paymentId: Uuid,
  /** The cash matched, at most what is unmatched on both the line and the payment. */
  amount: PositiveAmount,
})

export const DecideBankRepeatsInput = Schema.Struct({
  ...ScopedInput,
  /** One suspected line; an earlier decision about it can be changed. */
  lineId: Schema.optionalKey(Uuid),
  /** Every line of this statement that still waits for a decision. */
  statementId: Schema.optionalKey(Uuid),
  decision: BankRepeatDecision,
}).check(
  Schema.makeFilter(
    ({ lineId, statementId }) => (lineId === undefined) !== (statementId === undefined),
    { expected: "either lineId or statementId" },
  ),
)

export const BankRepeatsInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  bankAccountId: Uuid,
  /** Defaults to the lines that wait for a decision. */
  status: Schema.optionalKey(BankLineRepeatStatus),
  /** The last line id of the page before. */
  afterLineId: Schema.optionalKey(Uuid),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

export const ReverseBankMatchInput = Schema.Struct({ ...ScopedInput, matchId: Uuid })

export const BankReconciliationInput = Schema.Struct({
  ...ScopedInput,
  legalEntityId: Uuid,
  bankAccountId: Uuid,
  afterMatchId: Schema.optionalKey(Uuid),
  lineOffset: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 })),
  ),
  paymentOffset: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 })),
  ),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
})

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

export type PaymentReversalFailure =
  | SettlementErrors.PaymentReversalRefused
  | SettlementErrors.PaymentNotFound
  | SettlementErrors.CashDayClosed
  | BillingDocumentNotFound
  | SettlementConflict
  | PostEntryFailure
  | CommonFailure

export type AllocationReleaseFailure =
  | SettlementErrors.AllocationReleaseRefused
  | SettlementErrors.PaymentNotFound
  | BillingDocumentNotFound
  | SettlementConflict
  | PostEntryFailure
  | CommonFailure

export type BankMatchFailure =
  | SettlementErrors.BankLineNotFound
  | SettlementErrors.BankLineRepeatConflict
  | SettlementErrors.BankMatchExceedsAvailable
  | SettlementErrors.SettlementIdInUse
  | SettlementErrors.BankMatchMismatch
  | SettlementErrors.PaymentNotFound
  | CommonFailure

export type PaymentFailure =
  | SettlementErrors.CashDayClosed
  | SettlementErrors.InvalidWithholding
  | SettlementErrors.SettlementIdInUse
  | SettlementErrors.AllocationBeforePayment
  | SettlementErrors.AllocationExceedsPayment
  | SettlementErrors.AllocationMismatch
  | SettlementErrors.PaymentAlreadyAllocated
  | SettlementErrors.PaymentNotFound
  | SettlementErrors.PayeeAccountRefused
  | ApprovalRateMissing
  | SettlementErrors.PaymentApprovalRequired
  | SettlementErrors.PaymentRequestChanged
  | SettlementErrors.RefundExceedsClaim
  | SettlementErrors.RefundMismatch
  | BillingDocumentNotFound
  | SettlementConflict
  | BillPaymentHeld
  | SettlementExceedsOpenAmount
  | PostEntryFailure
  | CommonFailure

/**
 * Payments, allocations to billing documents, payment terms, aging, customer statements, and bank
 * statement import and matching (ADR-0102, ADR-0116).
 */
export interface SettlementService {
  readonly createPaymentTerm: (
    input: Schema.Codec.Encoded<typeof CreatePaymentTermInput>,
  ) => Effect.Effect<PaymentTerm, SettlementErrors.PaymentTermAlreadyExists | CommonFailure>
  /** Every term with the number of parties on it, by net days and then code. */
  readonly listPaymentTerms: (
    input: Schema.Codec.Encoded<typeof ListPaymentTermsInput>,
  ) => Effect.Effect<ReadonlyArray<PaymentTermUsage>, CommonFailure>
  readonly changePaymentTerm: (
    input: Schema.Codec.Encoded<typeof ChangePaymentTermInput>,
  ) => Effect.Effect<PaymentTerm, SettlementErrors.PaymentTermNotFound | CommonFailure>
  /** Takes a party off its term on one side; a party without one stays so. */
  readonly clearPartyTerm: (
    input: Schema.Codec.Encoded<typeof ClearPartyTermInput>,
  ) => Effect.Effect<void, CommonFailure>
  readonly assignPartyTerm: (
    input: Schema.Codec.Encoded<typeof AssignPartyTermInput>,
  ) => Effect.Effect<
    { readonly id: string },
    | SettlementErrors.PartyTermAlreadyAssigned
    | SettlementErrors.PaymentTermNotFound
    | SettlementErrors.PaymentTermPartyNotFound
    | CommonFailure
  >
  /** The payment terms of the given parties, per side. */
  readonly listPartyTerms: (
    input: Schema.Codec.Encoded<typeof ListPartyTermsInput>,
  ) => Effect.Effect<ReadonlyArray<PartyTerm>, CommonFailure>
  /** Records a customer receipt: cash against receivables, allocated to customer documents. */
  readonly receivePayment: (
    input: Schema.Codec.Encoded<typeof ReceivePaymentInput>,
  ) => Effect.Effect<Payment, PaymentFailure>
  /** Records a supplier payment: payables against cash, allocated to supplier documents. */
  readonly makePayment: (
    input: Schema.Codec.Encoded<typeof MakePaymentInput>,
  ) => Effect.Effect<Payment, PaymentFailure>
  /**
   * Asks for the approval that the policy wants for a payment, before it is recorded (ADR-0258).
   * Repeatable with the same content; other content under the id is refused.
   */
  readonly requestPayment: (
    input: Schema.Codec.Encoded<typeof RequestPaymentInput>,
  ) => Effect.Effect<PaymentApproval, PaymentFailure>
  /** The same for an advance; the caller vouches for the order. */
  readonly requestAdvance: (
    input: Schema.Codec.Encoded<typeof RequestAdvanceInput>,
  ) => Effect.Effect<PaymentApproval, PaymentFailure>
  /** The bank accounts of a party, for whoever pays it (ADR-0262). */
  readonly listPayeeAccounts: (
    input: Schema.Codec.Encoded<typeof PayeeAccountsInput>,
  ) => Effect.Effect<ReadonlyArray<PayeeAccountChoice>, CommonFailure>
  /** The payment that was asked for under an id, for the person who decides it. */
  readonly getPaymentRequest: (
    input: Schema.Codec.Encoded<typeof PaymentRequestInput>,
  ) => Effect.Effect<PaymentRequest, SettlementErrors.PaymentRequestNotFound | CommonFailure>
  /**
   * Records an advance for an order (ADR-0200): cash against the advances of customers or suppliers.
   * The caller vouches for the order; allocating the advance moves it to the invoice.
   */
  readonly recordAdvance: (
    input: Schema.Codec.Encoded<typeof RecordAdvanceInput>,
  ) => Effect.Effect<Payment, PaymentFailure>
  /** Gives back the open rest of credit notes and money that was not used, all of it at once. */
  readonly refund: (
    input: Schema.Codec.Encoded<typeof RefundInput>,
  ) => Effect.Effect<Payment, PaymentFailure>
  /** Allocates the unallocated part of a recorded payment. */
  readonly allocatePayment: (
    input: Schema.Codec.Encoded<typeof AllocatePaymentInput>,
  ) => Effect.Effect<Payment, PaymentFailure>
  /**
   * Takes one document off a payment that stays (ADR-0216). The document is open again and the amount is
   * left of the payment; repeatable with the same day and reason.
   */
  readonly releaseAllocation: (
    input: Schema.Codec.Encoded<typeof ReleaseAllocationInput>,
  ) => Effect.Effect<Payment, AllocationReleaseFailure>
  /**
   * Undoes a whole payment of any kind: a cheque that bounced or a wrong entry (ADR-0209). What it settled
   * or gave back is open again; repeatable with the same day and reason.
   */
  readonly reversePayment: (
    input: Schema.Codec.Encoded<typeof ReversePaymentInput>,
  ) => Effect.Effect<Payment, PaymentReversalFailure>
  /** The payment register, newest first; authorized like the reports because it reads money. */
  readonly listPayments: (
    input: Schema.Codec.Encoded<typeof ListPaymentsInput>,
  ) => Effect.Effect<ReadonlyArray<Payment>, CommonFailure>
  /** The payments with exactly this number, in any legal entity. */
  readonly findByNumber: (
    input: Schema.Codec.Encoded<typeof NumberLookupInput>,
  ) => Effect.Effect<ReadonlyArray<NumberCandidate>, CommonFailure>
  /** Up to 100 payments by id; an id the tenant does not have is left out. */
  readonly findReferences: (
    input: Schema.Codec.Encoded<typeof FindReferencesInput>,
  ) => Effect.Effect<ReadonlyArray<PaymentFacts>, CommonFailure>
  readonly aging: (
    input: Schema.Codec.Encoded<typeof AgingInput>,
  ) => Effect.Effect<AgingReport, CommonFailure>
  /** The open customer documents past their due date on a day, most overdue first. */
  readonly listOverdue: (
    input: Schema.Codec.Encoded<typeof OverdueInput>,
  ) => Effect.Effect<ReadonlyArray<OverdueDocument>, CommonFailure>
  readonly customerStatement: (
    input: Schema.Codec.Encoded<typeof StatementInput>,
  ) => Effect.Effect<CustomerStatement, CommonFailure>
  /**
   * Imports a bank statement file as immutable lines (ADR-0116). A repeat of the same content for
   * the same bank account returns the statement already imported.
   */
  readonly importBankStatement: (
    input: Schema.Codec.Encoded<typeof ImportBankStatementInput>,
  ) => Effect.Effect<
    BankStatement,
    | SettlementErrors.InvalidBankStatement
    | SettlementErrors.BankStatementUnbalanced
    | AccountNotFound
    | AccountingLegalEntityNotFound
    | CommonFailure
  >
  /** Records the number that files of the bank must name; the same number again records nothing. */
  readonly recordBankAccountNumber: (
    input: Schema.Codec.Encoded<typeof RecordBankAccountNumberInput>,
  ) => Effect.Effect<
    BankAccountNumbers,
    | AccountNotFound
    | AccountingLegalEntityNotFound
    | SettlementErrors.InvalidBankAccountNumber
    | CommonFailure
  >
  readonly listBankAccountNumbers: (
    input: Schema.Codec.Encoded<typeof BankAccountScopeInput>,
  ) => Effect.Effect<BankAccountNumbers, CommonFailure>
  /** Imports a file in a format of the bank (SET-BANK-6). */
  readonly importBankFile: (
    input: Schema.Codec.Encoded<typeof ImportBankFileInput>,
  ) => Effect.Effect<
    BankFile,
    | SettlementErrors.BankFileRefused
    | SettlementErrors.InvalidBankStatement
    | SettlementErrors.BankStatementUnbalanced
    | AccountNotFound
    | AccountingLegalEntityNotFound
    | CommonFailure
  >
  /** The lines that seem to repeat an earlier statement, by status (SET-BANK-4). */
  readonly listBankRepeats: (
    input: Schema.Codec.Encoded<typeof BankRepeatsInput>,
  ) => Effect.Effect<ReadonlyArray<BankLineRepeat>, CommonFailure>
  /**
   * Records whether suspected lines are repeats or separate transactions, for one line or for all
   * open lines of a statement. The same decision twice records nothing new.
   */
  readonly decideBankRepeats: (
    input: Schema.Codec.Encoded<typeof DecideBankRepeatsInput>,
  ) => Effect.Effect<
    BankRepeatDecisions,
    | SettlementErrors.BankLineNotFound
    | SettlementErrors.BankLineRepeatConflict
    | SettlementErrors.BankStatementNotFound
    | CommonFailure
  >
  /** Manually matches statement line cash to payment cash; a retried `matchId` returns the match. */
  readonly matchBankLine: (
    input: Schema.Codec.Encoded<typeof MatchBankLineInput>,
  ) => Effect.Effect<BankLineMatch, BankMatchFailure>
  /** Reverses a match so the line and the payment cash are unmatched again; repeatable. */
  readonly reverseBankMatch: (
    input: Schema.Codec.Encoded<typeof ReverseBankMatchInput>,
  ) => Effect.Effect<BankLineMatch, SettlementErrors.BankMatchNotFound | CommonFailure>
  /** Unmatched statement lines, unmatched payment cash, and the balances of one bank account. */
  readonly bankReconciliation: (
    input: Schema.Codec.Encoded<typeof BankReconciliationInput>,
  ) => Effect.Effect<BankReconciliation, CommonFailure>
}

export const SettlementService = Context.Service<SettlementService>("tumaata/SettlementService")
