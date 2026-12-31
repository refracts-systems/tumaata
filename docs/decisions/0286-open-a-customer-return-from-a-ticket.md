# ADR-0286: Open a Customer Return From a Ticket

- Status: Accepted
- Implementation: Implemented (the screen is drawn on the design canvas and built with the interface)
- Date: 2026-12-31
- Amends: ADR-0132 (what a person can do from a ticket), ADR-0285 (closes its second gap)
- Compatible with: ADR-0091, ADR-0133, ADR-0136, ADR-0190, ADR-0200, ADR-0211
- Supersedes: None
- Superseded by: None
- Amended by: None
- Changes: `extensions/helpdesk/RULES.md`, `erp/modules/sales/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Helpdesk: [`./0132-adopt-a-helpdesk-extension-for-work-without-a-document.md`](./0132-adopt-a-helpdesk-extension-for-work-without-a-document.md)
> - Place of a module: [`./0285-place-a-module-by-what-the-core-needs.md`](./0285-place-a-module-by-what-the-core-needs.md)
> - Rules of the module: [`../../extensions/helpdesk/RULES.md`](../../extensions/helpdesk/RULES.md)

## Context

A customer reports a broken item. The report becomes a ticket, and the return is started elsewhere by somebody who types the
delivery and the reason again. Nothing says afterwards which ticket the return came from.

Odoo opens [a return, a credit note, or a repair](https://www.odoo.com/documentation/18.0/applications/services/helpdesk/advanced/after_sales.html)
from a ticket. Dynamics 365 starts [a return from a work order](https://learn.microsoft.com/en-us/dynamics365/field-service/process-return).
SAP opens the service order screen of S/4HANA from its service system (ADR-0285).

Sales owns the return: its number, its approval, what may still be returned, and its state (`SAL-RET-1`, `SAL-RET-2`). A ticket never
stands for a document (ADR-0132 decision 5).

## Decision

1. **A ticket opens the return by asking Sales.** Helpdesk calls `requestReturn` of the public entry point of Sales, with the
   customer as its origin. Helpdesk stays an extension, and Sales does not know that tickets exist.
2. **Two rights are needed.** The caller is the assignee or may resolve the ticket, and has the rights of Sales to request a
   return and read the order. The ticket lends no right, and the role for service agents is not widened. A company gives an
   agent the second role when it wants that.
3. **The delivery has to fit the ticket.** It belongs to the legal entity of the ticket and, when the ticket names a customer, to
   that customer. A ticket without a customer may still open a return, because many reports come in without one.
   Sales lists the newest deliveries of a customer with what can still be returned, so the agent chooses one instead of typing
   its number.
4. **The return, the link, and the history row are written together or not at all.** The caller gives the id of the return.
   Repeating the request opens it once. A return comes from one ticket; a ticket can open several.
5. **Only an unresolved ticket opens a return.** A repeated request is still answered after the ticket was resolved.
6. **The ticket keeps the id and the number, never the state.** Both never change. The state is read from Sales each time, with the
   rights of the reader; whoever lacks them sees the number. The rows are append-only.
7. **The ticket goes on by itself.** Its status and its clock do not change when the return is opened, accepted, or closed. The
   agent resolves the ticket when the customer has their answer, which can be before or after the goods arrive.

## Alternatives Considered

- **Close the ticket when the return is accepted.** It would tie two states that answer two questions, and make the ticket stand
  for the document.
- **A `ticket_id` on the return in Sales.** The core would then carry a column for an extension.
- **The subject of the ticket as the link.** A ticket has one subject, given when it is created, and can open two returns.
- **Let a ticket act for an agent without rights in Sales.** A ticket would then be a way around the rights of Sales.
- **A general link from a ticket to any document.** Credit notes and repairs have other rules for who may ask and what fits. One
  that is needed gets its own command.

## Consequences

- The delivery and the return are typed once, and the return can be traced to the report.
- Helpdesk depends on Sales. A company without Sales rights for its agents works as before.
- A company has to give the second role on purpose; until then the agent asks a colleague in sales.
- The return does not show its ticket in Sales. An extension that wants to add this needs a place in the core, which is the first gap
  of ADR-0285.

## Validation

- `tests/chains/ticket-returns.postgres.test.ts` opens a return from a delivered order and proves decisions 1 to 7.
- `pnpm run boundary:lint` refuses an import of Helpdesk in Sales.
