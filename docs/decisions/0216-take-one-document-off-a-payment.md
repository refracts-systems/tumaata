# ADR-0216: Take One Document Off a Payment

- Status: Accepted
- Implementation: Implemented
- Implemented in: `6508c3c1` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0209 (decision 2: only a whole payment could be undone)
- Compatible with: ADR-0102, ADR-0200, ADR-0208
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/settlement/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Settlement rules: [`../../erp/modules/settlement/RULES.md`](../../erp/modules/settlement/RULES.md)

## Context

The money arrived, but it was put on the wrong invoice, or with a wrong amount. Only the link is wrong. Until now
the whole payment had to be reversed and recorded again: a second number, two more journals, and a bank line
that has to be matched again, for money that never moved.

SAP keeps the two apart: it opens the cleared items, and asks separately whether the payment is reversed too
(source in [ADR-0209](./0209-undo-a-payment-as-a-whole.md)).

## Decision

1. **A release is a fact about one allocation:** the day, the reason, and who did it. The allocation stays as it was
   recorded, as the payment does in ADR-0209.
2. **It counts from its own day.** Aging of an earlier day does not change.
3. **Nothing is posted for an ordinary payment.** It was on the account of the customer or supplier all the time.
   An advance goes back from that account to the advances, through the opposite of the entry that used it.
   Each document now has an entry of its own, so that one can be undone without the others.
4. **Whoever may allocate a payment may release it.** Undoing a payment has its own capability because it can hide
   money. A release hides none: the amount stays with the same customer or supplier, in the open.
5. **A payment with withheld tax keeps its documents.** The withheld part is not money. If it were left of the
   payment, a refund could pay it out. The whole payment is undone instead.
6. **A payment settles a document once at a time.** A second allocation to the same document is refused. This is what
   keeps a repeated request from paying twice. Another amount is a release and a new allocation.
7. **An allocation has its own id,** and Billing knows the settlement by it. The same payment can then settle the
   document again after a release. Earlier allocations keep the payment's id, which Billing recorded for them.

## Alternatives

- **Change the amount of an allocation.** The report of last week would change with it.
- **A negative allocation.** Every sum would be right by accident, and the reason would have no place.
- **Let one entry of an advance cover several documents, and post a part back.** The part would need the accounts
  of the original entry, which only a whole reversal reads.

## Consequences

- Entries that used an advance for several documents at once, before this decision, cannot be split
  (`posted_together`). That payment is undone as a whole.
- Taking back only a part of an allocation is two steps.
- There is no screen yet.

## Validation

`tests/chains/payment-reversals.postgres.test.ts`: a joint payment with one wrong bill, two releases at once, a new
amount for the same bill, an advance that goes back, and the reversal of a payment after a release.
