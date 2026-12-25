# ADR-0192: Close Stock Days Per Legal Entity

- Status: Accepted
- Implementation: Implemented
- Implemented in: `423312bd` (2026-12-24)
- Date: 2026-12-24
- Amends: None
- Compatible with: ADR-0021, ADR-0100, ADR-0117, ADR-0140, ADR-0187
- Supersedes: None
- Superseded by: None
- Changes: erp/modules/inventory/RULES.md

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rule: [`INV-DAY-1`](../../erp/modules/inventory/RULES.md)
> - The proposal with the owner's decisions: [`../proposals/day-close.md`](../proposals/day-close.md)

## Context

The owner decided on 2026-11-25 that a day closes in two independent parts, stock and cash, that the
stock cut-off is a hard refusal, and that a day is the calendar date in the legal entity's time zone. An
entity had no time zone, and nothing stopped a movement dated yesterday from being posted today. This
decision covers the stock part. The cash part follows separately.

## Decision

1. **A legal entity may have a time zone of its own.** Without one it follows the tenant's (ADR-0021).
2. **One closed-through date per legal entity.** Closing a day closes every day before it, so there is no
   gap to look for. Reopening a day opens it and every later one.
3. **The database refuses the movement.** A trigger on the movements table checks every receipt and issue.
   Sales deliveries, supplier receipts, returns, counts, transfers, and corrections all write there, so no
   path has to remember the check.
4. **A movement belongs to a day.** A valued movement belongs to its posting date. One without a date
   belongs to the moment it is written. The change stores the instant the last closed day ends, so an
   undated movement needs no time zone lookup.
5. **Today can be closed, a later day cannot.**
6. **Changes are kept**, with who, when, and the reason for a reopening. Closing and reopening are separate
   capabilities, and both can be limited to a legal entity (ADR-0187).

## Alternatives Considered

- **A check in each posting module.** Rejected: the next path that writes stock could miss it.
- **A row per closed day.** Rejected: a day left open between two closed ones would need a rule of its own.
- **A close of the ledger for the day.** Not decided. Accounting periods already close by month, and an
  invoice for yesterday's delivery may still have to be posted.

## Consequences

### Positive

- Stock reported for a closed day does not change until somebody reopens it, which is recorded.

### Negative

- Every receipt and issue takes a shared lock and one more indexed read.
- After today is closed, a transfer or correction waits until the next day begins.

### Risks

- A tenant that never set a time zone closes its days by UTC. Mitigation: the read returns the zone in use,
  so a screen can show it before the day is closed.

## Validation

- A count dated on or before the closed day is refused, and one dated later is accepted.
- An undated receipt is refused while today is closed and accepted after it is reopened.
- A future day cannot be closed, and a history row cannot be edited.
- A person limited to one entity cannot close another's day.

## Implementation status

Implemented as of 2026-12-24. The current rule is `INV-DAY-1` in
[`RULES.md`](../../erp/modules/inventory/RULES.md).
