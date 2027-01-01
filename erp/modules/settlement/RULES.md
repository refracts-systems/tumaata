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
keep the terms frozen on them, supplier bills already posted keep their due date
(`BIL-BILL-8`), and items without a recorded due date follow the new days
(`SET-AGING-1`). The change keeps its reason
([ADR-0277](../../../docs/decisions/0277-keep-why-a-rule-changed.md)). `listPaymentTerms` (`settlement.payment_term.read`) returns every term with the
number of parties on it per side.

### `SET-TERM-2` A party has one payment term per side, and an import never replaces it

`assignPartyTerm` (`settlement.payment_term.configure`) sets the term of a party for `receivable` or
`payable` and replaces an earlier one. With `onlyIfNone` it fails with `PartyTermAlreadyAssigned` instead;
the import uses that, so the first term it brings needs no reason. Every other change of a party's term keeps its reason
(ADR-0277). `clearPartyTerm` (same capability) takes the party off its term; new orders of
a customer without one are due at once, and confirmed orders keep their terms. `listPartyTerms` (`settlement.payment_term.read`) returns the terms of given parties.
Why: [ADR-0115](../../../docs/decisions/0115-stage-and-apply-csv-imports-in-an-onboarding-module.md).

### `SET-BANK-1` A bank statement has one profile and is rejected whole

UTF-8 CSV with the header `date,description,reference,amount`, RFC 4180 quoting, `YYYY-MM-DD` dates,
signed amounts with a dot and at most two decimals, no thousands separators (positive is money in,
negative is money out, zero rejected), a required description, blank
lines ignored, at most 5000 lines, and at least one unless the statement has balances. A file that breaks the profile is rejected at its first failing
row and nothing is stored.

The same columns may come in two other forms (ADR-0183). In CSV separated by semicolons the amount may
use a decimal comma; an amount with three digits after its only separator is rejected, never read as
thousands. In the first sheet of an XLSX file the date may be a date cell; the rows are written as the
CSV above, and its checksum is that of this text.

Text that was not UTF-8, such as GBK, reaches the import with `U+FFFD` in place of its characters. That row
is rejected, because a stored line cannot be corrected.

### `SET-BANK-2` A statement is imported once and never changes

A SHA-256 checksum of the text and its balances, unique per tenant, legal entity, and bank account, makes
a repeated import return the stored statement. Two quiet days have the same empty text and are told apart
by their balances. A database trigger forbids updating or deleting statements and lines.

### `SET-BANK-3` Matching is manual, records only cash, and is reversed, not deleted

A match links an amount of a line to a payment of the same legal entity, bank account, and direction,
never above what is unmatched on the line or on the payment's cash (amount less withholding). A
client-chosen match id makes a retry return the recorded match; an id of a match of another line,
payment, or amount is refused (`SettlementIdInUse`). A match never changes a payment, an
allocation, or the ledger; `reverseBankMatch` marks it reversed, and reversing twice is safe. The
service locks the line, then the payment, and is the only supported writer.
The reconciliation report lists active matches for the selected legal entity and bank account, with
id-based pagination, so an authorized user can find a match to reverse. It includes each statement's
source name, line number, and reference, and supports paging the unmatched lines and payments.

Phase 5 outcome (2026-11-24): this rule stays on its PostgreSQL transaction (ADR-0124). Its staged
Alchemy model was removed on 2026-11-24; it is in git history at `f157dc5b`.

### `SET-BANK-4` A line that repeats an earlier statement is suspected, and a person decides

A new statement is compared with the stored lines of its legal entity and bank account that nobody
confirmed as repeats, so a line that is still suspected counts too. For each booking date and signed amount, as many new lines are suspected as there are
such stored lines: lines with the same description and reference first, the rest in file order. Lines of
one file are never compared with each other, and no line is dropped (ADR-0184).

A suspected line cannot be matched, and the reconciliation report leaves it out of the unmatched lines and
counts it apart. `decideBankRepeats` (`settlement.bank_statement.reconcile`) records that it is a repeat or
a separate transaction, for one line or for every open line of a statement. A separate transaction can be
matched and counts for later files; a repeat stays out of the unmatched lines. A decision about one line
can be changed; each change is a new record. A line with an active match cannot become a repeat.
`listBankRepeats` (`settlement.report.read`) lists them with the earlier line, by status.

Imports and decisions lock the bank account, so overlapping files cannot both count as new. Lines stored
before 2026-12-23 are compared with, but not marked themselves.

### `SET-BANK-5` Balances must add up, and a gap between statements is shown

A statement may state the opening balance of its first day and the closing balance of its last day, for
whole days. The opening balance plus the lines is the closing balance (`BankStatementUnbalanced`), every
line is dated on one of those days, and nothing is stored otherwise. Only such a statement may have no lines.

`bankReconciliation` shows a gap where a statement opens with another balance than an earlier one leads to.
The earlier one starts before it and reaches furthest; when it goes on past that day, only its lines before
the day count. So a month does not contradict its own days, and files may come in any order. The newest
statement of the same days replaces the balances of the others. It also shows the last balance of the bank
beside the ledger balance of that day, and how many statements have no balances. Why:
[ADR-0215](../../../docs/decisions/0215-state-the-balances-of-a-bank-statement.md).
Enforced by: `src/bank-balances.ts`; `tests/chains/bank-balances.postgres.test.ts`.

### `SET-BANK-6` A file of the bank names the account it is for

`importBankFile` (`settlement.bank_statement.import`) reads MT940. The number of the bank account must be recorded
first (`settlement.bank_account.configure`). The file is refused (`BankFileRefused`) without a recorded number, or
when it names another account, several accounts, or a currency that is not the base currency. Spaces, dots, dashes, and a BIC before
the number make no difference. An error never repeats a number. A number is never changed or deleted; the
newest counts.

Nothing in a file is guessed: an amount without a decimal comma, more than two decimals, and a missing part of a
long statement refuse it. The statements of a file are stored together or not at all, each with its balances
(`SET-BANK-5`), and from there every rule for a statement holds. It covers the days from its first line to its
closing balance. Why: [ADR-0234](../../../docs/decisions/0234-read-mt940-as-banks-publish-it.md).

### `SET-WHT-1` A receipt may record withholding, allocated in the same command

The payment amount is the cash plus the withheld part. The journal debits the bank with the cash and
the named claim account with the withheld amount, and credits receivables with the whole amount. The
withheld amount is less than the amount and is allocated to documents in the same command; only
receipts carry withholding, and Settlement computes no rate.

### `SET-ALLOC-1` Allocations never exceed the unallocated payment

The allocations of one command sum to at most the payment's unallocated amount. One cent more fails
with `AllocationExceedsPayment` and changes nothing; allocating exactly the unallocated amount
succeeds.

### `SET-ADV-1` An advance is held apart until a document uses it

`receiveForSalesOrder` (`settlement.payment.receive`) and `payForPurchaseOrder` (`settlement.payment.make`)
record money for a confirmed order before its invoice. It is posted to `customer_advance`, a liability, or
to `supplier_advance`, an asset, and not to the receivables or payables; aging therefore leaves it out, and
the customer statement shows it. Advances paid for one purchase order never exceed the order with its tax
(`AdvanceExceedsOrder`).

Allocating an advance to a document of the party moves that much from the advance account to the control
account on the day of the allocation (`settlement.advance_use`). Nothing uses an advance by itself. The
tax that an advance causes is not posted here; it belongs to the localization.
Why: [ADR-0200](../../../docs/decisions/0200-keep-each-sales-obligation-as-its-own-fact.md).
Enforced by: `src/order-advances-service.ts`; `tests/chains/order-advances.postgres.test.ts`.

### `SET-REFUND-1` A refund gives back only what is left, and says of what

`refund` pays out to a customer (`settlement.refund.pay`) or takes in from a supplier
(`settlement.payment.receive`). It names each open credit note and each payment it gives back, with an
amount; its own amount is their sum. All of them belong to the party and the legal entity and are not dated
later (`RefundMismatch`), and none gives more than is left of it (`RefundExceedsClaim`), also when two
refunds run at once. An advance is taken from the advance account, everything else from the control account.

PostgreSQL keeps, for each payment, unallocated = amount - allocations - refunds of it, and for a refund,
amount = the sum of what it names. Claims never change.
Why: [ADR-0200](../../../docs/decisions/0200-keep-each-sales-obligation-as-its-own-fact.md).
Enforced by: `src/service.ts`; `settlement.assert_payment_balance`;
`tests/chains/order-advances.postgres.test.ts`.

### `SET-REV-1` A payment is undone as a whole, on its own day, and nothing is deleted

`reversePayment` (`settlement.payment.reverse`) undoes a receipt, a supplier payment, an advance, or a refund
that bounced or was recorded wrongly. It has a day and a reason. The journal is the opposite of what the
payment and the uses of an advance posted, on the same accounts. The documents it settled, the credit notes, and
the payments it gave back are open again from that day; reports for an earlier day still count the payment.

The day is not before the payment or its last use (`before_use`). A payment that a refund gave back is
undone after that refund (`refunded`). The same request again returns the reversed payment, and another one is
refused (`already_reversed`). A counted cash day stays as it is (`CashDayClosed`).

A reversed payment also matches a bank line of the other direction, for money that came and went. Reconciliation
asks for the second line only when the first is matched.
Why: [ADR-0209](../../../docs/decisions/0209-undo-a-payment-as-a-whole.md).
Enforced by: `src/payment-reversals.ts`; `settlement.assert_payment_balance`; `settlement.assert_bank_match`;
`tests/chains/payment-reversals.postgres.test.ts`.

### `SET-REL-1` A document is taken off a payment that stays

`releaseAllocation` undoes one allocation with a day and a reason, by whoever may allocate the payment. The
document is open again and the amount is left of the payment. Money that was held as an advance goes back
to the advances; for any other payment nothing is posted, because its amount never left the account. The
allocation stays as recorded and the payment shows it under `released`.

The day is not before the allocation (`before_allocation`). A payment with withheld tax (`withheld`) and one
that was reversed (`reversed`) keep their documents. A payment settles a document once at a time
(`PaymentAlreadyAllocated`), so another amount is a release and a new allocation. The same request again
returns the payment. Why: [ADR-0216](../../../docs/decisions/0216-take-one-document-off-a-payment.md).
Enforced by: `src/allocation-releases.ts`; `settlement.assert_payment_balance`;
`tests/chains/payment-reversals.postgres.test.ts`.

### `SET-PAY-1` A repeated payment id returns the recorded payment

An id of a payment with another direction, legal entity, party, date, or amount is refused
(`SettlementIdInUse`). Allocations are not compared: the reply shows them.

### `SET-APPROVE-1` Money to a supplier waits for the approval that the policy asks for

A payment (`makePayment`) and an advance for a purchase order (`payForPurchaseOrder`) are the approval subject
`settlement.payment`. Beside the amount, a step can test `payee` (`known`, or `new` when this legal entity never paid
the party, or only by payments that were undone) and `bank_account` (`settled`, `changed` when it was not
paid before and is newer than the last payment or replaces the account that was paid, `unconfirmed` when no second
person confirmed it). The account is the one the payment names (`SET-PAYEE-2`); without a name every account of the
party counts. Without a step that covers it, the payment is
recorded at once. Otherwise it fails with `PaymentApprovalRequired`, and nothing has a number or a journal yet.

`requestPayment` and `requestForPurchaseOrder` (`settlement.payment.make`) ask first, under the id that the payment gets
later. They refuse what could not be recorded as things stand. The requester does not decide, nor does the person who
entered an account that nobody confirmed. `getPaymentRequest` (`settlement.report.read`) shows the approver what was
asked. A refund to a customer is not covered.
Why: [ADR-0258](../../../docs/decisions/0258-approve-a-payment-before-it-is-recorded.md).
Enforced by: `src/payment-approvals.ts`; `tests/chains/payment-approvals.postgres.test.ts`.

### `SET-APPROVE-2` An approval stands for one payment to the bank accounts of that moment

The party, amount, cash account, order, and allocations are those that were asked, and the day is the one asked or a later
one. The named bank account has the same bank, number, and holder; without a name the party has the same accounts. It gives no more reason to look than it did then. Anything else fails with
`PaymentRequestChanged`: the payment is asked for again under a new id, or after the request is withdrawn.
PostgreSQL refuses to change what was asked. The approver can take the approval back until the payment is recorded
([ADR-0276](../../../docs/decisions/0276-let-an-approver-take-back-a-decision-until-it-is-used.md)).

### `SET-PAYEE-1` A payment to an account the payer entered is found, and a second person confirms the account

`PayeeAccountCheckService.paymentsToOwnEntry` (`settlement.report.read` and `party.read`) lists the outgoing
payments of a period made by the person who had entered a bank account of the paid party before that. It
reads the documents, so it also finds what an exception to a duty rule allowed. Of a payment that names its bank
account only that one counts; of any other, every account that person had entered for the party is shown.

While nobody has confirmed such an account, the party is a situation (`payee_account_unconfirmed`, high) for
whoever may confirm it (`party.party_bank_account.confirm`). Party refuses the person who entered it. A
payment is held back only when an approval policy asks for it (`SET-APPROVE-1`), and one recorded before 2026-12-24 names no person and is not found.
Enforced by: `src/payee-account-check.ts` and `../party/src/contact-book.ts`; `tests/chains/payee-account-check.postgres.test.ts`.
See [ADR-0199](../../../docs/decisions/0199-compose-access-from-scope-time-and-exception.md).

### `SET-PAYEE-2` A payment names the bank account it goes to, and keeps it as it was

`payeeAccountId` on a payment, an advance for a purchase order, a refund, and a request for one names a bank account of
the paid party. Money to a supplier out of an account that has bank statements, or that the cash of a drawer is brought
to, must name one; cash from a drawer needs none. `PayeeAccountRefused` says why it is refused: `missing`, `not_theirs`,
or `money_comes_in`. A request that leaves the cash account to the posting rule learns it when the payment is recorded. The bank, number, and holder are copied to the payment, and PostgreSQL refuses to change the copy, so
a later correction in Party does not rewrite where the money went. The same payment id with another account is
`SettlementIdInUse`.

`listPayeeAccounts` (`settlement.payment.make`) shows the accounts to choose from and proposes the one that was paid last,
or else the only confirmed one. A proposal is never filled in by the system on its own.
Why: [ADR-0262](../../../docs/decisions/0262-name-the-bank-account-a-payment-goes-to.md).
Enforced by: `src/payees.ts`; `settlement.protect_payment_payee`; `tests/chains/payment-payees.postgres.test.ts`.

### `SET-READ-1` Payments and reports are read in their own legal entity

`settlement.report.read` can be given for one legal entity
([ADR-0187](../../../docs/decisions/0187-limit-role-grants-to-a-legal-entity.md)). A report of another
entity is refused, and a search by number or id leaves its payments out. Aging, overdue documents, and
the customer statement also read billing documents, so they need `billing.document.read` in the same
entity. Payment terms are shared by the tenant and need a tenant-wide grant.

### `SET-LIST-1` Payments are listed by page and by field

`PaymentList` lists the payments of one legal entity, in and out, the newest first, for `settlement.report.read`. A page
continues after its last payment. They filter by party, direction, purpose, day, amount, the amount no document has
used, and whether there is such a rest. Its views follow `BIL-LIST-4`, with `settlement.list_view.configure`.
Why: [ADR-0288](../../../docs/decisions/0288-filter-every-list-from-fields-its-owner-declares.md).
Enforced by: `src/payment-list.ts`; `tests/chains/document-lists.postgres.test.ts`,
`tests/chains/limited-billing-reads.postgres.test.ts`.

### `SET-ENT-1` Payments and bank statements belong to one legal entity

The capabilities to receive, make, and allocate payments and to import and reconcile bank statements can
be given for one legal entity ([ADR-0187](../../../docs/decisions/0187-limit-role-grants-to-a-legal-entity.md)).
A match belongs to the entity of its payment, which is also that of its bank line. Repeating a payment or
a match by its id needs the capability in the entity it was recorded in, and for a payment also in its
direction. Allocating reads and settles the documents, so it needs `billing.document.read` and
`billing.settlement.apply` in the same entity.
Enforced by: `src/service.ts` and `src/bank-repeats.ts`;
`tests/chains/limited-billing-commands.postgres.test.ts`.

### `SET-AGING-1` Aging uses the frozen due date where available

Aging and the overdue report use the Billing due date when present. Every supplier bill has one, and
so has a customer invoice with an issued snapshot. Items without a recorded due date use the current
terms assignment or immediate payment.
See [ADR-0154](../../../docs/decisions/0154-capture-invoice-facts-at-issuance.md) and
[ADR-0289](../../../docs/decisions/0289-keep-the-due-date-of-a-supplier-bill.md).

### `SET-CASH-1` A cash day is counted once, and a difference needs a second person

A legal entity has at most one cash drawer: the account its cash is kept in and the bank account it is
deposited to. A count names a day that has begun in the entity's time zone and is after the last closed
one. The expected amount is the ledger balance of the drawer account at the end of that day. When the
cash agrees, the day closes at once and the deposit is posted. When it differs, the count needs a reason
and waits until somebody other than the counter approves or returns it. Approving posts the deposit and
puts the difference on the `cash_over_short` posting role. As for a payment, whoever causes the posting
also needs `accounting.document_journal.post`.

A counted or closed day holds: a payment through the drawer account dated on it or before it is refused
(`CashDayClosed`), and so is a manual journal on that account (`AccountDayClosed`), which Accounting asks
through its port `AccountDays`. A returned count releases the day. Only the last closed day can be reopened, with a
reason; its posting stays, and the next count takes the cash received since.
Enforced by: `src/cash-closes.ts`, `src/cash-days.ts`, and `src/account-days.ts`; `tests/chains/cash-close.postgres.test.ts`.
See [ADR-0193](../../../docs/decisions/0193-close-cash-days-per-legal-entity.md).
