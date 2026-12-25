# ADR-0181: Date the Prices of a Price List

- Status: Accepted
- Implementation: Implemented
- Implemented in: `396b1998` (2026-12-23)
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
> - Dated tax rates, the same pattern: [`./0119-date-tax-rates-with-periods-on-the-tax-code.md`](./0119-date-tax-rates-with-periods-on-the-tax-code.md)

## Context

A price list holds one price per product, and setting a price overwrites the old one. The price list
mockup (board E14, about 400 products) needs a price that starts on a later date, a price for a
limited period, removing a price, and saving many prices together. An overwritten price also leaves
no record of what was charged from which day.

Tax codes already have dated rates: a rate applies from its `effective_from` date until a later one
starts (ADR-0111).

## Decision

1. **A price is a row per price list, product, and start date.** A regular price has no end date: the
   one with the latest start date on or before a day applies.
2. **Removing a price is a row without a price.** From its date the product has no price on the list.
3. **A temporary price is a row with a last day.** It wins over the regular price through that day;
   then the regular price of the day applies again, also one that was set in the meantime. A new price
   ends a temporary one that still runs on its start date and replaces those that start within its
   period, so the temporary prices of a product never overlap. A database constraint enforces that.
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

- **Start and end dates on every row**, as some ERPs have. Regular prices would then need a rule
  against gaps and overlaps, and an end date on each change.
- **A temporary price as two rows**, the second a copy of the regular price for the day after. It was
  built first and rejected before release: shortening the period, changing the regular price, or
  cancelling the second row left the wrong price in effect.
- **One current price plus a table of scheduled changes.** A job must then apply each change on its
  day, and a late job charges the wrong price.
- **Prices per quantity.** Not requested for these screens; it would add a quantity to the key.

## Consequences

- The history of a price is kept from this change on.
- Every command that reads or writes a price needs the tenant's date from its caller.
- A temporary price inside a longer one ends the longer one; the rest of it must be entered again.

## Implementation status

Compared with the code on 2026-12-23.

- [x] Dated rows, and the price in effect on a date (decisions 1 and 7)
- [x] A row without a price is read as no price (decision 2, reading)
- [x] Past start dates are refused (decision 4)
- [x] Quotations use the tenant's date (decision 5)
- [x] Removing prices and cancelling schedules (decisions 2 and 4)
- [x] Temporary prices, with the overlap constraint (decision 3)
- [x] Saving many prices (decision 6)
