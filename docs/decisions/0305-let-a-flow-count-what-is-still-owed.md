# ADR-0305: Let a Flow Count What Is Still Owed

- Status: Accepted
- Implementation: Partial (the mockups; the rest comes with the process track)
- Date: 2027-01-01
- Amends: None
- Compatible with: ADR-0018, ADR-0091, ADR-0102, ADR-0277, ADR-0278, ADR-0281, ADR-0296, ADR-0303, ADR-0304
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/process-studio.md`

> **Related documents**
>
> - Typed process studio: [`./0018-adopt-typed-process-studio.md`](./0018-adopt-typed-process-studio.md)
> - One document for several orders: [`./0281-let-one-document-cover-several-orders.md`](./0281-let-one-document-cover-several-orders.md)
> - Architecture: [`../architecture/process-studio.md`](../architecture/process-studio.md)

## Context

A flow moves one order from step to step, and a saved run knows one current step (`ProcessCheckpoint.currentNodeId`). Real orders do not
move like that. An order of 100 panels can be shipped in two parts, and the second truck can carry goods of another order. The first part
is then invoiced while the rest still waits. The order is in three stages at once.

The modules already record this. A delivery, a receipt, a bill, and an invoice can cover several orders through their lines (ADR-0281).
Sales knows how much of a line is delivered and closed, Billing knows how much is billed, and Settlement knows what is paid on an invoice.
Only the format of a flow cannot express it.

Research names the problem. A notation that assumes one case, as BPMN does, duplicates or loses relations between documents
([van der Aalst](https://www.vdaalst.rwth-aachen.de/publications/p1056.pdf)). Models that draw every object and relation solve it, and a
[research manifesto of 2026](https://netgrif.com/wp-content/uploads/2026/09/1-s20-s0306437926000426-main.pdf) says that they are harder to
understand and that engines for them are still missing. So the meaning must change, and the drawing should not.

The format is costly to change after the first flow runs. No flow runs yet (ADR-0091), so this is the time to decide.

## Decision

1. **A flow follows promises.** A line of an order promises goods, an invoice for what was delivered, and a payment. What is still owed is
   what was promised, less what was done, less what was released with a reason.
2. **The owner counts, and the flow reads.** A module declares in the catalog what it promises, the unit, and a query for what is open. The
   flow keeps no total of its own, so it can never disagree with the documents.
3. **Relations come from the lines.** The catalog names which document follows from which, as ADR-0281 records it. There is no new table of
   relations.
4. **One order can be in several stages.** A run keeps a set of open work in place of one current step.
5. **A step says when it runs:** each time something arrives, after nothing is open any more in the step before, or on a date, such as the
   end of the month. Goods that were released are not waited for. Each module says which of the three its step allows.
6. **A shared document stays one document.** It has one number and one decision. Each order counts only its own lines. A hold on one of its
   orders holds the whole document. Where the orders follow different versions of a flow, each version must allow the step.
7. **A part payment is not divided by guess.** Money pays an invoice. When an invoice covers several orders, each order shows what is open
   on the invoice, and counts as paid when the invoice is paid.
8. **A run ends when nothing is open.** It does not end because one document reached the last step. A return can open a promise again.
9. **Different units are never added.** A line shows its own unit. A stage shows money, or the number of documents.
10. **The drawing stays the main flow.** A stage shows its numbers and who does the next part. The links between documents can be opened
    from there. People are not asked to draw objects and relations.
11. **The flow sets when to bill, and a customer may have its own agreement.** The moment of decision 5 on the invoice step holds for
    everyone. A customer carries a moment only when it was agreed to differ, with the reason of the change kept (ADR-0277). The order
    keeps the moment it was confirmed with, as it keeps its payment terms, and its page names where the rule comes from.
12. **An advance is not a moment.** It is money asked before the goods and belongs to one order. Each later invoice deducts its share,
    whatever the moment is.

## Alternatives Considered

- **Split the order into one order for each shipment.** One current step is then enough, but the customer has one order, and its discount,
  advance, and credit belong to the whole.
- **Start a small run for each shipment.** It covers the split. It does not cover the invoice that joins shipments of two orders.
- **Draw a full object model.** It is the most exact, and the least readable for the people who set up a flow.
- **Set the moment only on the customer.** Every new customer would need the setting, and the flow could not show how billing usually works.
- **Set the moment only on the flow.** One customer that exchanges invoices once a month would then need a flow of its own.
- **Keep totals in the run.** Reading is faster, and each correction in a module must then be repeated in the flow.

## Consequences

- The format of a run and of a connection between steps changes before the engine is built: open work in place of `currentNodeId`, and the
  moment of decision 5 on a step.
- The checks of a draft must also show that every promise has a step that fulfils it, or a way to release it.
- A replay (ADR-0296) follows the lines and not only the order.
- Modules must offer their open quantities as a query for many documents at once, or a list of orders becomes slow.

## Validation

- A test ships an order in two parts, the second with goods of another order, bills by each of the three moments, and compares every
  number with the modules.
- A test pays a joint invoice in part and sees that no order is given a share.
- A test releases the last units and sees the invoice that waited for them.
- A test changes the moment on the flow and sees that a customer with its own agreement, and an order already confirmed, keep theirs.
- The owner and a few users read the experiment before it becomes a screen.

## Implementation status

- [x] The experiment `EX-Janji-alur` on the canvas, in three forms. The owner chose the numbers on the flow
- [x] The mockups `E2-dokumen` (the stages of a sales order), `E3-pantau-alur` (the open value of each stage), and `E4-atur-alur` (when a
      step runs)
- [x] One page in `E2-dokumen` for all ten examples: the stages at the top, the contents always in the body, and the related documents at
      the side, where their map opens. Only the stages and the contents differ for a shop receipt, production, a subscription, a project,
      an order inside the group, a foreign order, and a royalty
- [x] When to bill, in the mockups `E4-atur-alur` (the flow), `E12-pelanggan` (the agreement), and `E2-dokumen` (where the rule comes from)
- [ ] When to bill in the code. Today each delivery is billed, or a month is combined, as chosen when the invoice is made
- [ ] The same numbers for purchases
- [ ] The catalog, the format, and the engine
