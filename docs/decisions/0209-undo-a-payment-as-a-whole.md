# ADR-0209: Undo a Payment as a Whole

- Status: Accepted
- Implementation: Implemented
- Implemented in: `5f8c4f4e` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0102 (a posted payment can be reversed), ADR-0116 (a reversed payment also matches the line that took
  the money back)
- Compatible with: ADR-0193, ADR-0199, ADR-0200, ADR-0208
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0216 (one document can be taken off a payment that stays)
- Changes: `erp/modules/settlement/RULES.md`, `docs/design/roles-and-duties.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Rules: [`../../erp/modules/settlement/RULES.md`](../../erp/modules/settlement/RULES.md)

## Context

A recorded payment could not be undone. When a bilyet giro bounced, or somebody typed the wrong amount or the wrong
customer, the invoice stayed paid. A journal by hand corrected the ledger, but not the invoice, the aging, or the
customer statement, so the control account and its documents disagreed from then on.

SAP [resets the clearing](https://help.sap.com/saphelp_46c/helpdata/en/01/a9bc64455711d182b40000e829fbfe/content.htm),
which opens the items again, and asks separately whether the payment document is reversed too. Dynamics 365
[reverses a payment](https://learn.microsoft.com/en-us/dynamics365/finance/accounts-payable/reverse-vendor-payment) with a
date and a reason, posts the opposite, and takes the settlement off the invoice. In Odoo an entry goes back to
draft; users report that the
[bank statement then still shows it as reconciled](https://odoo.com/forum/help-1/reset-to-draft-an-entry-with-reconciled-items-what-should-be-taken-in-consideration-203216).

## Decision

1. **A reversal is a fact about a payment:** the day, the reason, who did it, and a journal. The payment and what it
   settled stay as they were recorded.
2. **It always undoes the whole payment.** Whoever wants only a part back records the correct payment after it.
   A payment that is partly undone would need rules about which document loses what.
3. **One way for every cause.** A bounced giro and a typing mistake differ in the reason and the day, not in what
   has to happen.
4. **It counts from its own day.** A report for an earlier day does not change, and a closed period or a counted cash
   day stays closed.
5. **The journal uses the accounts of the original entries,** and not the posting rules of today, which can have
   changed. Accounting offers this as `postDocumentReversal`.
6. **What came later is undone first.** A payment that a refund gave back waits for the reversal of the refund.
   The system names the obstacle and does not undo a chain by itself.
7. **It has its own capability.** Whoever takes in money and can also undo it can hide that money. The duty pair
   `receive_and_reverse` proposes the separation, and the template of the finance manager has the capability.
8. **The bank statement decides what is still expected.** A wrong entry that never reached the bank leaves
   nothing to match. When the first line is matched, the line that takes the money back is expected too.

## Alternatives considered

- **Back to draft, as in Odoo:** easy, but the past changes, and a payment number would stand for two things.
- **A negative payment:** it would appear as money in lists, limits, and cash reports, and each of them would need to
  know that it is none.
- **Release a document from a payment without undoing the payment:** useful when only the invoice was wrong. For now the
  payment is undone and recorded again. It can follow on the same `releaseSettlement` of Billing.

## Consequences

- The fee that a bank takes for a bounced giro is a journal of its own.
- An order that waited for its advance waits again. A delivery that was already made is not undone.
- Reminders and overdue lists see the invoice again without a change, because they read what is open.
- A tax invoice or a withholding is not touched. A withholding is a document of its own (ADR-0208).

## Implementation status

Rule `SET-REV-1`. `tests/chains/payment-reversals.postgres.test.ts` compares the documents, aging, the statement,
bank matching, and the books. There is no screen.
