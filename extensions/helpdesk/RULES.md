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
[ADR-0190](../../docs/decisions/0190-keep-ticket-history-and-route-tickets-by-tier-and-shift.md),
[ADR-0198](../../docs/decisions/0198-measure-service-time-with-segments.md).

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

### `HD-NUM-1` A ticket is numbered per legal entity and due by its clock

A ticket takes the next gapless `HD/<fiscal year>/<value>` number of its legal entity. Its due instant is
the one of its resolution clock (`HD-SLA-1`). A ticket past its due instant and not resolved is `breached`
in the queue, which orders open tickets by due instant.

### `HD-SRC-1` One letter gives one ticket

An outside application may create tickets, in its own name or for a person who agreed
([ADR-0317](../../docs/decisions/0317-answer-who-wrote-a-letter-and-take-work-from-outside.md)). A ticket keeps that application as
its `source`, with the `sourceReference` the application gave, such as the `Message-ID` of a letter. The same
application with the same reference again gets the first ticket unchanged, and no number is used. A caller who may not read that
ticket is refused and learns only that there is one. Nobody else can name a source.

### `HD-SLA-1` Two clocks measure a ticket in service time

A ticket starts a first response clock and a resolution clock. A clock is a list of segments, each
`running` or `paused` with its cause, actor, and evidence. Its used time is the service time of its running
segments, and its due instant follows from them, its target, and its hours. Nobody types either. The first
message from an agent, or the resolution, ends the first response, which never pauses.

A clock keeps the service hours it started with; `situations` publishes them per legal entity in versions.
They are what the company promises, not when a person works: shifts and leave do not change a clock.
Until some are published, a working day of the calendar counts from midnight to midnight UTC. A new
priority brings its target from that moment: the time used still counts, a target that is used up already
is breached from then, and a breach that happened stays. Reopening starts the next cycle of the resolution
and leaves the finished one. The database refuses to change a segment other than to end it, a finished
clock, its hours, or a breach.

`listClocks` shows both clocks to whoever may read the ticket, with the segments, the share used, and when
50%, 75%, and 100% are reached. At each, the assignee is told once through a situation of the ticket, which
resolves when the clock ends ([ADR-0202](../../docs/decisions/0202-let-owners-contribute-situation-types.md)). A ticket from before there were
clocks keeps its due instant until it is asked about or gets another priority; then its resolution clock
is counted from its creation.

### `HD-ASK-1` Only a question to the requester stops the clock

The assignee, or whoever may resolve tickets, asks the requester with a message, a reason, and a time to
look again, ahead and at most 30 days. That is the only way to pause the resolution clock; the database
refuses a pause without the three. Moving a ticket to `waiting` for a colleague or a supplier does not. The
clock goes on at the first of the requester's answer, a change that takes the ticket out of `waiting`, and
the time to look again, which needs no job. The due instant meanwhile assumes that nobody answers. An
agent cannot ask about a ticket they requested themselves (`TicketAskRefused`). The requester reads the
message and the reason; messages are never edited.

### `HD-TGT-1` The most specific promise counts

A legal entity sets working minutes to the first response, which may be none, and to the resolution, for a
priority and, when it promises something else, for a category and priority
(`helpdesk.target.configure`), and says why
([ADR-0277](../../docs/decisions/0277-keep-why-a-rule-changed.md)). A new clock takes the category's, else the priority's, else 1, 2, 5, or 10
working days to resolve a critical, high, normal, or low ticket, without a first response. The clock keeps
its target and which of the three it was. An agreement with the customer comes first (`HD-AGR-1`).

### `HD-AGR-1` A service agreement promises one customer more than everybody gets

Whoever holds `helpdesk.service_agreement.configure` signs an agreement of a legal entity with a customer: the
reference of the contract, its first and last day, targets by priority and by category, and, when they
differ, service hours of its own. A customer has at most one agreement on a day
(`ServiceAgreementOverlaps`). The terms are never edited: an agreement can get an earlier last day once, with
a reason, and the next one is signed after it. The database holds all of this.

A ticket may name its customer, a party with an active relationship in the legal entity
(`TicketCustomerRefused`). A clock that starts asks the agreement in force that day in the time zone of the
entity. When it has a target for the priority, the clock takes that target and the agreement's hours, as
written: a day off of the company does not count against the customer. Otherwise `HD-TGT-1` applies. A new
priority brings the agreement's target too, but a clock keeps the hours it started with. An agreement that
ends changes no clock.

`serviceReport` (`helpdesk.ticket.read`) counts the clocks that ended in a period, for a legal entity or one
customer: promised, kept, and breached by metric and priority, and those without a promise.

### `HD-TIME-1` Time worked is recorded on the ticket and counts against the agreement

Whoever holds `helpdesk.ticket.resolve` records their own time on a ticket: a day that has come in the time
zone of the entity (`TimeEntryRefused`), 1 to 1440 minutes, and what was done. The caller gives the id, so a
repeated request records it once. An entry is never edited. Its author withdraws it with a reason, as does
whoever holds `helpdesk.ticket.assign`; for others it reads as `TimeEntryNotFound`. The database holds this.
The requester of a ticket does not read its time.

An agreement (`HD-AGR-1`) can include a number of minutes, for each month or for all of it. `agreementUse`
(`helpdesk.ticket.read`) gives, for the period a day is in, the time worked on the tickets of the customer,
by ticket, and what remains, which goes below zero. The day of the work decides which agreement and which
month it uses. A month is cut to the days of the agreement and leaves nothing to the next. Time with a reason
to be free for the customer is counted apart, and a withdrawn entry not at all. Nothing is refused when no
time remains (ADR-0232).

### `HD-TIME-2` People are told before the included time is used up

The situation `allowance_used` is open for an agreement in force whose customer used four fifths of the
included time, and high once all of it is used. It tells whoever holds
`helpdesk.service_agreement.configure`, and ends when a new month starts, a correction takes time away, or
another agreement follows (ADR-0233).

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
it to an unknown or unauthorized account would disclose it or leave it with nobody. When an assignee loses
that right, warnings about the ticket go to who can assign it (ADR-0229).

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

### `HD-OBJ-1` A ticket shows beside its document only to who may read the ticket

The chain of a document, the search, and a list of work show a ticket to its requester, its assignee, and whoever may
read the tickets of its legal entity (ADR-0314). For everybody else it is not there, also when they may read the document.

### `HD-RET-1` A ticket opens a customer return and leaves it to Sales

The assignee, or whoever may resolve the ticket, opens a customer return from an unresolved ticket. Sales
checks the caller's own rights and its own rules, and the return, the link, and the history row are written
together or not at all. The delivery belongs to the legal entity of the ticket, and to its customer when the
ticket names one; a return comes from one ticket (`TicketReturnRefused`). Repeating the request with the same
id opens it once, also after the ticket was resolved. The status and the clock of the ticket do not change.
The ticket keeps the id and the number of the return, in rows the database refuses to change, delete, or
truncate; the state is read from Sales, and a caller without that right sees the number only.

### `HD-INC-1` An incident groups tickets and resolves the open ones once

A ticket belongs to at most one incident (`TicketAlreadyInIncident`). Resolving an incident resolves
exactly its still-open tickets, each keeping its own note; resolving it again, or an unknown incident,
fails (`IncidentInvalidState`, `IncidentNotFound`). Closing a ticket never closes its incident.

### `HD-HIS-1` Every change of a ticket stays in its history

Creating, assigning, moving, resolving, closing, reopening, and linking a ticket each write one row in
the same transaction: who, when, the status and assignee it left, and the resolution or the incident's
title. Resolving an incident writes one row for each ticket it resolves. Whoever may read the ticket
reads its history; a requester without the read right does not get the notes agents wrote for each other
when they raised, returned, reprioritized, or handed over the ticket. The database refuses to change, delete, or truncate the rows.

### `HD-MIG-1` The extension owns its migration chain

The extension's tables exist only after its own chain runs; the core chain leaves no `helpdesk`
objects, and the chain is recorded in `system.extension_migrations_helpdesk`, once per migration.
