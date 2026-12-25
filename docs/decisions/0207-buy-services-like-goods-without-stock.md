# ADR-0207: Buy Services Like Goods, Without Stock

- Status: Accepted
- Implementation: Implemented
- Implemented in: `fda83238` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0104 (a valued purchase order takes every type of product), ADR-0096 (a posting rule can name a
  product)
- Compatible with: ADR-0102, ADR-0103, ADR-0111, ADR-0195
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/procurement/RULES.md`, `erp/modules/accounting/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Procurement rules: [`../../erp/modules/procurement/RULES.md`](../../erp/modules/procurement/RULES.md)

## Context

A supplier bill needs a purchase order with a receipt, and an order took only stockable products. A company
could therefore not enter the bill of its consultant, its carrier, or its stationer, except as a manual
journal without a payable. The withholding of income tax, which Indonesia asks for on services, had no bill to
start from.

SAP orders a service and confirms it with an entry sheet that posts the cost. Odoo and Dynamics 365 put the
cost on the bill, and Odoo lets a service be billed without any proof that it was done.

## Decision

1. **One way to buy.** A service or a consumable uses the same order, approval, receipt, bill, and return as
   goods. The match against what was received therefore holds for services too: somebody confirms the work
   before it can be billed.
2. **The receipt is the cost.** It posts the purchase price to an expense account against goods received and not
   invoiced. The month that got the service carries it, also when the bill comes later. Inventory never sees it.
3. **The account comes from a posting rule:** the role `operating_expense`, or a rule of that role for one product.
   An order line names no account, so a buyer does no bookkeeping.
4. **Only `operating_expense` takes a rule per product.** Control accounts, such as payables, are reconciled as one
   account.
5. **A receipt names a warehouse also for a service.** Rights to receive are given per warehouse, and a second
   scope would double them.

## Alternatives considered

- **A bill without an order:** quick, but it skips the approval of the purchase and the proof of the work.
- **Cost on the bill:** the month of the work misses it, and an accrual has to be made by hand.
- **An account on each product:** the product is shared by all legal entities, and their charts are not.
- **An account on the order line:** each buyer would choose, and the same purchase would end up in different
  accounts.

## Consequences

- A legal entity from before this decision has no rule for `operating_expense`. Its first receipt of a service is
  refused with the name of the role until somebody sets it. Applying the chart template again adds both.
- A bill at another price posts the difference to purchase price variance, as for goods.
- A cost that is spread over months or belongs to an asset is still a manual journal.

## Implementation status

Rule `PRC-COST-1`. `tests/chains/service-purchases.postgres.test.ts` buys goods, supplies, and advice on one
order, up to the bill.
