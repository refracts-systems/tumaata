import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"

import { accounts } from "./accounting.ts"
import { tenants } from "./auth.ts"
import { invoices } from "./billing.ts"
import { createdAt, id, money, numberText, updatedAt } from "./common.ts"
import { legalEntities, parties } from "./party.ts"

export const settlementSchema = pgSchema("settlement")

export const settlementSide = settlementSchema.enum("settlement_side", ["receivable", "payable"])
export const paymentDirection = settlementSchema.enum("payment_direction", ["incoming", "outgoing"])

/**
 * What the money is for (ADR-0200): it settles documents of the party, it is an advance for an order,
 * or it gives back what the other side paid too much.
 */
export const paymentPurpose = settlementSchema.enum("payment_purpose", [
  "settlement",
  "advance",
  "refund",
])

/** Payment terms decide due dates for aging (ADR-0102). */
export const paymentTerms = settlementSchema.table(
  "payment_terms",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    netDays: integer("net_days").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("payment_terms_tenant_id_id_key").on(table.tenantId, table.id),
    unique("payment_terms_tenant_code_key").on(table.tenantId, table.code),
    check("payment_terms_net_days_check", sql`${table.netDays} between 0 and 3650`),
    check(
      "payment_terms_code_check",
      sql`${table.code} = upper(btrim(${table.code})) and ${table.code} ~ '[^[:space:]]'`,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "payment_terms_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

export const partyPaymentTerms = settlementSchema.table(
  "party_payment_terms",
  {
    /** Names the assignment for imports; a changed term keeps it. */
    id: uuid("id")
      .notNull()
      .default(sql`uuidv7()`),
    tenantId: uuid("tenant_id").notNull(),
    partyId: uuid("party_id").notNull(),
    side: settlementSide("side").notNull(),
    paymentTermId: uuid("payment_term_id").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.partyId, table.side] }),
    unique("party_payment_terms_tenant_id_id_key").on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "party_payment_terms_party_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.paymentTermId],
      foreignColumns: [paymentTerms.tenantId, paymentTerms.id],
      name: "party_payment_terms_term_fkey",
    }),
  ],
)

/** Incoming receipts and outgoing payments; the unallocated amount stays on account. */
export const payments = settlementSchema.table(
  "payments",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    direction: paymentDirection("direction").notNull(),
    partyId: uuid("party_id").notNull(),
    number: text("number").notNull(),
    paymentDate: date("payment_date", { mode: "string" }).notNull(),
    amount: money("amount"),
    unallocatedAmount: money("unallocated_amount"),
    cashAccountId: uuid("cash_account_id"),
    journalEntryId: uuid("journal_entry_id").notNull(),
    /** Tax the payer withheld from this receipt: it settles receivables but is not cash received. */
    withheldAmount: money("withheld_amount").default("0"),
    /** The payer's withholding certificate number. */
    withholdingReference: text("withholding_reference"),
    /** The account that holds the withheld tax as a claim against the tax authority. */
    withholdingAccountId: uuid("withholding_account_id"),
    purpose: paymentPurpose("purpose").notNull().default("settlement"),
    /** The order an advance is for, as `<module>.<document>` and its id. */
    sourceType: text("source_type"),
    sourceId: uuid("source_id"),
    /** Null when it was recorded before tumaata kept who did (ADR-0199). */
    createdBy: text("created_by"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("payments_tenant_id_id_key").on(table.tenantId, table.id),
    index("payments_tenant_number_idx").on(table.tenantId, table.number),
    // The list, the newest first, and the fields that filter it (SET-LIST-1).
    index("payments_list_newest_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.paymentDate,
      table.id,
    ),
    index("payments_list_party_idx").on(table.tenantId, table.legalEntityId, table.partyId),
    index("payments_list_amount_idx").on(table.tenantId, table.legalEntityId, table.amount),
    index("payments_list_search_idx").using("gin", sql`system.search_vector(${numberText(table)})`),
    index("payments_list_rest_idx")
      .on(table.tenantId, table.legalEntityId, table.unallocatedAmount)
      .where(sql`${table.unallocatedAmount} > 0`),
    unique("payments_legal_entity_direction_number_key").on(
      table.tenantId,
      table.legalEntityId,
      table.direction,
      table.number,
    ),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "payments_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "payments_party_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.cashAccountId],
      foreignColumns: [accounts.tenantId, accounts.id],
      name: "payments_cash_account_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.withholdingAccountId],
      foreignColumns: [accounts.tenantId, accounts.id],
      name: "payments_withholding_account_fkey",
    }),
    check(
      "payments_amounts_check",
      sql`${table.amount} > 0 and ${table.unallocatedAmount} >= 0 and ${table.unallocatedAmount} <= ${table.amount}`,
    ),
    check(
      "payments_withholding_check",
      sql`${table.withheldAmount} >= 0 and ${table.withheldAmount} < ${table.amount}
        and (${table.withheldAmount} = 0) = (${table.withholdingReference} is null)
        and (${table.withheldAmount} = 0) = (${table.withholdingAccountId} is null)
        and (${table.withheldAmount} = 0 or ${table.direction} = 'incoming')`,
    ),
    check(
      "payments_purpose_check",
      sql`(${table.purpose} = 'advance') = (${table.sourceType} is not null)
        and (${table.sourceType} is null) = (${table.sourceId} is null)
        and (${table.purpose} <> 'refund' or ${table.unallocatedAmount} = 0)
        and (${table.purpose} = 'settlement' or ${table.withheldAmount} = 0)`,
    ),
    index("payments_source_idx").on(table.tenantId, table.sourceType, table.sourceId),
  ],
)

/** The one cash drawer of a legal entity, and the bank account its cash goes to (ADR-0193). */
export const cashDrawers = settlementSchema.table(
  "cash_drawers",
  {
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    drawerAccountId: uuid("drawer_account_id").notNull(),
    bankAccountId: uuid("bank_account_id").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.legalEntityId] }),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "cash_drawers_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.drawerAccountId],
      foreignColumns: [accounts.tenantId, accounts.id],
      name: "cash_drawers_drawer_account_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.bankAccountId],
      foreignColumns: [accounts.tenantId, accounts.id],
      name: "cash_drawers_bank_account_fkey",
    }),
    check("cash_drawers_accounts_check", sql`${table.drawerAccountId} <> ${table.bankAccountId}`),
  ],
)

/** A count of the drawer for a day, and what became of it (ADR-0193). */
export const cashCloses = settlementSchema.table(
  "cash_closes",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    /** The accounts at the time of the count; the drawer can be configured anew later. */
    drawerAccountId: uuid("drawer_account_id").notNull(),
    bankAccountId: uuid("bank_account_id").notNull(),
    expected: money("expected"),
    counted: money("counted"),
    reason: text("reason"),
    status: text("status", { enum: ["counted", "closed", "returned", "reopened"] })
      .notNull()
      .default("counted"),
    countedBy: text("counted_by").notNull(),
    decidedBy: text("decided_by"),
    reopenedBy: text("reopened_by"),
    decisionReason: text("decision_reason"),
    journalEntryId: uuid("journal_entry_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("cash_closes_tenant_id_id_key").on(table.tenantId, table.id),
    // One count at a time holds a day; a returned or reopened one lets it be counted again.
    uniqueIndex("cash_closes_held_day_key")
      .on(table.tenantId, table.legalEntityId, table.day)
      .where(sql`${table.status} in ('counted', 'closed')`),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "cash_closes_legal_entity_fkey",
    }),
    check(
      "cash_closes_difference_check",
      sql`${table.counted} >= 0 and (${table.counted} = ${table.expected} or ${table.reason} is not null)`,
    ),
    // A difference is closed only by a second person.
    check(
      "cash_closes_decision_check",
      sql`(${table.decidedBy} is null or ${table.decidedBy} <> ${table.countedBy} or ${table.status} = 'returned')
      and (${table.status} <> 'closed' or ${table.counted} = ${table.expected} or ${table.decidedBy} is not null)
      and (${table.status} not in ('returned', 'reopened') or ${table.decisionReason} is not null)`,
    ),
  ],
)

export const paymentAllocations = settlementSchema.table(
  "payment_allocations",
  {
    tenantId: uuid("tenant_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    /** Names this use at the document; the payment's own id for a use from before ADR-0216. */
    id: uuid("id").notNull(),
    amount: money("amount"),
    /** The business date the payment was allocated, so unallocated payments can be aged as of any date. */
    allocatedOn: date("allocated_on", { mode: "string" }).notNull(),
    /** What moved an advance to the document; other payments posted there when they were recorded. */
    journalEntryId: uuid("journal_entry_id"),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.paymentId, table.invoiceId, table.id] }),
    foreignKey({
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
      name: "payment_allocations_payment_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
      name: "payment_allocations_invoice_fkey",
    }),
    check("payment_allocations_amount_check", sql`${table.amount} > 0`),
  ],
)

/**
 * An allocation that was taken back: the document is open again and the payment has the amount left,
 * from this day on (ADR-0216). The allocation stays as it was recorded.
 */
export const allocationReleases = settlementSchema.table(
  "allocation_releases",
  {
    tenantId: uuid("tenant_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    allocationId: uuid("allocation_id").notNull(),
    releasedOn: date("released_on", { mode: "string" }).notNull(),
    reason: text("reason").notNull(),
    /** What moved an advance back; other payments never left the account of the documents. */
    journalEntryId: uuid("journal_entry_id"),
    releasedBy: text("released_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({
      columns: [table.tenantId, table.paymentId, table.invoiceId, table.allocationId],
    }),
    foreignKey({
      columns: [table.tenantId, table.paymentId, table.invoiceId, table.allocationId],
      foreignColumns: [
        paymentAllocations.tenantId,
        paymentAllocations.paymentId,
        paymentAllocations.invoiceId,
        paymentAllocations.id,
      ],
      name: "allocation_releases_allocation_fkey",
    }),
    check("allocation_releases_reason_check", sql`${table.reason} ~ '[^[:space:]]'`),
  ],
)

/**
 * A payment that turned out not to be: a cheque that bounced, or a wrong entry (ADR-0209). It undoes the
 * whole payment on its own day; the payment and its allocations stay as they were recorded.
 */
export const paymentReversals = settlementSchema.table(
  "payment_reversals",
  {
    tenantId: uuid("tenant_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    reversedOn: date("reversed_on", { mode: "string" }).notNull(),
    reason: text("reason").notNull(),
    journalEntryId: uuid("journal_entry_id").notNull(),
    reversedBy: text("reversed_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.paymentId] }),
    foreignKey({
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
      name: "payment_reversals_payment_fkey",
    }),
    check("payment_reversals_reason_check", sql`${table.reason} ~ '[^[:space:]]'`),
  ],
)

/**
 * The payment an approval was asked for (SET-APPROVE-1). The approval covers this content only. Rows are
 * never changed; an approval request is Approvals' own, so it has no key here.
 */
export const paymentRequests = settlementSchema.table(
  "payment_requests",
  {
    tenantId: uuid("tenant_id").notNull(),
    approvalRequestId: uuid("approval_request_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    paymentDate: date("payment_date", { mode: "string" }).notNull(),
    /** Everything else the payment states, written the same way every time. */
    content: text("content").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.approvalRequestId] }),
    index("payment_requests_payment_idx").on(table.tenantId, table.paymentId),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "payment_requests_legal_entity_fkey",
    }),
    check("payment_requests_content_check", sql`${table.content} <> ''`),
  ],
)

/**
 * The bank account of the party that a payment went to, as it was on that day (ADR-0262). A row never changes.
 * The account itself belongs to Party, which may correct or drop it, so there is no key to it.
 */
export const paymentPayees = settlementSchema.table(
  "payment_payees",
  {
    tenantId: uuid("tenant_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    bankAccountId: uuid("bank_account_id").notNull(),
    bankName: text("bank_name").notNull(),
    accountNumber: text("account_number").notNull(),
    accountHolder: text("account_holder").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.paymentId] }),
    index("payment_payees_account_idx").on(table.tenantId, table.bankAccountId),
    foreignKey({
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
      name: "payment_payees_payment_fkey",
    }),
  ],
)

/** What a refund gives back: the open rest of a credit note, or money that was not used (ADR-0200). */
export const refundClaims = settlementSchema.table(
  "refund_claims",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    refundId: uuid("refund_id").notNull(),
    creditNoteId: uuid("credit_note_id"),
    paymentId: uuid("payment_id"),
    amount: money("amount"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("refund_claims_credit_note_key").on(table.tenantId, table.refundId, table.creditNoteId),
    unique("refund_claims_payment_key").on(table.tenantId, table.refundId, table.paymentId),
    index("refund_claims_payment_idx").on(table.tenantId, table.paymentId),
    foreignKey({
      columns: [table.tenantId, table.refundId],
      foreignColumns: [payments.tenantId, payments.id],
      name: "refund_claims_refund_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.creditNoteId],
      foreignColumns: [invoices.tenantId, invoices.id],
      name: "refund_claims_credit_note_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
      name: "refund_claims_paid_fkey",
    }),
    check(
      "refund_claims_check",
      sql`${table.amount} > 0 and num_nonnulls(${table.creditNoteId}, ${table.paymentId}) = 1
        and ${table.paymentId} is distinct from ${table.refundId}`,
    ),
  ],
)

/**
 * One imported bank statement file. The checksum of the file content and its balances makes a
 * repeated import return this statement instead of creating a second one (ADR-0116, ADR-0215).
 */
export const bankStatements = settlementSchema.table(
  "bank_statements",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    bankAccountId: uuid("bank_account_id").notNull(),
    sourceName: text("source_name").notNull(),
    checksum: text("checksum").notNull(),
    /** The balances the bank states for whole days, all four or none (ADR-0215). */
    periodFrom: date("period_from", { mode: "string" }),
    periodTo: date("period_to", { mode: "string" }),
    openingBalance: numeric("opening_balance", { precision: 24, scale: 2 }),
    closingBalance: numeric("closing_balance", { precision: 24, scale: 2 }),
    importedBy: text("imported_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("bank_statements_tenant_id_id_key").on(table.tenantId, table.id),
    unique("bank_statements_checksum_key").on(
      table.tenantId,
      table.legalEntityId,
      table.bankAccountId,
      table.checksum,
    ),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "bank_statements_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.bankAccountId],
      foreignColumns: [accounts.tenantId, accounts.id],
      name: "bank_statements_bank_account_fkey",
    }),
    check(
      "bank_statements_balances_check",
      sql`num_nulls(${table.periodFrom}, ${table.periodTo}, ${table.openingBalance}, ${table.closingBalance}) in (0, 4)
        and ${table.periodFrom} <= ${table.periodTo}`,
    ),
    check("bank_statements_checksum_check", sql`${table.checksum} ~ '^[0-9a-f]{64}$'`),
  ],
)

/** A statement line as the bank reported it: immutable evidence. A positive amount is money in. */
export const bankStatementLines = settlementSchema.table(
  "bank_statement_lines",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    statementId: uuid("statement_id").notNull(),
    lineNumber: integer("line_number").notNull(),
    bookingDate: date("booking_date", { mode: "string" }).notNull(),
    description: text("description").notNull(),
    reference: text("reference"),
    amount: money("amount"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("bank_statement_lines_tenant_id_id_key").on(table.tenantId, table.id),
    unique("bank_statement_lines_number_key").on(
      table.tenantId,
      table.statementId,
      table.lineNumber,
    ),
    foreignKey({
      columns: [table.tenantId, table.statementId],
      foreignColumns: [bankStatements.tenantId, bankStatements.id],
      name: "bank_statement_lines_statement_fkey",
    }),
    check("bank_statement_lines_amount_check", sql`${table.amount} <> 0`),
    check("bank_statement_lines_number_check", sql`${table.lineNumber} > 0`),
  ],
)

/**
 * A ledger bank account of a legal entity that has statements. Imports and decisions about repeated
 * lines lock its row, so two overlapping files cannot both count as new (ADR-0184).
 */
export const bankAccounts = settlementSchema.table(
  "bank_accounts",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    bankAccountId: uuid("bank_account_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("bank_accounts_scope_key").on(table.tenantId, table.legalEntityId, table.bankAccountId),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "bank_accounts_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.bankAccountId],
      foreignColumns: [accounts.tenantId, accounts.id],
      name: "bank_accounts_account_fkey",
    }),
  ],
)

/**
 * The number that the bank gives to an account. A file of the bank is taken only when it names this
 * number. The newest row counts, and none changes (ADR-0234).
 */
export const bankAccountNumbers = settlementSchema.table(
  "bank_account_numbers",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    bankAccountId: uuid("bank_account_id").notNull(),
    number: text("number").notNull(),
    recordedBy: text("recorded_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.legalEntityId, table.bankAccountId],
      foreignColumns: [
        bankAccounts.tenantId,
        bankAccounts.legalEntityId,
        bankAccounts.bankAccountId,
      ],
      name: "bank_account_numbers_bank_account_fkey",
    }),
    index("bank_account_numbers_bank_account_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.bankAccountId,
      table.id,
    ),
    check("bank_account_numbers_number_check", sql`${table.number} ~ '^[0-9A-Z]{5,34}$'`),
  ],
)

/**
 * A line the import suspects to repeat a line of an earlier statement. It stays suspected until a
 * person decides; the line itself never changes (ADR-0184).
 */
export const bankLineRepeats = settlementSchema.table(
  "bank_line_repeats",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    lineId: uuid("line_id").notNull(),
    /** The earlier line it seems to repeat, shown to the person who decides. */
    earlierLineId: uuid("earlier_line_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("bank_line_repeats_line_key").on(table.tenantId, table.lineId),
    foreignKey({
      columns: [table.tenantId, table.lineId],
      foreignColumns: [bankStatementLines.tenantId, bankStatementLines.id],
      name: "bank_line_repeats_line_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.earlierLineId],
      foreignColumns: [bankStatementLines.tenantId, bankStatementLines.id],
      name: "bank_line_repeats_earlier_line_fkey",
    }),
    check("bank_line_repeats_other_line_check", sql`${table.lineId} <> ${table.earlierLineId}`),
  ],
)

/** What a person decided about a suspected line. The decision with the highest number counts. */
export const bankLineRepeatDecisions = settlementSchema.table(
  "bank_line_repeat_decisions",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    lineId: uuid("line_id").notNull(),
    decisionNumber: integer("decision_number").notNull(),
    /** True for a repeat, false for a separate transaction. */
    repeated: boolean("repeated").notNull(),
    decidedBy: text("decided_by").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("bank_line_repeat_decisions_number_key").on(
      table.tenantId,
      table.lineId,
      table.decisionNumber,
    ),
    foreignKey({
      columns: [table.tenantId, table.lineId],
      foreignColumns: [bankLineRepeats.tenantId, bankLineRepeats.lineId],
      name: "bank_line_repeat_decisions_repeat_fkey",
    }),
    check("bank_line_repeat_decisions_number_check", sql`${table.decisionNumber} > 0`),
  ],
)

/**
 * A manual match of a statement line to the cash of a payment. A reversed match stays as history
 * and stops counting.
 */
export const bankLineMatches = settlementSchema.table(
  "bank_line_matches",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    lineId: uuid("line_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    amount: money("amount"),
    matchedBy: text("matched_by").notNull(),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversedBy: text("reversed_by"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("bank_line_matches_tenant_id_id_key").on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.lineId],
      foreignColumns: [bankStatementLines.tenantId, bankStatementLines.id],
      name: "bank_line_matches_line_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
      name: "bank_line_matches_payment_fkey",
    }),
    check("bank_line_matches_amount_check", sql`${table.amount} > 0`),
    check(
      "bank_line_matches_reversal_check",
      sql`(${table.reversedAt} is null) = (${table.reversedBy} is null)`,
    ),
  ],
)
