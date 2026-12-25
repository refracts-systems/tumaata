# ADR-0233: Tell of Used Time and Quiet Recalls

- Status: Accepted
- Implementation: Implemented
- Implemented in: `386d3df6` (2026-12-25)
- Date: 2026-12-25
- Compatible with: ADR-0129, ADR-0202, ADR-0227, ADR-0230, ADR-0232
- Supersedes: None
- Superseded by: None
- Changes: `extensions/helpdesk/RULES.md`, `extensions/quality/RULES.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Time an agreement includes: [`./0232-count-time-worked-against-an-agreement.md`](./0232-count-time-worked-against-an-agreement.md)
> - Recalls: [`./0230-keep-a-recall-as-a-record.md`](./0230-keep-a-recall-as-a-record.md)

## Context

Two records say what is wrong only to somebody who opens them. The time a customer used is found on the agreement, and who opens it before the
invoice is written finds out too late. A recall shows which customers never answered, but when the work on it stops, nothing
happens. Both have an owner and an end that the records can see, which is what a situation needs (ADR-0202).

## Decision

1. **Included time is told at four fifths, and is high when it is used up.** At four fifths there is still time to talk to the customer.
   It ends by itself with the next month, a correction, or another agreement.
2. **A recall is told after seven days without a contact, and is high after fourteen.** One situation stands for the recall and not for each
   customer, because the work is to go through the list.
3. **Any contact counts as news,** also one where nobody could be reached. The situation asks whether somebody is working on it. How far the recall is
   stays in its report.
4. **A recall that is finished but still open is told as well.** Closing it keeps its report, and that is still work.
5. **They tell who can act:** whoever signs agreements, and whoever may record contacts for recalls, in that legal entity.

## Alternatives

- **A percentage and a number of days in settings.** Nobody has asked for others, and a wrong one is easy to change later, because
  no record depends on it.
- **Count days since each customer was told.** Exact, but it needs the movements of every lot in each run, with the rights to
  read them.
- **Tell the customer automatically that their time is nearly used.** A message outside needs a person first (ADR-0201).

## Consequences

- A customer who uses all their time each month opens this situation each month. A larger agreement ends that.
- The days are calendar days. A recall does not wait for a holiday.

## Validation

`tests/chains/agreement-hours.postgres.test.ts`: under and over four fifths, used up, a new month, and a correction.
`tests/chains/lot-recall.postgres.test.ts`: six, seven, and fourteen days, and news that ends it.
