# ADR-0222: Let Go of the Rest of an Order

- Status: Accepted
- Implementation: Implemented
- Implemented in: `bfed83a3` (2026-12-25)
- Date: 2026-12-24
- Amends: ADR-0200 (what a line still owes could only end by delivering it), ADR-0221 (a late order without an end)
- Compatible with: ADR-0100, ADR-0101, ADR-0104, ADR-0108
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/sales/RULES.md`, `erp/modules/procurement/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Sales rules: [`../../erp/modules/sales/RULES.md`](../../erp/modules/sales/RULES.md)
> - Procurement rules: [`../../erp/modules/procurement/RULES.md`](../../erp/modules/procurement/RULES.md)

## Context

A supplier sends ninety of a hundred and has no more. A customer takes eight of ten and says that is enough. tumaata
had no answer: the rest stayed open for ever, used the customer's credit limit, and since ADR-0221 would be late for ever.

The only way out was worse. A confirmed sales order could be cancelled after goods had left, and a cancelled order is
not invoiced, so the customer kept what they never got a bill for. Purchase orders already refused this.

In Dynamics 365 the
[remaining quantity](https://learn.microsoft.com/en-us/dynamics365/supply-chain/procurement/purchase-order-approval-confirmation)
of a partly received line is cancelled by lowering its delivery remainder. SAP has a
[delivery completed indicator](https://learning.sap.com/courses/inventory-management-and-physical-inventory-in-sap-s-4hana/applying-tolerances-and-the-delivery-completed-indicator)
that sets the open quantity to zero, may be set by itself within a tolerance, and still allows further receipts
unless a message is configured as an error.

## Decision

1. **Letting go of the rest is a fact of its own**, per line: how many units, why, who, and when. The ordered quantity
   stays what was ordered. So "ordered 100, received 90, let go 10" can be read later, and a supplier who never
   completes an order can be seen.
2. **It closes everything that was open of the line at that moment, once.** A person who wants part of the rest leaves
   the line open and gives it another day (ADR-0221).
3. **A closed unit is closed for every rule**: it is not due, not late, not delivered or received any more, and does
   not use a credit limit. An open "completed" that still accepts goods would mean two things at once. Goods that
   come after all belong to a new order.
4. **Before the first delivery an order is cancelled, after it its rest is closed.** Each command refuses the case of
   the other and names it. A sales order with deliveries can no longer be cancelled; the database refuses it as well.
5. **What was delivered is untouched**: it stays to be invoiced or billed, returned, and replaced. Deliveries fill the
   order first, so units that have to be delivered again are never part of the rest.
6. **The right to cancel an order includes closing its rest.** It is the same decision about less.
7. **Nothing closes by itself.** A tolerance that closes a line at ninety-eight percent would decide about money without
   a person. It can be added as a proposal when someone asks.

## Alternatives

- **Lower the ordered quantity.** The confirmed order would no longer say what the customer signed.
- **A status `closed` on the order.** It says nothing per line, and every rule would have to ask it beside the quantities.
- **Undo a closing.** A new order line says the same without a history of closings that contradict each other.

## Consequences

- An order that was cancelled after a delivery before this decision stays as it is. The migration changes no data.
- A replacement that never comes cannot be closed; the return that promised it would have to be settled another way.
- Stock that was reserved for an order by the older confirmation in Process is released there, as before.

## Validation

- `tests/chains/order-dates.postgres.test.ts`: closing after a delivery, the credit limit, a refused delivery, and both
  ways of ending an order, also in the database.
- `tests/chains/purchase-dates.postgres.test.ts`: the same for a purchase, and a refused receipt.
