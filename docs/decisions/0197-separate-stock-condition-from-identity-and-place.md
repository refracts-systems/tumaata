# ADR-0197: Separate the Condition of Stock from Its Identity and Place

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-24
- Amends: None
- Compatible with: ADR-0100, ADR-0131, ADR-0137, ADR-0140, ADR-0195
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/inventory/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - How the foundations fit together: [`../proposals/depth-foundations.md`](../proposals/depth-foundations.md)
> - Inventory rules: [`../../erp/modules/inventory/RULES.md`](../../erp/modules/inventory/RULES.md)
> - Approval measures: [`./0195-match-approval-steps-on-released-measures.md`](./0195-match-approval-steps-on-released-measures.md)

## Context

Board A2 shows goods in quarantine that two functions release. Inventory knows how much is on hand and how
much is reserved; it cannot say that stock is there and may not be used. The workarounds are a warehouse
called "quarantine", which makes a place mean a condition, or a reservation nobody will fulfil, which
makes a promise mean a condition. SAP keeps inspection, unrestricted, and blocked stock apart, and
Dynamics 365 blocks by status, by quality order, or by hand.

## Decision

1. **Stock has four independent facts:** what it is (item, lot, serial), where it is (warehouse, later a
   bin), its condition, and who it is promised to (a reservation). None is encoded in another.
2. **The conditions are `available`, `inspection`, and `blocked`.** The list is closed, because each one
   has fixed behavior: only `available` stock can be reserved, delivered, or transferred for sale. A
   tenant adds reasons, such as "damaged" or "recall", and never a fourth behavior.
3. **The balance is kept per condition**, for an untracked quantity, a lot, and a serial alike. On hand stays
   the sum. The database refuses to issue or reserve more than what is available, so no screen or
   integration can ship quarantined goods.
4. **A change of condition is a recorded fact** with a quantity, a reason, a source, and a person. It is not
   a movement and posts nothing. Writing the goods off is a separate adjustment, with its journal.
5. **An inspection is a document that owns the decision.** It has a source (a receipt, a return, a lot near
   its expiry, or a person), what was checked, the results, and one decision per part of the quantity:
   accept, reject, or return to the supplier. The source decides that goods arrive in `inspection`.
6. **One quality decision releases by default.** An item or a category can ask for a second function. That
   is an approval with the subject "inspection release" (ADR-0195), where the inspector is refused.
7. **A hold may start without an inspection.** Blocking a lot stops every warehouse at once and lists
   what was already reserved or delivered, so a recall begins with what is still in the building and who
   has the rest.
8. **The parts have two owners.** Inventory owns conditions and enforces them. Inspections, plans, and
   samples are a quality module that asks Inventory for the change. The condition can ship first.

## Alternatives Considered

- **A quarantine warehouse.** Rejected: moving goods would release them, and one warehouse per condition
  and place multiplies.
- **Conditions a tenant defines.** Rejected: each needs an answer to "may this ship?", and a wrong one is
  found by a customer.
- **The whole of quality in Inventory.** Rejected: sampling plans change for other reasons than stock.

## Consequences

### Positive

- Quarantine, damage, recall, and returned goods use one mechanism.
- Sampling, supplier quality levels, and skipped inspections can be added later without touching stock.

### Negative

- Every query of free stock must use the available quantity. The change that builds this finds them all.
- Valuation stays per item: blocked stock keeps its value until someone writes it off.

## Validation

- For every item and warehouse the conditions sum to on hand, also under concurrent commands.
- Reserving or delivering stock in `inspection` or `blocked` fails before anything is written, and a direct
  write to the tables fails too.
- Blocking a lot with an open reservation reports the reservation.
- A change of condition leaves the valuation and the journal alone.

## Implementation status

Partial as of 2026-12-24. Inventory's part is built; the current rules are `INV-COND-1` to `INV-COND-4` in
[`RULES.md`](../../erp/modules/inventory/RULES.md).

- [x] The three conditions on balances, lots, and serials, enforced by the database (decisions 1 to 3)
- [x] Recorded changes with a reason, a source, and a person; write-off by a count of one condition
      (decision 4)
- [x] Holding a lot everywhere, with its reservations and what already left (decision 7)
- [ ] Inspections as documents (decision 5)
- [ ] A second function that releases (decision 6); today holding and releasing are two capabilities
- [ ] A quality module that owns inspections, plans, and samples (decision 8)
- [x] Returning blocked goods to the supplier, and moving them between warehouses
- [x] A list of reasons per tenant, next to the text; it groups reports and has no behavior
- [x] A held lot that stays held for new receipts, until the lot is released as a whole
- [x] Units under inspection leave only by the document that decides (`INV-COND-4`)
- [x] Receipts that arrive in `inspection` when a quality module names them (`StockArrivalCheck`)
