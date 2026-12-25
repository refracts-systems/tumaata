# ADR-0224: Measure Punctuality Against the First Promise

- Status: Accepted
- Implementation: Implemented
- Implemented in: `4dc3b651` (2026-12-25)
- Date: 2026-12-25
- Amends: ADR-0221 (a figure for punctual deliveries)
- Compatible with: ADR-0123, ADR-0200, ADR-0222
- Supersedes: None
- Superseded by: None
- Changes: `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The days of an order line: [`./0221-keep-the-promised-day-of-an-order-line.md`](./0221-keep-the-promised-day-of-an-order-line.md)
> - Letting go of the rest: [`./0222-let-go-of-the-rest-of-an-order.md`](./0222-let-go-of-the-rest-of-an-order.md)

## Context

ADR-0221 keeps every day that was promised, and tells when one has passed. Nobody could ask how often a promise is
kept, by us or by a supplier.

What others do:

| System | Behavior |
| --- | --- |
| Odoo | The on-time rate of a vendor counts [only lines of which something was received](https://www.odoo.com/forum/help-1/how-is-the-vendor-on-time-rate-calculated-182460), so a supplier who never delivers has no bad rate |
| SAP S/4HANA | On time in full per order against [the requested day](https://community.sap.com/t5/enterprise-resource-planning-blogs-by-sap/get-more-insights-into-delivery-performance-upload-the-on-time-in-full/ba-p/13351459); one late item makes the whole order fail |
| SAP purchasing | A score per receipt from [the difference with the confirmed day](https://help.sap.com/saphelp_46c/helpdata/en/8d/b97f4b414511d188fc0000e8322f96/content.htm), smoothed into the score before it |
| JD Edwards | Against the promised day, with [days of tolerance and a percentage that is enough](https://docs.oracle.com/en/applications/jd-edwards/supply-management/9.2/eoapr/monitoring-supplier-delivery-performance.html) |

While building this we found that a purchase receipt did not keep the day the goods came in. The date that a person
entered went to the books, and the receipt knew only when it was typed in.

## Decision

1. **A line is punctual when it was complete by the first day that was promised.** Moving a promise is allowed and explained,
   but it does not improve this figure.
2. **Two more figures stand beside it:** complete by the last promised day, and complete by the day the customer
   asked for. The first says whether we do what we said last, the second whether we promise what customers need.
   They are not mixed into one score.
3. **What never came counts.** A line is part of the figure from the day after its first day, delivered or not.
4. **Letting go in time is no failure.** Units let go of by the day are not owed on it. Units let go of later were owed.
5. **A cancelled order is counted apart.** It may be cancelled because the supplier did not deliver or because we changed our
   mind, and nothing recorded says which.
6. **The result is counts, per customer and per supplier, and no percentage or score.** Counts add up over months, and two
   lines do not look like a trend.
7. **A supplier who never answered is held to the day we asked for,** as in ADR-0221.
8. **A purchase receipt keeps the day the goods came in.** Receipts from before use the day they were entered.
9. **Sales answers for deliveries and Procurement for arrivals,** with the right to read their orders. The meaning of the
   counts is shared.

## Alternatives

- **A tolerance of some days.** It hides whether days are kept. A reader can decide that a week is fine; the
  situation of a late order already waits for nothing.
- **A figure per order.** One late line of forty would say the same as forty late lines.
- **A KPI with a target in Insights.** Its figures and targets are amounts of money (ADR-0123, ADR-0201). A target for a
  share needs a unit on both, and can follow when somebody sets one.

## Consequences

- An order that nobody promised a day for is in no figure, so the figures say nothing about it.
- A line whose first day was typed wrong stays measured against the wrong day. Its history shows it.
- Days are dates in UTC, as in the other situations.

## Validation

`tests/chains/order-dates.postgres.test.ts` and `tests/chains/purchase-dates.postgres.test.ts`: a day that was moved,
a rest let go of before and after its day, a cancelled order, something never received, a receipt entered later, and
the period. `framework/foundation/time/tests/punctuality.test.ts`: the counts.
