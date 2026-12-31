# ADR-0260: Post a Bill That Differs and Hold Its Payment

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-28
- Amended by: ADR-0281 (the difference and the hold count over all orders of a bill)
- Compatible with: ADR-0103, ADR-0174, ADR-0207, ADR-0257, ADR-0258, ADR-0259
- Amends: ADR-0104 (decision 3: a bill above what was received is posted, and only its payment waits)
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/billing/RULES.md`, `erp/modules/settlement/RULES.md`, `docs/design/refusals-on-screen.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The match this changes: [`./0104-adopt-valued-procure-to-pay-documents.md`](./0104-adopt-valued-procure-to-pay-documents.md)

## Context

ADR-0104 refuses a bill for more than was received until a variance is approved. The debt then exists on paper and not in
the books: the payables are too low at the end of the month, the input tax is not recorded, and nobody sees the bill in the
aging. A higher price is the other way round. It is posted and can be paid, and nobody is asked.

A bill for goods that come later also leaves a wrong balance. The excess went to purchase price variance, so when the goods
arrived, nothing cleared them from goods received not invoiced.

SAP and Oracle post such a bill and block only its payment. SAP takes the block off when the goods arrive.

## Decision

1. **A bill on an order is always posted.** What the supplier asks is a debt from the day of the bill. A line that is not on
   the order is still refused.
2. **Every billed unit goes to goods received not invoiced at the price of the order,** received or not. Units that are not
   here yet are an open debit there, and their receipt clears it. Purchase price variance has only differences in price.
3. **The payment is held when the difference is above a tolerance.** The difference of a bill is the value of the units not
   received, at the billed price, plus what the received ones cost more than on the order. A lower price holds nothing.
4. **The tolerance is the smaller of a percentage of the order value of the billed lines and an amount.** Each legal entity
   sets both. Until it does, they are 2 percent and 500,000. These two numbers are a starting point and not a measurement.
5. **A bill whose number looks like another one is held as well** (ADR-0259). The approver then answers for the whole bill.
6. **A hold ends in one of three ways.** The goods arrive or a credit note takes the difference away, and it ends by itself.
   Or somebody approves the difference. The reason to hold is recorded once, and so is what ended it.
7. **The approval is asked when the bill is posted,** with the same subject as before, `billing.supplier_bill_variance`. The
   bill is posted and cannot change, so the approval stands for that bill. When the hold ends by itself, the request is
   closed, and nobody is asked for nothing. Rejecting it leaves the hold; the supplier corrects the bill with a credit note.
8. **A held bill is not settled.** No payment, advance, or withholding is applied to it. A credit note is.

## Alternatives

- **Keep refusing the bill.** The books are wrong until somebody decides, and that can take weeks.
- **Post it on a separate account until it is approved.** The debt to the supplier would be split over two accounts, and the
  aging would not agree with what the supplier says.
- **Hold only the part that differs.** Suppliers are paid by invoice. A partial payment makes a second question of the first.
- **Compute the hold each time it is read.** It would always be right, but it leaves no record of when and why it ended, and
  the approver would keep a request for goods that have arrived.

## Consequences

- Goods received not invoiced can have a debit balance: billed, not received. The held bills explain it.
- Approving the payment of goods that never come does not clear that debit. A credit note of the supplier does. ADR-0263 decides
  what happens without one.
- Bills posted before this rule have no hold.
- Without an approval step for the subject, a hold ends only by itself. The approval can be asked for later, when a step
  exists.

## Implementation status

- [x] Posting, tolerance, hold, and release by receipt and credit note
- [x] The approval at posting, and the closing of its request
- [x] The mockup `E21` with three reasons
- [ ] The application, from January 2027
