# ADR-0228: Show Where a Customer Stands

- Status: Accepted
- Implementation: Implemented
- Implemented in: `38b6ba3d` (2026-12-25)
- Date: 2026-12-25
- Amends: None
- Compatible with: ADR-0107, ADR-0108, ADR-0187, ADR-0200, ADR-0221
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/sales/RULES.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Obligations of a sale: [`./0200-keep-each-sales-obligation-as-its-own-fact.md`](./0200-keep-each-sales-obligation-as-its-own-fact.md)
> - Sales rules: [`../../erp/modules/sales/RULES.md`](../../erp/modules/sales/RULES.md)

## Context

A customer calls and asks: what do I still get, and what do I still owe? The answer was in five places: the orders,
their deliveries and proofs, the returns, the invoices, and the payments. The account statement has only the money that
is posted. It says nothing of goods that were paid for and never came, or that were delivered and not invoiced.

The statement of Dynamics 365 Business Central is of that kind as well: it
[shows entries of a period, or the open ones, with an aging band](https://learn.microsoft.com/en-au/Dynamics365/business-central/reports/report-1316).

ADR-0200 made each obligation a sum of documents per order line. So the whole answer can be added up, and nobody has
to keep it.

## Decision

1. **One read answers for one customer in one legal entity:** `GET /documents/customers/:id/position`. Goods come per
   order, money for the customer as a whole, because a payment need not belong to an order.
2. **Each figure belongs to one side and one next step:** to deliver, to prove, to invoice, to credit, and an advance that was
   asked and has not come in. A unit is in one of them at a time, or settled.
3. **What was invoiced and is not charged any more is shown as owed to the customer,** from the return until the credit
   note exists. Before that, nobody saw it on any list of money.
4. **An order appears only while somebody has something to do for it.** The history is in the document chain.
5. **Money is what is due, what is overdue, and what is held:** credit notes and payments that settle nothing, and advances
   apart from them, since they are for one order. The balance is what remains, and below zero we owe it.
6. **Goods and money are not added up.** Orders are before tax and may be in another currency. One sum
   would look like a debt and be none.
7. **Each module answers for what it owns, with the caller's own rights.** Who reads orders and no invoices sees the goods,
   and `null` where the rest would be. Zero would be a statement.
8. **Nothing is stored,** and it is always as of now. Only what is overdue depends on the day that is asked for.

## Alternatives

- **Add the goods to the account statement.** It goes to the customer and has to agree with their books, which know of no
  order.
- **Keep a balance per customer.** It would be wrong as soon as one document forgot to update it.
- **Leave it to the credit standing (ADR-0108).** That figure says how much more may be sold. It adds up everything and
  names nothing.

## Consequences

- The read goes through every confirmed order of the customer, also those that are finished, since only Billing knows
  whether anything is left to invoice. For a customer with many thousands of orders that will need an index of open ones.
- At most 200 payments with a rest are listed, the newest first, and the advances are summed from them.
- The same view for a supplier can be built from the same parts. It waits for somebody who needs it.
- There is no printed form. What a customer receives is still the statement.

## Validation

`tests/chains/customer-position.postgres.test.ts`: one order from before its confirmation over an advance, a partial
delivery, an invoice, a shortage, and its credit note, with the money after each step, and a reader without invoices.
