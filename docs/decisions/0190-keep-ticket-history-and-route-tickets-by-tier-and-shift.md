# ADR-0190: Keep Ticket History and Route Tickets by Tier and Shift

- Status: Accepted
- Implementation: Implemented
- Implemented in: `81681175` (2026-12-24), `83a440e8` (2026-12-24), `fb1b86ea` (2026-12-24), `bbea07ed` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0132 (decision 2: what a ticket records; decision 3: where the priority comes from)
- Compatible with: ADR-0037, ADR-0091, ADR-0136, ADR-0187
- Supersedes: None
- Superseded by: None
- Changes: extensions/helpdesk/RULES.md

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Helpdesk: [`./0132-adopt-a-helpdesk-extension-for-work-without-a-document.md`](./0132-adopt-a-helpdesk-extension-for-work-without-a-document.md)
> - Audit authority of each owner: [`./0037-define-p3-audit-event-and-delivery-boundary.md`](./0037-define-p3-audit-event-and-delivery-boundary.md)
> - Current rules: [`../../extensions/helpdesk/RULES.md`](../../extensions/helpdesk/RULES.md)
> - The mockup that asks for it: [`../proposals/mockup-screens-backend.md`](../proposals/mockup-screens-backend.md)

## Context

Board A5 shows a service desk of an IT department. ADR-0132 built the ticket, its due instant, and the
incident. The board also needs four things that no table holds:

- what happened to a ticket, in rows nobody can edit. Today a change overwrites the ticket, so nobody
  can tell who assigned it, or read the first resolution of a ticket that was reopened;
- a priority that follows from the impact and the urgency, so an agent does not choose it freely;
- a second and a third tier, with a note going up and a reason coming back;
- a handover between shifts that the next shift accepts.

The clock of the first response and the pause while a ticket waits are not here: what stops the clock
is an open decision of the owner (B-24 in the gap register).

## Decision

1. **Every change of a ticket writes one history row** in the same transaction, in
   `helpdesk.ticket_events`: who, when, what kind of change, the status and assignee it left, and a
   note. The rows are append-only, enforced by the database. Whoever may read the ticket reads its
   history. A ticket older than the table starts with the one fact that is known: who created it, and
   when.
2. **Priority follows from impact and urgency**, each high, medium, or low. Both high is critical; one
   high and one medium is high; two medium, or one high and one low, is normal; everything else is low.
   A caller gives either both or a priority, never the three together, and the ticket keeps the impact
   and the urgency it was given. Naming a priority directly stays possible for callers that have no
   form.
3. **A ticket is at tier 1, 2, or 3.** The assignee or a resolver raises it one tier with a note, or
   returns it one tier with a reason. Both free the ticket: it goes back to `open` without an assignee,
   in the queue of the other tier. The due instant does not move, because the requester still waits.
4. **A shift hands over named tickets to one person**, with a note for each ticket. The receiver accepts
   the whole handover, which makes them the assignee, or returns it with a reason, which changes no
   ticket. Until then the sender stays the assignee. A ticket is in at most one open handover.
5. **Notes between agents are not for the requester.** A requester without the read right sees that a
   ticket was raised, returned, or handed over, but not the note.

## Alternatives Considered

- **History from the outbox events.** Rejected: ADR-0037 makes each owner's own facts the audit
  authority, and delivery events may be removed after delivery.
- **A free-text comment instead of tiers.** Rejected: a queue per tier needs a stored tier, and nobody
  can require a comment.
- **A tier per team.** Not now: Helpdesk has no teams, and the teams of ADR-0171 carry role grants, not
  work. A tier can point at a team later.
- **A handover to a desk instead of a person.** Not now, for the same reason. The sender names the
  person who starts the next shift.
- **A handover that moves tickets at once.** Rejected: a ticket would then sit with someone who has not
  arrived.

## Consequences

### Positive

- The full course of a ticket can be read and cannot be rewritten.
- Two agents give the same report the same priority.
- A ticket always has one holder during a change of shift.

### Negative

- Each change writes a second row.
- Raising a ticket loses the assignee, so tier 2 has to assign it again.

### Risks

- A requester reads an internal remark in the resolution. Mitigation: the resolution was always visible
  to the requester; notes between agents are left out (decision 5).

## Validation

- Each command leaves exactly one row per ticket, and an update, a delete, or a truncate of the history
  fails in the database.
- The nine pairs of impact and urgency give the priorities of decision 2.
- Raising above tier 3, returning below tier 1, and a missing note are refused.
- Two handovers cannot hold the same ticket, and a returned handover changes no assignee.

## Implementation status

Implemented as of 2026-12-24. The current rules are in
[`RULES.md`](../../extensions/helpdesk/RULES.md).

- [x] Ticket history (decision 1)
- [x] Priority from impact and urgency (decision 2)
- [x] Tiers (decision 3) and notes hidden from the requester (decision 5)
- [x] Shift handover (decision 4)
