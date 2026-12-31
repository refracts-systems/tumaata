# ADR-0281: Let One Bill, One Receipt, and One Delivery Cover Several Orders

- Status: Accepted
- Implementation: Partial (the three documents; the application follows from January 2027)
- Date: 2026-12-31
- Amends: ADR-0104 (a bill, a receipt, and a delivery named one order), ADR-0260 (decisions 3 and 6, the difference and the
  hold of a bill count over all its orders), ADR-0101 (a delivery named one order), ADR-0200 (so did its proof)
- Compatible with: ADR-0095, ADR-0100, ADR-0102, ADR-0107, ADR-0140, ADR-0261, ADR-0263
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/billing/RULES.md`, `erp/modules/procurement/RULES.md`, `erp/modules/sales/RULES.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Billing rules: [`../../erp/modules/billing/RULES.md`](../../erp/modules/billing/RULES.md)
> - Hold of a bill: [`./0260-post-a-bill-that-differs-and-hold-its-payment.md`](./0260-post-a-bill-that-differs-and-hold-its-payment.md)
> - Missing goods: [`./0263-decide-about-goods-that-never-come.md`](./0263-decide-together-what-becomes-of-goods-that-never-came.md)

## Context

A distributor's papers do not follow its orders. A supplier sends one invoice for the orders of a week, one truck brings
the goods of three orders, and one delivery note goes to a customer with everything that is ready. In tumaata these three
documents each named one order in their header. Someone had to split the paper, so one supplier invoice became several
bills with an invented number, and one signed delivery note had to be found under several numbers.

A customer invoice already joins several orders (`BIL-MONTH-1`): its lines name the order and the delivery.

## Decision

1. **The line names the order; the header names what the paper is about.** One rule for all three documents. A many-to-many
   relation between documents and orders is the set of their lines, with a quantity on each. There is no separate join
   table, because it would repeat what the lines say.
2. **One paper is one document.** It has one number, one journal entry, and one place in the list. Each of its orders shows
   it, with the quantities of that order.
3. **The orders of one document share its header.** A bill and a receipt are of one supplier account, which is one supplier
   in one legal entity. A delivery is of one customer, in one legal entity. A receipt and a delivery are of one warehouse.
   Another combination is refused.
4. **A command names each order once, with its lines.** Several orders are locked in the order of their ids, so two
   documents on the same orders cannot wait for each other. The command for one order stays, and runs the same code.
5. **A document of one order looks as it did.** Nothing that is recorded changes.

### The bill

6. **The difference counts over the whole bill, against one tolerance.** The supplier asks for one amount, and one person
   answers for it. A line that is cheaper than its order still hides nothing of a line that is dearer.
7. **There is one hold.** It ends by itself when the goods of all its orders are here, or a credit note takes the rest away.
   Two receipts at the same moment, each of another order, both look at the bill; the second waits for the first.
8. **Goods that never come are still decided for each order** (ADR-0263), because the units are missing on an order.

### The receipt

9. **The product moves once.** Two orders can ask for one product at two prices. Inventory adds up the units, the lots, and
   the value, and writes one movement (`INV-VAL-4`). Goods that go back leave at the price of their own order.
10. **One line that is too much refuses the whole receipt.** The person at the dock corrects the count while the truck is
    still there.
11. **The header names an order only when there is one.** The column stays, and is empty for several orders, so the version
    of the application that is still running during a release can read what it knows. Nothing new reads it. A trigger keeps
    the orders of a receipt with one supplier account.

### The delivery

12. **The rules of each order hold for its part.** An order that waits for an advance, or is not confirmed, stops the whole
    delivery, because the paper goes out as it was printed.
13. **One signature proves the whole delivery.** The customer signs one paper. What is missing is written on the line, so
    only the order that misses something has open work.
14. **A return stays with one order.** Its credit, its replacement, and its approval are matters of one order. The cost that
    comes back is counted over the whole delivery, so that rounding never adds or loses a cent.
15. **How the customer is invoiced does not change.** An invoice for each order, or one for the month, reads the delivered
    lines and not the delivery notes.

## Alternatives

- **Keep one document for each order, and group them.** The group needs its own number, total, payment, and credit, so it
  becomes the document, and the parts have no reason to exist.
- **A join table between documents and orders.** It says less than the lines, and can disagree with them.
- **A hold for each order of a bill.** A payment settles the bill, not a part of it. Three holds would ask three people
  about one payment.

## Consequences

- A bill of several orders has the source `procurement.supplier_account`. Whoever looks for the bills of an order reads the
  lines too, as for customer invoices.
- An advance on an order is applied to the bill as before; it does not have to match the part of that order.

## Implementation status

- [x] One supplier bill for several orders: posting, tolerance, hold, missing goods, credit note
- [x] One receipt for several orders: number, stock, expense, lots, follow-up of the bills
- [x] One delivery for several orders: number, stock, lots, proof, returns, invoicing
- [x] The mockups `E23`, `E26`, and `E27`
- [ ] The application, from January 2027
