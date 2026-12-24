# Helpdesk Rules

> **Status:** Current rules owned by the Helpdesk extension (ADR-0123). This file wins over ADR text
> for what the extension does now; the ADRs named under each rule record why.
>
> **Does not own:** The working calendar (`situations`), the ticket number series (Numbering), or
> approvals (Approvals).

Each rule has an identifier that the test enforcing it names as `[ID]`; `tests/architecture/modules.test.ts`
fails when a rule has no such test or a test names an unknown rule.

Why: [ADR-0132](../../docs/decisions/0132-adopt-a-helpdesk-extension-for-work-without-a-document.md),
[ADR-0136](../../docs/decisions/0136-adopt-per-extension-migration-chains.md),
[ADR-0190](../../docs/decisions/0190-keep-ticket-history-and-route-tickets-by-tier-and-shift.md).

### `HD-AUTH-1` Helpdesk capabilities are denied by default

Creating needs `helpdesk.ticket.create`, assigning `helpdesk.ticket.assign`, resolving
`helpdesk.ticket.resolve`, reading every ticket or the queue `helpdesk.ticket.read`, and creating,
linking, or resolving an incident `helpdesk.incident.coordinate`. Listing incidents needs the read
right, listing who may work a ticket (the holders of `helpdesk.ticket.resolve`) the assign right, and
listing the categories in use the create right.

### `HD-LE-1` A ticket is worked in its own legal entity

A role limited to a legal entity (ADR-0187) creates, reads, assigns, and resolves the tickets of that
entity. The queue of someone with several entities is one list of all their tickets, soonest due first,
and never shows another entity's. An assignee, and the recipient of a handover, may resolve tickets in
the ticket's entity. Incidents group tickets of any entity, so they need a tenant-wide grant.

### `HD-NUM-1` A ticket is numbered per legal entity and due in working days

A ticket takes the next gapless `HD/<fiscal year>/<value>` number of its legal entity. Its due instant
is the creation instant plus 1, 2, 5, or 10 working days for critical, high, normal, or low priority,
on the legal entity's working calendar. A ticket past its due instant and not resolved is `breached`
in the queue, which orders open tickets by due instant.

### `HD-PRI-1` Impact and urgency give the priority

A ticket created with an impact and an urgency (high, medium, or low) takes its priority from the two,
and keeps both. A priority beside them, or one of them alone, is refused. A caller may name a priority
instead; with neither, the priority is normal.

| Impact \ urgency | High     | Medium | Low    |
| ---------------- | -------- | ------ | ------ |
| High             | critical | high   | normal |
| Medium           | high     | normal | low    |
| Low              | normal   | low    | low    |

### `HD-VIS-1` A person reads their own tickets

A requester and an assignee read their own tickets without `helpdesk.ticket.read`; another person's
ticket reads as `TicketNotFound`, never as denied, so its existence is not disclosed.

### `HD-ASG-1` A ticket is assigned only to someone who may resolve it

The assignee must hold `helpdesk.ticket.resolve`, the list the assign screen offers; anyone else is
refused (`TicketAssigneeRefused`). An assignee reads the ticket without the read right, so assigning
it to an unknown or unauthorized account would disclose it or leave it with nobody.

### `HD-STA-1` Status moves forward by commands

A ticket is `open`, `in_progress`, `waiting`, `resolved`, or `closed`. A resolved ticket can reopen,
which clears its resolution; a closed ticket cannot move (`TicketInvalidState`).

### `HD-TIER-1` A ticket moves one tier at a time, with a note

A ticket starts at tier 1. Its assignee, or whoever may resolve tickets, raises it to the next tier with
a note, up to tier 3, or returns it one tier with a reason, down to tier 1 (`TicketTierInvalid`). Either
way it is `open` again without an assignee, and its due instant stays. The queue can be read for one
tier.

### `HD-SHIFT-1` A handover moves tickets only when it is accepted

An agent offers unresolved tickets they hold to one other person who may resolve tickets, with a note
for each. A ticket waits in at most one handover (`HandoverTicketRefused`). Only the recipient answers.
Accepting makes them the assignee of every ticket the sender still holds; a ticket that moved on
meanwhile stays where it is. Returning needs a reason and changes no ticket.

### `HD-SUB-1` A ticket never stands for a document

A ticket whose subject type starts with `approvals.` is refused (`TicketSubjectRefused`), and the
database check `tickets_subject_not_approval_check` refuses it when written directly.

### `HD-INC-1` An incident groups tickets and resolves the open ones once

A ticket belongs to at most one incident (`TicketAlreadyInIncident`). Resolving an incident resolves
exactly its still-open tickets, each keeping its own note; resolving it again, or an unknown incident,
fails (`IncidentInvalidState`, `IncidentNotFound`). Closing a ticket never closes its incident.

### `HD-HIS-1` Every change of a ticket stays in its history

Creating, assigning, moving, resolving, closing, reopening, and linking a ticket each write one row in
the same transaction: who, when, the status and assignee it left, and the resolution or the incident's
title. Resolving an incident writes one row for each ticket it resolves. Whoever may read the ticket
reads its history; a requester without the read right does not get the notes agents wrote for each other
when they raised, returned, or handed over the ticket. The database refuses to change, delete, or truncate the rows.

### `HD-MIG-1` The extension owns its migration chain

The extension's tables exist only after its own chain runs; the core chain leaves no `helpdesk`
objects, and the chain is recorded in `system.extension_migrations_helpdesk`, once per migration.
