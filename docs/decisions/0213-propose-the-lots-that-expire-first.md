# ADR-0213: Propose the Lots That Expire First

- Status: Accepted
- Implementation: Implemented
- Implemented in: `bd94634e` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0131 (decision 8: stock was not picked by expiry)
- Compatible with: ADR-0140, ADR-0197, ADR-0199, ADR-0210
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0226 (which lots are passed over)
- Changes: `erp/modules/inventory/RULES.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Inventory rules: [`../../erp/modules/inventory/RULES.md`](../../erp/modules/inventory/RULES.md)

## Context

A delivery of a lot item names its lots (ADR-0131), and an expired lot is refused (ADR-0140). Which lot to take is
left to the memory of whoever fills in the delivery. Old lots then stay on the shelf until they expire.

Odoo picks by the removal date: the expiry less a number of days that the product sets
([Odoo](https://www.odoo.com/documentation/17.0/applications/inventory_and_mrp/inventory/shipping_receiving/removal_strategies/fefo.html)).

## Decision

1. **Inventory proposes, a person decides.** `proposeLots` answers which lots to take for a quantity on a day. It
   reserves nothing and writes nothing. The delivery still names its lots and is checked in full.
2. **The first to expire goes first,** then lots without an expiry, the first known first.
3. **Only free units count:** available, and not held by a reservation that names the lot.
4. **The days that must be left belong to the request, not to the item.** A supermarket asks for thirty days, a
   canteen for none. `daysLeft` is a question about this delivery. The proposal starts at the delivery date, so
   it never contains what the delivery would refuse as expired.
5. **What is passed over is shown,** with how much is free of it. Otherwise "short by ten" hides ten units that
   expire tomorrow and could go to somebody else.
6. **Items with serials or without tracking get no proposal.** A serial does not expire.

## Alternatives

- **Fill the lots in automatically at the delivery.** The record would say that a lot left the warehouse while
  the person took another box. A trace (ADR-0210) is worth what this statement is worth.
- **A removal date per item.** One number for every customer, and it blocks units that are still good.
- **A strategy per warehouse, such as first in first out.** Lots without an expiry already follow it. Others
  wait for a pilot that needs them.

## Consequences

- Two people can be proposed the same units. The second delivery is refused and asks again. Who must keep units
  reserves the lots by name.
- A quantity hold names no lot and does not reduce a proposal; the delivery itself respects it.
- The days each customer wants can become a field of the customer later and fill `daysLeft`.

## Verification

`erp/modules/inventory/tests/reservation-identity.postgres.test.ts`: order, named holds, the last day, days left, and
shortage. `tests/chains/limited-warehouse.postgres.test.ts`: one warehouse of two.
