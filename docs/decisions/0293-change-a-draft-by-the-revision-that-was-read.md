# ADR-0293: Change a Draft by the Revision That Was Read

- Status: Accepted
- Implementation: Implemented
- Date: 2026-12-31
- Amends: ADR-0103 (a decided request stops counting when its document changes)
- Compatible with: ADR-0125, ADR-0174, ADR-0195, ADR-0214, ADR-0221, ADR-0276, ADR-0281
- Supersedes: None
- Superseded by: None
- Amended by: None
- Changes: `docs/architecture/state-and-consistency.md`, `erp/modules/procurement/RULES.md`,
  `erp/modules/sales/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Approvals: [`./0103-adopt-threshold-approvals-with-separation-of-duties.md`](./0103-adopt-threshold-approvals-with-separation-of-duties.md)
> - State and consistency: [`../architecture/state-and-consistency.md`](../architecture/state-and-consistency.md)

## Context

A quotation, an order, and a purchase order could be drafted and then never changed. A typing mistake needed a new
document. The forms are drawn with a saved draft that somebody opens again the next day.

Creating one was also not safe to repeat. When the answer got lost on the way, the browser could not tell whether the
order existed, and sending it again made a second one. Invoices, deliveries, and receipts already take an id that the
caller chose.

## Decision

1. **The caller may choose the id of a new draft.** The same person sending the same content under it gets the document
   that exists. Anything else under that id is refused.
2. **A draft has a revision, counted from 1.** Reading a draft gives it, and a change names the one it was made from.
   When the draft moved on, the change is refused and nothing is written. Nobody overwrites the work of somebody else
   without seeing it.
3. **A change can be repeated.** The document keeps a hash of its last write: who wrote it and what it said. A change
   that names the revision before the current one, with that hash, is the last one sent again.
4. **A change states all lines as they will be.** There is one command per document and no command per line. A line that
   is named by its id keeps it, because days were recorded for it.
5. **What identifies the document stays**: the customer or supplier, and the currency of a sales document, which the
   database protects. A draft for somebody else is another draft.
6. **A change ends what was approved**, also when the total is the same, because the approver read other lines. A
   pending request is withdrawn. A decided one keeps its decision as history and no longer counts, so the document can
   be submitted again. This also gives a refused quotation a way forward.
7. **Whoever changed a draft does not approve it**, like whoever drafted it (ADR-0195).
8. **Only a draft changes.** After confirmation or sending, the existing rules hold. An order from a converted quotation
   is not changed even as a draft, because the customer accepted those lines.

## Options

- **An `Idempotency-Key` header with stored answers.** It needs a table of answers and a time after which they are
  removed, and it does not help two people who edit one draft. An id of the document answers "does it exist" for good.
- **Compare the time of the last change.** Two changes can fall in one tick, and a time does not say whether the last
  write was one's own.
- **The last write wins.** Simple, and it loses work silently.
- **Lock a draft while somebody has it open.** The lock stays when a browser is closed.
- **Keep the approval when the total is the same or lower.** Another product, supplier price, or account can hide
  behind an equal total.

## Consequences

- The form of an existing draft and the form of a new one send the same lines.
- A form that is refused can read the draft again and show what is different.
- The hash says only whether two writes are equal. What a draft said before is not kept; the history starts when the
  document is confirmed or sent.
- The older `POST /procurement/purchase-orders` stays as it is, without an id. The application uses the drafts.
- Dates recorded for a line stay with it when the quantity or the product of that line changes.
