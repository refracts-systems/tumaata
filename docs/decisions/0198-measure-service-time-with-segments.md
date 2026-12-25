# ADR-0198: Measure Service Time with Segments and Evidence

- Status: Accepted
- Implementation: Implemented
- Implemented in: `ca523ba5` (2026-12-24), `d0975cd3` (2026-12-24), `cacbd8dc` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0132 (the due time of a ticket in whole working days)
- Compatible with: ADR-0126, ADR-0129, ADR-0162, ADR-0190
- Supersedes: None
- Superseded by: None
- Changes: `extensions/helpdesk/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - How the foundations fit together: [`../proposals/depth-foundations.md`](../proposals/depth-foundations.md)
> - Helpdesk rules: [`../../extensions/helpdesk/RULES.md`](../../extensions/helpdesk/RULES.md)
> - The review with a worked example: [`../proposals/scope-sla-and-work.md`](../proposals/scope-sla-and-work.md)

## Context

A ticket has one due instant: its creation plus some working days. It cannot pause, cannot measure the
first answer, and cannot explain why it is late. The large suites have two clocks and pause them when a
ticket enters a chosen status. A status proves nothing: an agent who sets "waiting for customer" without
writing to the customer stops the clock.

## Decision

1. **A clock is a list of segments.** Each segment has a start, an end, a mode (`running` or `paused`), a
   reason, an actor, and its evidence. Used time is the working time of the running segments. The due
   instant follows from the segments, the target, and the calendar; nobody types it.
2. **A ticket has two clocks:** first response and resolution. First response never pauses.
3. **Resolution pauses only with evidence that the customer was asked:** the outgoing message, a reason,
   and a time to look again. The customer's reply resumes it, and so does the review time when no reply
   came. Waiting for a colleague or a supplier does not pause it; it is shown as the reason for the delay.
4. **Calendars count working time, not days.** A calendar version has a time zone, weekly hours, breaks,
   and dates that differ. A clock keeps the version it started with. The present working-day calendar
   becomes a calendar with a nominal day.
5. **A target comes from the most specific promise:** the customer's contract, then the category and
   priority, then the default of the legal entity. The clock stores which one it used and why.
6. **A change starts a new segment, never a new history.** With a new priority the time already used
   still counts. Reopening starts a new cycle linked to the old one. A breach that happened stays.
7. **Each threshold fires once per cycle,** at 50%, 75%, and 100% by default, from the database clock, also
   when no screen is open. What happens then is a Situation, so escalation stays in one place.
8. **The clock is a pure function that owns no ticket.** Helpdesk is its first user. Approval waiting times
   and situations move to it when they need hours, and not before.

## Alternatives Considered

- **Pause by status.** Rejected for the reason above. A tenant may still map a status to "ask for evidence".
- **Store only a due time and shift it.** Rejected: it cannot answer how long the customer took, and one
  wrong shift is invisible.
- **A shared service module now.** Rejected: one user does not need one (AGENTS.md, extract).

## Consequences

### Positive

- "Why is this late?" is answered by the list of segments.
- Contracts, several time zones, and monthly compliance need new data, not a new model.

### Negative

- More rows per ticket, and calendars need care at the edges of a day.
- An agent cannot stop the clock after a phone call without recording what was asked.

## Validation

- The worked example in the review gives the same minutes and shares.
- A pause without a message is refused. A reply that races with the review job resumes the clock once.
- A new calendar version changes no running clock.
- A threshold fires once when two workers run at the same time.

## Implementation status

Implemented as of 2026-12-24. The current rules are `HD-SLA-1`, `HD-ASK-1`, `HD-TGT-1`, and `HD-AGR-1` of the
[Helpdesk rules](../../extensions/helpdesk/RULES.md).

- [x] A clock as segments with cause, actor, and evidence (decision 1)
- [x] First response and resolution clocks (decision 2)
- [x] A pause only with a message, a reason, and a time to look again (decision 3)
- [x] Published service hours with a time zone, breaks, and dates that differ, kept by each clock (decision 4)
- [x] Situations count the same service hours (decisions 4 and 8): the working days an approval may wait and
      those before an escalation are days of the published hours, or whole calendar days until some are
      published. A due time that is set already stays, and what belongs to the whole tenant counts Monday to
      Friday
- [x] Targets by category and priority, by priority, and by default (decision 5)
- [x] A target from the customer's contract: a service agreement with its own period, targets, and hours
      (decision 5), and a report of how the promises were kept
- [x] Priority changes, and reopening as a new cycle (decision 6)
- [x] A Situation at 50%, 75%, and 100% (decision 7, [ADR-0202](./0202-let-owners-contribute-situation-types.md))
- [x] A pure clock that knows no ticket (decision 8)
