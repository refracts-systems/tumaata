# Settlement Rules

> **Status:** Current rules owned by the Settlement module (ADR-0123). This file wins over ADR text
> for what the module does now. It covers payment terms, bank statements, reconciliation, and receipt withholding;
> ledger posting rules are owned by [`financial-ledger.md`](../../../docs/architecture/financial-ledger.md).

Each rule has an identifier that the test enforcing it names as `[ID]`, in a comment above the test
or in its title; `tests/architecture/modules.test.ts` fails when a rule has no such test or a test
names an unknown rule. A rule no test enforces says `unenforced`.

Why: [ADR-0102](../../../docs/decisions/0102-split-billing-and-settlement.md),
[ADR-0116](../../../docs/decisions/0116-import-bank-statements-and-record-receipt-withholding.md).

### `SET-TERM-1` A payment term keeps its code; its name and days can change

A term is unique by its uppercase code in a tenant (`PaymentTermAlreadyExists`). `changePaymentTerm`
(`settlement.payment_term.configure`) changes the name and the net days. Orders already confirmed
keep the terms frozen on them, and items without a recorded due date follow the new days
(`SET-AGING-1`). `listPaymentTerms` (`settlement.payment_term.read`) returns every term with the
number of parties on it per side.

### `SET-BANK-1` A bank statement has one profile and is rejected whole

UTF-8 CSV with the header `date,description,reference,amount`, RFC 4180 quoting, `YYYY-MM-DD` dates,
signed amounts with a dot and at most two decimals, no thousands separators (positive is money in,
negative is money out, zero rejected), a required description, blank
lines ignored, at most 5000 lines. A file that breaks the profile is rejected at its first failing
row and nothing is stored.

The same columns may come in two other forms (ADR-0183). In CSV separated by semicolons the amount may
use a decimal comma; an amount with three digits after its only separator is rejected, never read as
thousands. In the first sheet of an XLSX file the date may be a date cell; the rows are written as the
CSV above, and its checksum is that of this text.

Text that was not UTF-8, such as GBK, reaches the import with `U+FFFD` in place of its characters. That row
is rejected, because a stored line cannot be corrected.

### `SET-BANK-2` A statement is imported once and never changes

A SHA-256 checksum, unique per tenant, legal entity, and bank account, makes a repeated import return
the stored statement. A database trigger forbids updating or deleting statements and lines.

### `SET-BANK-3` Matching is manual, records only cash, and is reversed, not deleted

A match links an amount of a line to a payment of the same legal entity, bank account, and direction,
never above what is unmatched on the line or on the payment's cash (amount less withholding). A
client-chosen match id makes a retry return the recorded match. A match never changes a payment, an
allocation, or the ledger; `reverseBankMatch` marks it reversed, and reversing twice is safe. The
service locks the line, then the payment, and is the only supported writer.
The reconciliation report lists active matches for the selected legal entity and bank account, with
id-based pagination, so an authorized user can find a match to reverse. It includes each statement's
source name, line number, and reference, and supports paging the unmatched lines and payments.

Phase 5 outcome (2026-11-24): this rule stays on its PostgreSQL transaction (ADR-0124). Its staged
Alchemy model was removed on 2026-11-24; it is in git history at `f157dc5b`.

### `SET-WHT-1` A receipt may record withholding, allocated in the same command

The payment amount is the cash plus the withheld part. The journal debits the bank with the cash and
the named claim account with the withheld amount, and credits receivables with the whole amount. The
withheld amount is less than the amount and is allocated to documents in the same command; only
receipts carry withholding, and Settlement computes no rate.

### `SET-ALLOC-1` Allocations never exceed the unallocated payment

The allocations of one command sum to at most the payment's unallocated amount. One cent more fails
with `AllocationExceedsPayment` and changes nothing; allocating exactly the unallocated amount
succeeds.

### `SET-AGING-1` Aging uses the frozen due date where available

Aging and the overdue receivables report use the Billing due date when present. Items without
a recorded due date use the current terms assignment or immediate payment.
See [ADR-0154](../../../docs/decisions/0154-capture-invoice-facts-at-issuance.md).
