# ADR-0231: Say What an Order Line Is For

- Status: Accepted
- Implementation: Implemented
- Implemented in: `75e9c966` (2026-12-25)
- Date: 2026-12-25
- Amends: ADR-0200 (how work is invoiced in stages)
- Compatible with: ADR-0154, ADR-0188, ADR-0207, ADR-0221
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/sales/RULES.md`, `erp/modules/procurement/RULES.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - What a line owes: [`./0200-keep-each-sales-obligation-as-its-own-fact.md`](./0200-keep-each-sales-obligation-as-its-own-fact.md)
> - Current rules: [`../../erp/modules/sales/RULES.md`](../../erp/modules/sales/RULES.md)

## Context

A builder or a consultant charges in stages, "termin" in Indonesia: 30% when the design is accepted, 70% at the
handover. ADR-0200 left this open. Each part of it exists for an order line: a price, a promised day and a warning when it
passed, a delivery, a proof that the customer accepted it, and an invoice of what was accepted. Money that is due before any work
is an advance.

One thing was missing. Two lines of one service look the same. A line had no text, so nobody could tell the first stage from the
second on the order, the invoice, or the tax invoice. That also hurts orders without stages: a rental says no period, and
a transport no route.

What others do:

| System | Behavior |
| --- | --- |
| SAP | A [billing plan](https://learning.sap.com/courses/configuring-billing-in-sap-s-4hana-sales/setting-up-billing-plans) spreads an item over dates by percentage or amount. A date tied to a milestone is blocked until somebody confirms the milestone |
| Odoo | [Each milestone is billed as its own order line](https://www.odoo.com/documentation/17.0/applications/sales/sales/invoicing/milestone.html), and is invoiced once it is marked as reached in a project |

## Decision

1. **A stage is an order line.** There is no plan beside the lines. A second list with percentages would have its own dates, states, and
   sums, and would have to agree with what the lines say was delivered and invoiced.
2. **A line can say what it is for,** in one text of at most 200 characters. It names a stage, a period, a place, or anything else
   the product does not.
3. **It is fixed with the order.** The quotation gives it to the order. After that it stays, like the price: it is part of what
   was agreed.
4. **Every document that names the line repeats it:** the invoice and the tax invoice made from it, a printed purchase order and its
   e-mail, and the supplier bill. An issued document keeps its own copy.
5. **Accepted means proven.** A customer on the basis `proof` is charged for a stage after its proof of delivery. The proof is the
   signed handover, and no person marks a stage as reached without one.
6. **Purchases are the same.** A subcontractor's stage is a line that is received before it is billed (ADR-0207).

## Alternatives

- **Percentages of one line.** The amounts still have to be agreed and rounded, and a tax invoice needs an amount per stage.
  A screen may offer to split an amount by percentage into lines.
- **A separate table of milestones.** It belongs to a project with tasks and costs (ADR-0135). If projects come, a
  milestone can point to the line that charges it.
- **Text on the whole order.** It cannot tell lines apart.

## Consequences

- A stage that changes after confirmation is let go of (ADR-0222) and agreed again on another order.
- A share that a customer holds back until the end of a warranty is a line of its own too, delivered when the warranty ends.
- Descriptions are free text. Nothing sums or selects by them.

## Validation

`tests/chains/order-stages.postgres.test.ts`: two stages of one service from quotation to invoice, a stage that is not accepted
yet, a line without a text, and a stage of a supplier from order to bill.
