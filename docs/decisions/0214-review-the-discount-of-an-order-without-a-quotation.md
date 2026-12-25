# ADR-0214: Review the Discount of an Order Without a Quotation

- Status: Accepted
- Implementation: Implemented
- Implemented in: `8dbbfa9d` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0200 (decision 5: how an order states its discount)
- Compatible with: ADR-0095, ADR-0108, ADR-0125, ADR-0181, ADR-0195
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/sales/RULES.md`, `docs/proposals/mockup-screens-backend.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Sales rules: [`../../erp/modules/sales/RULES.md`](../../erp/modules/sales/RULES.md)
> - Measures of an approval: [`./0195-match-approval-steps-on-released-measures.md`](./0195-match-approval-steps-on-released-measures.md)

## Context

A quotation with a high discount waits for an approval before it is sent (`SAL-QUOT-4`). An order can also be
drafted without a quotation, with any price per line. The policy never saw it: who wanted to give 50% away only had to
skip the quotation. ADR-0200 decided that an order states its discount, but a direct order has only a price, and nothing
says what the price was before.

## Decision

1. **The discount is worked out from the customer's price list** on the day the order is drafted: the smallest percent
   that a quotation would need to name to reach this price, with the same rounding.
2. **Unknown is not zero.** A line without a list price in the order's currency makes `price_basis` `unlisted`, a
   measure of its own. A tenant decides whether such an order needs a look.
3. **The facts are stored with the draft.** The lines of a draft never change, and neither do these. Read again
   at confirmation, a new price list would turn an approved order into one that nobody approved.
4. **Asking and confirming are two steps.** `requestOrderApproval` makes the request. A confirmation reserves stock and
   posts in one transaction, so a request made in it would disappear with the refusal.
5. **Only a converted quotation counts as reviewed.** An order that merely names a quotation and brings its own lines
   states its own discount.
6. **Who drafted the order does not approve it,** also when somebody else asks. The order now keeps who drafted
   it.

## Alternatives

- **Require a quotation for every order.** Simple, and wrong for a counter sale at the list price.
- **Refuse a price below the list.** It takes away a decision that a sales manager may take.
- **Compare with the last price the customer paid.** One discount would then justify the next.

## Consequences

- A tenant sets two policies, one for quotations and one for orders. Without one for `sales.order` nothing changes.
- An order drafted before this decision counts as `unlisted`, or as `quotation` when it was converted.
- A price above the list is a discount of zero.

## Verification

`erp/modules/sales/tests/quotation-approval.postgres.test.ts`: rounding, a small and a high discount, an unlisted price, who
may approve, a converted quotation, and an order that only names one.
