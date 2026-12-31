# What a Screen Says When a Rule Refuses

> **Status:** Design input for the screens of the web application, checked against the error names and
> rules in the code on 24 December 2026. The module's `RULES.md` owns the behavior; this page only says
> what a person needs to see.
>
> **Related:** [`company-org-charts.md`](./company-org-charts.md) ·
> [`roles-and-duties.md`](./roles-and-duties.md) ·
> [`../architecture/design-system.md`](../architecture/design-system.md)

A refusal is a normal answer, not a failure. The screen names the business reason and the next step, and
never shows SQL, a SQLSTATE, or a driver error. An action a person may not take is hidden or explained;
it is not shown disabled without a reason.

## Sales

| Situation | Answer of the system | What the screen does | Rule |
| --- | --- | --- | --- |
| Orders of another customer on one delivery note | `DeliveryOrdersOfOneCustomer` | Name the order; its goods need their own delivery note | `SAL-DLV-3` |
| Lines of two orders in one return | `ReturnOfOneOrder` | Offer one return for each order | `SAL-RET-1` |
| More delivered than ordered, also by two deliveries at once | `DeliveryExceedsOrder` | Show what is still open and offer to reload; "partly delivered" is computed, not a status | `SAL-DLV-1` |
| Confirming again with the same key | the recorded result | Pressing the button twice is safe | `SAL-ORDER-2` |
| Confirming again with another key | `SalesOrderConfirmationIdempotencyConflict` | Show a conflict, not a general error | `SAL-ORDER-2` |
| Confirming or cancelling in the wrong status | `SalesOrderInvalidState` | Offer cancel only on a confirmed order; read the order again after a lost answer | `SAL-ORDER-1`, `SAL-ORDER-2` |
| Credit limit exceeded, also by two orders at once | `CreditLimitExceeded` | Show open receivables, orders not yet invoiced, and the limit | `SAL-CREDIT-1`, `SAL-CREDIT-2` |
| Quotation in the wrong status | `QuotationInvalidState` | Reload the quotation | `SAL-QUOT-2` |
| No price for a line | `ProductPriceNotFound` | Ask for a price or a price list | `SAL-QUOT-1` |
| Customer without a party role and legal entity | `CustomerLegalEntityRequired` | Lead to creating the customer from a party | `SAL-CUST-2` |

## Procurement

| Situation | Answer of the system | What the screen does | Rule |
| --- | --- | --- | --- |
| Released without an approval, or with one for another amount | `PurchaseOrderApprovalRequired` | Say which: missing, waiting, or another amount | `PRC-REL-1` |
| The requester decides | `SelfApprovalForbidden` | Say why, and name who can decide | `PRC-REL-1` |
| Deciding, or asking again, while a question waits for its answer | `ApprovalQuestionOpen` | Show the question and who asked it; the person who asked can take it back | ADR-0257 |
| Answering a question that was taken back or decided on | `ApprovalQuestionClosed` | Say how it ended; the text stays in the field until the person leaves | ADR-0257 |
| No supplier price | `SupplierPriceNotFound` | Ask for a price on the line | `PRC-DRAFT-1` |
| Orders of another supplier on one receipt | `ReceiptOrdersOfOneSupplier` | Name the order; its goods need their own receipt | `PRC-VRCPT-2` |
| More received than ordered | `PurchaseReceiptQuantityExceeded` | Show what may still be received | `PRC-VRCPT-1` |
| More returned than received | `PurchaseReturnExceedsReceipt` | Show what may still be returned | `PRC-RET-1` |

## Billing and payments

| Situation | Answer of the system | What the screen does | Rule |
| --- | --- | --- | --- |
| Nothing left to invoice, also for the slower of two invoices | `NothingToInvoice` | Say that every delivery is invoiced | `BIL-INV-1` |
| A bill line that is not on the order | `BillLineNotOnOrder` | Name the line and offer the lines of the order | `BIL-BILL-1` |
| Orders of another supplier on one bill | `BillOrdersOfOneSupplier` | Name the order and offer the orders of this supplier | `BIL-BILL-7` |
| Paying a bill that differs from its order or looks like another | `BillPaymentHeld` | Show the difference or the other bill, and who decides; receiving the goods ends it too | `BIL-BILL-2`, `BIL-SET-1` |
| Asking to pay a held bill when no policy covers it | `BillVariancePolicyMissing` | Say that nobody is named to decide, and who can set the policy | `BIL-BILL-2` |
| An exception for a supplier without an end, or one more than a year away | `BillExceptionPeriodInvalid` | Show the first and the last day that can be chosen | `BIL-BILL-6` |
| Clearing more missing goods than are open | `GoodsNotMissing` | Show how many units are missing now; some came or were credited | `BIL-MISSING-1` |
| Clearing missing goods when no policy covers it | `MissingGoodsPolicyMissing` | Say that nobody is named to decide, and who can set the policy | `BIL-MISSING-1` |
| Posting a clearing that nobody approved | `MissingGoodsApprovalRequired` | Say who decides and since when it waits, or that the request was closed | `BIL-MISSING-1` |
| An invoice number this supplier already has on a bill | `SupplierInvoiceAlreadyBilled` | Say what is alike (the number, its writing, or date and total) and open the bill that has it; offer a credit note if that one is wrong. The check before posting shows it while the number is typed | `BIL-BILL-4`, `BIL-BILL-5` |
| A credit note above what is left | `CreditExceedsInvoice` | Show what may still be credited per line; offer no credit note on a credit note | `BIL-CREDIT-1` |
| A payment that the policy wants approved | `PaymentApprovalRequired` | Offer to ask for it, or say who decides and since when it waits | `SET-APPROVE-1` |
| A transfer to a supplier without a bank account, or to one that is not theirs | `PayeeAccountRefused` | Show the accounts of the supplier with the one paid last on top, and mark one that nobody confirmed | `SET-PAYEE-2` |
| Another payment under an approved request, or a new bank account since | `PaymentRequestChanged` | Show what was approved beside what is asked now, and offer to ask again | `SET-APPROVE-2` |
| A settlement above the open amount | `SettlementExceedsOpenAmount` | Show the open amount | `BIL-SET-1` |
| The same settlement with another amount | `SettlementConflict` | Show the recorded amount | `BIL-SET-1` |
| A bank file imported twice, or with a wrong row | not imported again, or refused as a whole | There is no partial import | `SET-BANK-1`, `SET-BANK-2` |
| A wrong match with the bank | the match is reversed, not deleted | Keep the history of matches visible | `SET-BANK-3` |

## Ledger and stock

| Situation | Answer of the system | What the screen does | Rule |
| --- | --- | --- | --- |
| A journal that does not balance | `UnbalancedJournal` | Show the difference between debit and credit | `ACC-JNL-1` |
| A reference used twice | `JournalReferenceAlreadyExists` | Point at the reference | `accounting` contract |
| Posting to a period that is not open | `AccountingPeriodNotOpen` | Name the period and who can open it | `accounting` contract |
| Closing a period with pending work | `FinancialOperationsPending` | List what blocks it, with links | `accounting` contract |
| Opening balances that do not clear | `MigrationClearingNotZero`, `OpeningJournalNotPosted` | Show it on the import screen | `ACC-OPEN-1`, `ACC-OPEN-3` |
| A reservation above what is available | a stock error | Show the available quantity | `INV-STOCK-1` |
| One line of a transfer is not available | the whole transfer is refused | All or nothing, and say which line | `INV-XFER-1` |
