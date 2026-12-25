# ADR-0227: Tell of Stock Near Its Last Day

- Status: Accepted
- Implementation: Implemented
- Implemented in: `9a371aca` (2026-12-25)
- Date: 2026-12-25
- Amends: None
- Compatible with: ADR-0129, ADR-0140, ADR-0197, ADR-0202, ADR-0213, ADR-0226
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/inventory/RULES.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Inventory rules: [`../../erp/modules/inventory/RULES.md`](../../erp/modules/inventory/RULES.md)
> - Test a lot again: [`./0226-test-a-lot-again-before-it-leaves.md`](./0226-test-a-lot-again-before-it-leaves.md)

## Context

An expired lot does not leave, and neither does one that has to be tested again. Nobody heard of it before that. The list
of lots can be filtered, but only by who thinks of it, and the day after is too late to sell the goods or to have
them tested in time.

- Odoo has an [alert date](https://www.odoo.com/documentation/master/applications/inventory_and_mrp/inventory/product_management/product_tracking/expiration_dates.html),
  a number of days before the expiry that is set per product.
- Oracle sends [reminders for lots that are nearing their expiration](https://docs.oracle.com/en/cloud/saas/readiness/scm/25c/inv25c/25C-inventory-wn-f38385.htm)
  to a recipient group, by e-mail or text message, and can request a move to quarantine. Both run only when a process is
  scheduled.

A reminder per lot has two weaknesses. A warehouse with hundreds of lots gets hundreds of messages, and none of them
knows whether somebody dealt with it.

## Decision

1. **A lot is near its last day in the last 30 days, but never before the last third of its life.** The last day is
   the retest date, or else the expiry. Life starts with production, or else when the lot was first known. Yogurt that
   lives thirty days is near after twenty, and flour that lives two years a month before. Nobody has to set
   a number per item.
2. **Only usable units count.** Units in inspection or blocked cannot leave anyway, and somebody put them there.
3. **One situation stands for a warehouse, not for a lot.** The work is to go through the list: sell, test, block, or remove.
   It is medium while everything may still leave, and high once a lot may not.
4. **It ends when nothing is near any more.** Nobody marks it as done.
5. **It has a flow of its own, `stock`,** and tells whoever may block stock, in that legal entity. Stock belongs neither
   to a sale nor to a purchase.
6. **Nothing is blocked, moved, or marked down by a clock.** The dates themselves already refuse a delivery.

## Alternatives

- **Days per item, as Odoo has.** They have to be kept for every item, and one that is forgotten warns too early or
  not at all. A setting can be added where the rule turns out wrong.
- **A situation per lot.** Exact, but a delivery of fifty lots would open fifty and escalate each.
- **Block expired units automatically.** It would say that somebody looked at them.

## Consequences

- A warehouse that always holds short-lived goods often has this situation open. Whoever took it is not told again
  before it gets worse.
- A second lot that comes near its date joins the situation that is open, without another notice.
- Serials and items without lots have no dates, and are never near one.

## Validation

`tests/chains/lots-near-date.postgres.test.ts`: a short and a long life, a retest date, a day that passed, units that were
blocked, a lot that was tested again, two warehouses, and an expired lot.
