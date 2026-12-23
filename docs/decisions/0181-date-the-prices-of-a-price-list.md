# ADR-0181: Date the Prices of a Price List

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-23
- Amends: None
- Compatible with: ADR-0099, ADR-0101, ADR-0111, ADR-0123
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/sales/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../../erp/modules/sales/RULES.md`](../../erp/modules/sales/RULES.md)
> - Dated tax rates, the same pattern: [`./0111-build-indonesian-localization-in-two-stages.md`](./0111-build-indonesian-localization-in-two-stages.md)

## Context

A price list holds one price per product, and setting a price overwrites the old one. The price list
mockup (board E14, about 400 products) needs a price that starts on a later date, a price for a
limited period, removing a price, and saving many prices together. An overwritten price also leaves
no record of what was charged from which day.

Tax codes already have dated rates: a rate applies from its `effective_from` date until a later one
starts (ADR-0111).

## Decision

1. **A price is a row per price list, product, and start date.** The price in effect on a date is the
   row with the latest start date on or before it. A row has no end date, so periods cannot overlap.
2. **Removing a price is a row without a price.** From its date the product has no price on the list.
3. **A temporary price is two rows**: the temporary price, and on the day after its last day the
   price that would have applied that day without it, or no price. An existing row on that day is
   kept. The second row is a copy: changing the regular price later does not change it.
4. **A price whose start date has passed cannot be changed or removed.** A price that starts today or
   later can. "Today" is the tenant's calendar date. Sales enforces this, because PostgreSQL does not
   know the tenant's date from the row.
5. **A quotation uses the prices in effect on the tenant's date when it is drafted**, and keeps them.
   The caller cannot choose the date. Orders and invoices keep the quotation's price as before.
6. **Saving many prices is one transaction.** Each entry states the price the caller saw. If one was
   changed since, nothing is saved and the products are named.
7. **Existing prices start on 1970-01-01**, which means "from the beginning". Reads do not show it as
   a real start date.

## Alternatives Considered

- **Start and end dates on one row**, as some ERPs have. It needs a rule against overlapping periods
  and a second row anyway for the price after the period.
- **One current price plus a table of scheduled changes.** A job must then apply each change on its
  day, and a late job charges the wrong price.
- **Prices per quantity.** Not requested for these screens; it would add a quantity to the key.

## Consequences

- The history of a price is kept from this change on.
- Every command that reads or writes a price needs the tenant's date from its caller.
- After an ended temporary price, the person sees two scheduled rows, not one period.

## Implementation status

Compared with the code on 2026-12-23.

- [x] Dated rows, and the price in effect on a date (decisions 1 and 7)
- [x] A row without a price is read as no price (decision 2, reading)
- [x] Past start dates are refused (decision 4, setting a price)
- [x] Quotations use the tenant's date (decision 5)
- [ ] Removing prices and cancelling schedules (decisions 2 and 4)
- [ ] Temporary prices (decision 3)
- [ ] Saving many prices (decision 6)
