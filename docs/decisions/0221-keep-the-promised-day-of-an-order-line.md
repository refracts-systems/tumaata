# ADR-0221: Keep the Promised Day of an Order Line

- Status: Accepted
- Implementation: Implemented
- Implemented in: `8a453192` (2026-12-24), `c3d889ec` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0200 (a sales obligation had quantities and money, and no day)
- Compatible with: ADR-0125, ADR-0202, ADR-0211, ADR-0212
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0222 (letting go of the rest ends a late order), ADR-0224 (a figure for punctual deliveries)
- Changes: `erp/modules/sales/RULES.md`, `erp/modules/procurement/RULES.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Sales rules: [`../../erp/modules/sales/RULES.md`](../../erp/modules/sales/RULES.md)
> - Foundations: [`../proposals/depth-foundations.md`](../proposals/depth-foundations.md)

## Context

An order said how much and for how much money, but not for when. Nobody could ask what has to leave today, which
customers are waiting past the day they were told, or whether we keep our word. An invoice has had a due date from
the start; what we owe the customer had none.

Dynamics 365 keeps requested and confirmed ship and receipt dates per line, for
[purchase orders](https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/supplier-requested-confirmed-dates)
and for [sales orders](https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/planning-optimization/calculate-delivery-dates-using-ctp).
Changing one recalculates its pair, and the pages name no reason or earlier date that is kept. A report on punctual
deliveries that reads only the last date measures against whatever somebody typed last.

## Decision

1. **A line has two independent days: requested and promised.** The first is a fact about the customer, the second is
   ours to keep. Neither is derived from the other.
2. **Another day is added with a reason; none is replaced.** The latest counts for the work. The first stays readable,
   so punctuality can be measured against what we said first.
3. **Days are kept per line, and one command sets them for the whole order.** Most orders have one day. A line that
   comes later gets its own without splitting the order.
4. **Late is computed**: the latest promised day has passed and part of the line is still to be delivered. Units that
   are delivered again count, because the customer still waits for them.
5. **A line without a promised day is never late.** tumaata does not invent a promise. Whoever sells decides to give one.
6. **A late order is a situation of Order-to-Cash.** It goes to who promised the day and to who records deliveries, is
   high after a week, and ends by itself with the delivery or with another day.
7. **A purchase order has the same two days with the sides exchanged**: we ask, the supplier promises. Goods are
   expected on the promised day, or as long as the supplier said nothing on the day we asked for. That differs from
   a sales order on purpose: silence of ours is no promise, but silence of a supplier does not make the goods less
   needed.

## Alternatives

- **One date on the order.** Partial deliveries would have to share it.
- **Compute the promise from stock and lead times.** Useful later as a proposal to the person who promises. There
  are no lead times yet, and a promise that a program made is nobody's.
- **Refuse a day in the past.** Orders are also entered after the fact, and a typing mistake shows itself at once as late.

## Consequences

- "What has to leave today" and "who is waiting" are one list, `GET /sales/due-deliveries`, with another day as input.
- Today is the date in UTC, as in the other situations.
- Orders from before this decision have no days and are not late.
- A figure for punctual deliveries can be computed against the first promise (ADR-0224).
- The printed purchase order does not name the day yet.
- An order whose rest will never come stays late until somebody lets go of the rest (ADR-0222).

## Implementation status

- [x] Requested and promised days of sales orders, due deliveries, and the situation of a late order
- [x] The same for purchase orders, expected arrivals, and the situation of late goods

## Validation

`tests/chains/order-dates.postgres.test.ts`: both kinds, a reason for another day, one line apart from the others, a
partial delivery, the situation and its end, reach, and the database rules.
`tests/chains/purchase-dates.postgres.test.ts`: the same for a purchase, and a day we asked for that no supplier answered.
