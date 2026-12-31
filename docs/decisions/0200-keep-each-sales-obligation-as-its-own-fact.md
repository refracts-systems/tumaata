# ADR-0200: Keep Each Sales Obligation as Its Own Fact

- Status: Accepted
- Implementation: Partial
- Implemented in: `25749825` (2026-12-24), `47bf3847` (2026-12-24), `25c108e0` (2026-12-25)
- Date: 2026-12-24
- Amends: None
- Compatible with: ADR-0100, ADR-0101, ADR-0119, ADR-0125, ADR-0195, ADR-0197
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0221 (an order line keeps its requested and promised day), ADR-0222 (the rest of a delivered order
  can be let go), ADR-0214 (decision 5: how an order states its discount), ADR-0231 (how work is invoiced in stages),
  ADR-0281 (a proof covers every order of its delivery)
- Changes: `erp/modules/sales/RULES.md`, `erp/modules/billing/RULES.md`, `erp/modules/settlement/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - How the foundations fit together: [`../proposals/depth-foundations.md`](../proposals/depth-foundations.md)
> - Sales rules: [`../../erp/modules/sales/RULES.md`](../../erp/modules/sales/RULES.md)
> - Billing rules: [`../../erp/modules/billing/RULES.md`](../../erp/modules/billing/RULES.md)

## Context

Boards E2 and E3 need proof of delivery, refunds, a discount review, one invoice a month, and down
payments. Today Billing invoices what was delivered (`BIL-INV-1`), a credit note returns no goods
(`BIL-CREDIT-1`), no document records a customer's return, and money received before an invoice is not
part of the order.

## Decision

1. **Per order line, each quantity is its own fact:** ordered, delivered, received by the customer,
   returned, invoiced, and credited. Per order, money is: advance received, used, and refunded. Each is
   the sum of documents. No document edits another one's figure.
2. **Proof of delivery records what the customer received:** the date, the receiver, the quantity per
   line, a reason for a difference, and an attachment. It never changes the delivery. A difference opens a
   follow-up with an owner, which ends in a second delivery, a credit, a return, or a stock correction.
3. **When to invoice is a term of the customer,** frozen on the order: after delivery (default) or after
   proof. After proof, the received quantity is invoiced, and the rest waits visibly.
4. **A return is a document of Sales.** It names the delivery, the reason, and one outcome per line: credit
   only, return and credit, replace, or refuse. Goods that come back enter in `inspection` (ADR-0197).
   The credit is a Billing credit note, and the money goes back through Settlement. Each step can be seen
   as done or waiting.
5. **Discount and refund ask for approval by measure** (ADR-0195): the highest discount percent of a line and
   the lost amount for an order, the credit amount for a return. A change after approval asks again. The
   credit limit check stays separate.
6. **A monthly invoice selects; it does not calculate.** The customer's term says "per delivery" or "per
   month". Before the month ends, the system prepares a draft from the deliveries not yet invoiced. Each
   line keeps its delivery, price, and tax code. What was left out is listed with its reason. A person
   posts it.
7. **A down payment is a liability until it is used.** Its request posts nothing; the payment posts the
   liability and the tax that is due then. An invoice takes from it explicitly. The database keeps used
   plus refunded within what was received.
8. **Tax belongs to the localization.** Core says when an advance was received and which deliveries an
   invoice joins. `localization_id` decides which tax document follows and by when. A tax adviser confirms
   the Indonesian rules for joined invoices and advances before that part is built.

## Alternatives Considered

- **Correct the delivery to the received quantity.** SAP invoices the confirmed quantity. We do too, but
  keep both figures, because the difference is a loss somebody owns.
- **Refund as a helpdesk ticket.** Rejected by ADR-0132: a ticket never stands for a document.
- **Down payment as a negative invoice line only.** Rejected: the remaining advance would be a calculation
  over invoices, and nothing would stop using it twice.

## Consequences

### Positive

- "What do we still owe this customer, and what do they owe us?" is answered per line.
- Invoicing by milestone, blanket orders, and deposits on rental can use the same facts.

### Negative

- More states to show. The screens lead with what is waiting, not with six quantities.

## Validation

- Received never exceeds delivered; returned never exceeds received, or delivered without proof; credited
  never exceeds invoiced.
- Two invoices that use the same advance at once cannot take more than remains.
- An order approved at one discount cannot be confirmed at a higher one.
- A delivery is on at most one monthly invoice, and a missing one is listed with its reason.

## Implementation status

Partial as of 2026-12-24. The rules are `SAL-OBL-1`, `SAL-POD-1`, and `SAL-RET-1` to `SAL-RET-3` in
[Sales](../../erp/modules/sales/RULES.md), `BIL-RETURN-1`, `BIL-CREDIT-2`, and `BIL-MONTH-1` in
[Billing](../../erp/modules/billing/RULES.md), `SAL-ADV-1`, `SET-ADV-1`, and `SET-REFUND-1` in Sales and
[Settlement](../../erp/modules/settlement/RULES.md), and `INV-RET-1` in
[Inventory](../../erp/modules/inventory/RULES.md).

- [x] Each quantity as its own fact, added up from documents (decision 1)
- [x] Proof of delivery, and a worklist of differences without a decision (decision 2)
- [x] Invoicing after delivery or after proof, as a term copied into the order (decision 3)
- [x] Returns with their goods, credit, or replacement, and paying the money back (decision 4)
- [x] Approval by discount for a quotation, for an order without one (ADR-0214), and by credit for a return
      (decision 5)
- [x] Advances for sales and purchase orders: requested, received or paid, used, and refunded (decision 7)
- [x] One invoice for the deliveries of a month, proposed and then posted by a person (decision 6)
- [x] Tax invoices of joined invoices (decision 8), within one calendar month
      ([ADR-0206](./0206-exchange-indonesian-tax-invoices-by-file.md))
- [ ] Tax invoices of advances (decision 8): entered in Coretax by hand, because its import file has no field for them

Two things turned out simpler than decided. The follow-up of a difference is a return whose origin is the
proof: a second delivery, a credit, a return, and a stock correction are all combinations of "do the goods
come back" and "what does the customer get", so one document answers both. And those are two separate
answers per line instead of one list of outcomes. The attachment of a proof is a reference to where it is kept until
the repository has a shared store for files.

For money, one payment record carries a purpose (`settlement`, `advance`, or `refund`) instead of three kinds
of documents. Only the account it waits on differs, so bank matching, cash days, and numbering work for all
three, and the purchase side follows without rules of its own. Three choices were made while building:

- A refund names what it gives back and has no rest. Money that leaves without a reason cannot be recorded.
- Refunding has its own capability, so whoever issues a credit note need not be able to send the money.
  The duty pair `credit_and_refund` proposes that separation.
- A request can hold the delivery. SAP and Odoo leave this to a payment term or a manual block; here the
  order says which money it waits for.

A legal entity whose chart was applied earlier has no accounts for advances; its first advance fails with
`PostingRuleNotFound` until someone adds them, as with `cash_over_short` (ADR-0193).

The monthly invoice is not a stored draft. SAP keeps a billing due list and Odoo writes draft invoices, and
both can go stale when a return arrives in between. Here a proposal is computed from the deliveries, and
posting it names exactly the lines somebody saw; if they changed, it is shown again.

An advance cannot carry withheld tax yet; the withheld part is recorded with the receipt that settles the
invoice (`SET-WHT-1`).
