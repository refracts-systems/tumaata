# ADR-0212: Tell Who Took a Promise That It Was Not Kept

- Status: Accepted
- Implementation: Implemented
- Implemented in: `14b38d20` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0201 (what follows a promise to pay), ADR-0202 (decision 6: one more type)
- Compatible with: ADR-0129, ADR-0180, ADR-0211
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/communication.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Reminders and holds: [`./0201-version-targets-and-recheck-before-sending.md`](./0201-version-targets-and-recheck-before-sending.md)
> - Payment reminders: [`../architecture/communication.md`](../architecture/communication.md) §6.7

## Context

A promise to pay holds the reminders of an invoice or a customer until its day (ADR-0201). After that day the
hold ends in silence and the customer goes back to the ordinary levels. The person who took the promise by
phone hears nothing, although a call is worth more then than another letter.

PeopleSoft records a promised date and amount, marks the promise kept or broken, and gives a broken one to a
person as an action item
([Oracle](https://docs.oracle.com/en/applications/peoplesoft/financials-and-supply-chain-management/9.2.056/peoplesoft-order-to-cash-common-information/customer-promise-tracking.html)).

## Decision

1. **Broken is computed, never stored.** A promise is broken when its day has passed, nobody released it, and
   an invoice that it covers is still open. The promised day itself is still in time. A stored status would have to
   follow every payment, credit, and reversal.
2. **What a promise covers follows from the hold.** A promise about an invoice covers that invoice. One about
   the customer covers what was due by the promised day, not what came due later.
3. **Money that came in counts before somebody applies it.** If unapplied credit covers the invoices of the
   promise, it is not broken. The reminder follows the same rule.
4. **Who took the promise is told,** by the situation `payment_promise_broken`: medium, and high after a week.
   If that person is away or gone, it escalates like every other situation.
5. **A new promise replaces the old one** and ends the situation. The earlier promise stays in the table with
   who replaced it.

## Alternatives

- **A promised amount and a tolerance.** Useful for payment in parts, which a plan with several days would
  describe better. No pilot asked for one.
- **Refuse new orders after a broken promise.** The credit limit already decides that from the debt (ADR-0108).

## Consequences

- The worker runs one more job per legal entity, and its service account needs `communication.reminder.read`
  besides the reading of receivables it already has. Without it the type reports `denied`.
- Reminders start again on the promised day itself, and the situation opens the day after.
- "Kept" is not reported. A share of kept promises per customer can be computed later from the same facts.

## Verification

`erp/runtime/worker/reminders.postgres.test.ts` follows a promise about one invoice, one about a customer, one that
was paid but not applied, a payment, and a new promise.
