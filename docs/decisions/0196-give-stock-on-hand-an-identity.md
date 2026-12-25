# ADR-0196: Give Stock on Hand an Identity Without Moving It

- Status: Accepted
- Implementation: Implemented
- Implemented in: `8392c4a5` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0131 (decision 1, the mode changes only while the item has no stock and no movement)
- Compatible with: ADR-0100, ADR-0137, ADR-0140, ADR-0192
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/inventory/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - How the foundations fit together: [`../proposals/depth-foundations.md`](../proposals/depth-foundations.md)
> - Lot and serial tracking: [`./0131-adopt-lot-and-serial-tracking.md`](./0131-adopt-lot-and-serial-tracking.md)
> - Inventory rules: [`../../erp/modules/inventory/RULES.md`](../../erp/modules/inventory/RULES.md)

## Context

An item that ever moved can never become tracked (`INV-TRK-1`). A company that starts tracking lots after
a year must create a second item and lose the history. The large suites ask for zero stock instead, and
Odoo documents the way around it: set the stock to zero, switch tracking on, and enter it again. That
writes two movements that never happened, and in a perpetual ledger two postings.

## Decision

1. **An identity assignment is a document of its own.** It turns an item from `none` to `lot` or `serial`
   and names the identity of every unit on hand, in every warehouse of the tenant, in one transaction.
   It has a number, a reason, who counted, and who posted it.
2. **It changes no quantity and no value.** It writes lots, lot balances, and serial units, and no movement
   and no journal. The sum per warehouse must equal the balance; a difference is refused, and the user
   posts a stock count first. An assignment is never a hidden correction.
3. **History stays honest.** Movements before the assignment keep no identity and are shown as "before
   tracking". A trace that reaches one says that it ends there.
4. **Open work is settled first.** The assignment is refused while the item has a reservation or a
   transfer in transit, and lists them. A closed stock day (ADR-0192) refuses it like any other change.
5. **From lot to serial, or back, uses the same document** when each lot or serial on hand is mapped to its
   new identity. Turning tracking off ends the traces, so it needs its own capability, and the identities
   stay readable.
6. **Only the database command of this document may change the mode.** `ItemTrackingLocked` keeps refusing
   a plain change of the setting.

## Alternatives Considered

- **Issue and receive again in one step.** This was the first suggestion. Rejected: it records two events
  that did not happen, and it shows up in turnover, in the average cost history, and on the stock card.
- **Keep the lock.** Rejected: it makes tracking a choice that can be made only on the first day.
- **Track from the next receipt only.** Rejected: an item would hold units with and without identity, so
  every issue would have to ask which kind it takes.

## Consequences

### Positive

- A company can start tracking when it needs to, with the stock it has.
- The ledger and the stock card do not change.

### Negative

- All warehouses must be counted for the same moment. A large tenant plans this like a stock count.

## Validation

- After an assignment the balance, the valuation, and the journal are the same as before.
- A total that differs from the balance, an open reservation, or a transfer in transit refuses it and
  writes nothing.
- A receipt that commits just before the assignment makes the total differ and refuses it; one that
  commits after it needs an identity.
- A trace of a unit received before the assignment says where knowledge ends.

## Implementation status

Implemented as of 2026-12-24. The current rules are `INV-TRK-1` and `INV-TRK-7` of the
[Inventory rules](../../erp/modules/inventory/RULES.md).

- [x] The assignment document, from `none` to `lot` or `serial` (decision 1)
- [x] No movement, value, or journal, and a refused difference (decision 2)
- [x] The record of a serial says which assignment first named it (decision 3)
- [x] The list of movements marks the ones before tracking (decision 3)
- [x] Reservations, transfers in transit, and closed stock days refuse it (decision 4)
- [x] From lot to serial or back, and turning tracking off with its own capability (decision 5)
- [x] The database refuses any other change of the mode (decision 6)
