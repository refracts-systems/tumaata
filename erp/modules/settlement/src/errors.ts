import * as Schema from "effect/Schema"

import { SignedAmount } from "../../../../framework/foundation/mod.ts"

const Uuid = Schema.String.check(Schema.isUUID())

export class PaymentTermAlreadyExists extends Schema.TaggedError<PaymentTermAlreadyExists>()(
  "PaymentTermAlreadyExists",
  { tenantId: Uuid, code: Schema.String },
) {}

export class PaymentTermNotFound extends Schema.TaggedError<PaymentTermNotFound>()(
  "PaymentTermNotFound",
  { tenantId: Uuid, paymentTermId: Uuid },
) {}

/** The party already has a payment term for the side, and the caller asked to keep it. */
export class PartyTermAlreadyAssigned extends Schema.TaggedError<PartyTermAlreadyAssigned>()(
  "PartyTermAlreadyAssigned",
  { tenantId: Uuid, partyId: Uuid, side: Schema.String },
) {}

/** Payment terms were assigned to a party the tenant does not have. */
export class PaymentTermPartyNotFound extends Schema.TaggedError<PaymentTermPartyNotFound>()(
  "PaymentTermPartyNotFound",
  { tenantId: Uuid, partyId: Uuid },
) {}

export class PaymentNotFound extends Schema.TaggedError<PaymentNotFound>()("PaymentNotFound", {
  tenantId: Uuid,
  paymentId: Uuid,
}) {}

export class AllocationExceedsPayment extends Schema.TaggedError<AllocationExceedsPayment>()(
  "AllocationExceedsPayment",
  { tenantId: Uuid, paymentId: Uuid, unallocated: Schema.String, requested: Schema.String },
) {}

/** A payment cannot be allocated before it exists. */
export class AllocationBeforePayment extends Schema.TaggedError<AllocationBeforePayment>()(
  "AllocationBeforePayment",
  { tenantId: Uuid, paymentId: Uuid, paymentDate: Schema.String, allocatedOn: Schema.String },
) {}

/** The document belongs to another party or legal entity, or to the other side of the ledger. */
export class AllocationMismatch extends Schema.TaggedError<AllocationMismatch>()(
  "AllocationMismatch",
  { tenantId: Uuid, paymentId: Uuid, invoiceId: Uuid },
) {}

/** The credit note or payment belongs to another party, entity, or side, or is itself a refund. */
export class RefundMismatch extends Schema.TaggedError<RefundMismatch>()("RefundMismatch", {
  tenantId: Uuid,
  claimId: Uuid,
  reason: Schema.Literals(["not_theirs", "later_than_refund"]),
}) {}

/** More is asked back than is left of the credit note or the payment. */
export class RefundExceedsClaim extends Schema.TaggedError<RefundExceedsClaim>()(
  "RefundExceedsClaim",
  { tenantId: Uuid, claimId: Uuid, available: Schema.String, requested: Schema.String },
) {}

/** The withheld amount leaves no cash in the payment, or is not allocated to documents. */
export class InvalidWithholding extends Schema.TaggedError<InvalidWithholding>()(
  "InvalidWithholding",
  { tenantId: Uuid, reason: Schema.Literals(["not_below_payment", "not_allocated"]) },
) {}

/** The statement file does not follow the import profile; nothing is imported. */
export class InvalidBankStatement extends Schema.TaggedError<InvalidBankStatement>()(
  "InvalidBankStatement",
  { row: Schema.Int, reason: Schema.String },
) {}

/** The opening balance plus the lines is not the closing balance; nothing is imported. */
export class BankStatementUnbalanced extends Schema.TaggedError<BankStatementUnbalanced>()(
  "BankStatementUnbalanced",
  { tenantId: Uuid, closing: SignedAmount, computed: SignedAmount },
) {}

export class InvalidBankAccountNumber extends Schema.TaggedError<InvalidBankAccountNumber>()(
  "InvalidBankAccountNumber",
  { tenantId: Uuid },
) {}

/** A file of the bank is not for this account; nothing is imported. It never says which numbers. */
export class BankFileRefused extends Schema.TaggedError<BankFileRefused>()("BankFileRefused", {
  tenantId: Uuid,
  reason: Schema.Literals([
    "no-account-number",
    "another-account",
    "several-accounts",
    "another-currency",
  ]),
}) {}

export class BankLineNotFound extends Schema.TaggedError<BankLineNotFound>()("BankLineNotFound", {
  tenantId: Uuid,
  lineId: Uuid,
}) {}

export class BankStatementNotFound extends Schema.TaggedError<BankStatementNotFound>()(
  "BankStatementNotFound",
  { tenantId: Uuid, statementId: Uuid },
) {}

/**
 * The line is a repeat or still suspected, so it cannot be matched; or it has an active match or was
 * never suspected, so it cannot be decided as a repeat.
 */
export class BankLineRepeatConflict extends Schema.TaggedError<BankLineRepeatConflict>()(
  "BankLineRepeatConflict",
  {
    tenantId: Uuid,
    lineId: Uuid,
    reason: Schema.Literals(["suspected", "repeated", "matched", "not_suspected"]),
  },
) {}

export class BankMatchNotFound extends Schema.TaggedError<BankMatchNotFound>()(
  "BankMatchNotFound",
  { tenantId: Uuid, matchId: Uuid },
) {}

/** The line and the payment belong to another legal entity or bank account, or the other direction. */
export class BankMatchMismatch extends Schema.TaggedError<BankMatchMismatch>()(
  "BankMatchMismatch",
  {
    tenantId: Uuid,
    lineId: Uuid,
    paymentId: Uuid,
    reason: Schema.Literals(["legal_entity", "bank_account", "direction"]),
  },
) {}

/** The amount is more than what is still unmatched on the line or on the payment's cash. */
export class BankMatchExceedsAvailable extends Schema.TaggedError<BankMatchExceedsAvailable>()(
  "BankMatchExceedsAvailable",
  {
    tenantId: Uuid,
    lineId: Uuid,
    paymentId: Uuid,
    available: Schema.String,
    requested: Schema.String,
  },
) {}

/** The chosen id already names a payment or a bank match with other content. */
export class SettlementIdInUse extends Schema.TaggedError<SettlementIdInUse>()(
  "SettlementIdInUse",
  {
    tenantId: Uuid,
    id: Uuid,
  },
) {}

/** The payment settles the document already; release it first to settle another amount. */
export class PaymentAlreadyAllocated extends Schema.TaggedError<PaymentAlreadyAllocated>()(
  "PaymentAlreadyAllocated",
  { tenantId: Uuid, paymentId: Uuid, invoiceId: Uuid },
) {}

/** The document cannot be taken off the payment; for the last two causes the whole payment is undone. */
export class AllocationReleaseRefused extends Schema.TaggedError<AllocationReleaseRefused>()(
  "AllocationReleaseRefused",
  {
    tenantId: Uuid,
    paymentId: Uuid,
    invoiceId: Uuid,
    reason: Schema.Literals([
      "not_allocated",
      "before_allocation",
      "reversed",
      "withheld",
      "posted_together",
    ]),
  },
) {}

/** The payment cannot be reversed this way: it was used later, given back, or reversed differently. */
export class PaymentReversalRefused extends Schema.TaggedError<PaymentReversalRefused>()(
  "PaymentReversalRefused",
  {
    tenantId: Uuid,
    paymentId: Uuid,
    reason: Schema.Literals(["before_use", "refunded", "already_reversed"]),
  },
) {}

/** The cash of the day is counted or closed; no payment through the drawer is dated on it (ADR-0193). */
export class CashDayClosed extends Schema.TaggedError<CashDayClosed>()("CashDayClosed", {
  tenantId: Uuid,
  legalEntityId: Uuid,
  closedThrough: Schema.String,
}) {}

/** The cash day cannot change this way as things stand. */
export class CashCloseInvalid extends Schema.TaggedError<CashCloseInvalid>()("CashCloseInvalid", {
  tenantId: Uuid,
  reason: Schema.String,
}) {}

export class CashCloseNotFound extends Schema.TaggedError<CashCloseNotFound>()(
  "CashCloseNotFound",
  { tenantId: Uuid, closeId: Uuid },
) {}

/** The legal entity has not named its cash drawer and bank account. */
export class CashDrawerNotConfigured extends Schema.TaggedError<CashDrawerNotConfigured>()(
  "CashDrawerNotConfigured",
  { tenantId: Uuid, legalEntityId: Uuid },
) {}

/** The bank account that a payment names, or should name, cannot be used (ADR-0262). */
export class PayeeAccountRefused extends Schema.TaggedError<PayeeAccountRefused>()(
  "PayeeAccountRefused",
  {
    tenantId: Uuid,
    partyId: Uuid,
    bankAccountId: Schema.NullOr(Uuid),
    /** Money to a supplier leaves a bank account without saying where it goes; or what it says cannot be. */
    reason: Schema.Literals(["missing", "not_theirs", "money_comes_in"]),
  },
) {}

/** The policy asks for an approval that this payment does not have (ADR-0258). */
export class PaymentApprovalRequired extends Schema.TaggedError<PaymentApprovalRequired>()(
  "PaymentApprovalRequired",
  {
    tenantId: Uuid,
    /** Null when the payment was named by no id, so that nobody could have approved it. */
    paymentId: Schema.NullOr(Uuid),
    /** The state of its request; null when nobody asked. */
    status: Schema.NullOr(Schema.Literals(["pending", "approved", "rejected"])),
  },
) {}

/**
 * The request under this payment id was made for something else: another payment, or a party that has a
 * new bank account since.
 */
export class PaymentRequestChanged extends Schema.TaggedError<PaymentRequestChanged>()(
  "PaymentRequestChanged",
  { tenantId: Uuid, paymentId: Uuid, requestId: Uuid },
) {}

/** Nobody asked for an approval of a payment with this id. */
export class PaymentRequestNotFound extends Schema.TaggedError<PaymentRequestNotFound>()(
  "PaymentRequestNotFound",
  { tenantId: Uuid, paymentId: Uuid },
) {}

/** More would be paid in advance than the purchase order is worth. */
export class AdvanceExceedsOrder extends Schema.TaggedError<AdvanceExceedsOrder>()(
  "AdvanceExceedsOrder",
  { tenantId: Uuid, orderId: Uuid, available: Schema.String, requested: Schema.String },
) {}
