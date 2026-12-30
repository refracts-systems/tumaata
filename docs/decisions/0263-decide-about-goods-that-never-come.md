# ADR-0263: Decide About Goods That Never Come

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-28
- Compatible with: ADR-0102, ADR-0103, ADR-0104, ADR-0195, ADR-0222, ADR-0260
- Amends: None
- Amended by: ADR-0265 (decision 6: the input tax follows the tax code)
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/billing/RULES.md`, `docs/design/refusals-on-screen.md`, `docs/design/roles-and-duties.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Why the value is open: [`./0260-post-a-bill-that-differs-and-hold-its-payment.md`](./0260-post-a-bill-that-differs-and-hold-its-payment.md)
> - Letting go of the rest of an order: [`./0222-let-go-of-the-rest-of-an-order.md`](./0222-let-go-of-the-rest-of-an-order.md)

## Context

Since ADR-0260 a bill is posted also when its goods are not here. Their value waits on goods received not invoiced until
they come or the supplier sends a credit note. When neither happens, the value stays there for good, no list shows it, and
a manual journal is the only way out. Closing the rest of an order says that nobody waits for the goods, not who pays.

SAP clears the difference between receipts and invoices with a maintenance transaction that posts to a loss account. Odoo,
Dynamics 365, and Oracle clear an accrual with a write-off or a manual entry. None of them asks whether the supplier owes the
money, and goods that arrive afterwards need a correction by hand.

## Decision

1. **A list shows what is billed and not here,** for each order line: the units, their value, the bills, what is still to
   be paid on them, and since when. Goods that went back without a credit note are on it too.
2. **Someone chooses one of two outcomes for the units, with a reason.**
   - A **claim**: the supplier owes the value. It goes to an account of its own, not to the trade receivables, because the
     supplier has not agreed yet.
   - A **loss**: the value goes to an expense account of its own.
3. **Somebody else always approves.** Unlike a payment, it does not pass when the approval policy has no step for it. A step
   can test the amount and the outcome.
4. **Goods that come after all, or a credit note, undo the decision by themselves,** for the units they explain and on
   their own day. The receipt and the credit note post as always. A person can also take back what is left.
5. **A claim ends as a credit note.** When the supplier agrees, its credit note takes the place of the claim, and the money
   comes back by a refund or is set off, as for every credit note. When it refuses, the claim is taken back and becomes a
   loss.
6. **The input tax does not change.** Each clearing shows the input tax of its units for review. Whether it must be
   corrected is a question for a tax adviser and is not answered here.

## Alternatives

- **One write-off to a loss account.** Whoever owes the money is then forgotten.
- **Book the claim as a supplier credit note.** It would lower the debt by a paper that the supplier never sent, and the tax
  with it.
- **Close the rest of the order at the same time.** Goods that come later could then not be received. Closing it stays a
  step of its own.
- **Clear by itself after some months.** Time does not say who pays.

## Consequences

- The ledger has two new posting roles, `supplier_claim` and `goods_not_received`. The chart templates have an account for each.
  A legal entity with a chart from before sets the two rules; until then posting stops with `PostingRuleNotFound`.
- The value is that of the order. A higher billed price is price variance already, and the credit note corrects it.
- Whoever receives goods or credits a bill also posts the undoing, with the right they need for their own document.
- Closing a period does not look at this list yet. A situation for goods that are missing too long needs a text on the
  screens, so it comes with the application.

## Implementation status

- [x] The list, the request, the approval, the posting, and the undoing
- [x] The mockup of the list and the decision, `E24`
- [ ] A situation and a line on the closing of a period, with the application
- [ ] The application, from January 2027
