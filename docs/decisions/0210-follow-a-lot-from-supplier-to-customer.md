# ADR-0210: Follow a Lot From Its Supplier to Its Customers

- Status: Accepted
- Implementation: Implemented
- Implemented in: `eb685db9` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0107 (Documents also reads by lot, not only by document), ADR-0131 (a lot can be followed)
- Compatible with: ADR-0147, ADR-0185, ADR-0196, ADR-0197, ADR-0199, ADR-0200
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0230 (a recall is a record)
- Changes: `erp/modules/inventory/RULES.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Inventory rules: [`../../erp/modules/inventory/RULES.md`](../../erp/modules/inventory/RULES.md)
> - Where this began: [`../proposals/depth-foundations.md`](../proposals/depth-foundations.md)

## Context

A supplier writes that one lot of milk is bad. The company must know the same day what is left of it, where,
and who has the rest. Each movement of a tracked item already names its lot and its document, and a lot can be
blocked everywhere (ADR-0197). But nothing joined the two: a person had to open every delivery.

Dynamics 365 traces a batch backward to its source or forward to its customers and shipped orders
([Microsoft](https://learn.microsoft.com/en-ca/dynamics365/supply-chain/inventory/tasks/trace-item-or-raw-material)).
One of its consultants notes that a trace stays in one legal entity, so a group of companies merges the lists
by hand
([Logan Consulting](https://www.loganconsulting.com/blog/d365-can-find-the-bad-batch-in-minutes-can-your-team-stop-it-shipping-by-noon/)).

## Decision

1. **The trace is read from movements; nothing new is stored.** Inventory's `traceLot` groups the movements of a
   lot by document and warehouse, across the legal entities of the tenant that the caller may read. A second
   list that has to be kept in step could be wrong on the one day it matters.
2. **Both directions in one answer.** A lot has one history: what came in, what moved, what went out, and what is
   left with its condition. There is no choice between forward and backward.
3. **Each module says what it knows.** Inventory knows units, places, and the type and id of a source. Documents
   adds the number, date, and party from Procurement and Sales (`lotTrace`, `GET /documents/lot`).
4. **Customers are counted net.** Who gave all units back is not on the list. The movements still show it.
5. **What the answer does not know, it says.** A caller limited to some warehouses gets `everywhere: false`. A
   document that they may not read is `denied` and names nobody, and `unknownParties` is true. A
   fulfilled reservation has no customer and sets it too. More than 2,000 documents sets `more`. Units that got
   their lot while they were on hand (ADR-0196) are `namedOnHand`, since no movement shows where they came from.
   A list for a recall that is silently short is worse than none.
6. **Stock and movements are of one moment.** The read holds the balances of the lot, so a delivery that is being
   posted is either in both or in neither.
7. **Reading changes nothing.** To stop the rest of a lot, a person blocks it (ADR-0197). Reading a trace needs
   `inventory.stock.read` and no new right.

## Alternatives

- **A graph table of lots and documents.** It repeats the movements. Lots that become other lots need one when
  a pilot splits, merges, or produces lots; the trace then follows it.
- **A recall record now,** with who was told and what came back. Useful, but its steps depend on the trade of the
  company, so a pilot that sells goods with lots decides them.
- **Extend `DocumentNodeType` with the receipt of returned goods.** Every client of a document chain would
  meet a new step. Sales is asked for those receipts itself.

## Consequences

- A lot screen can show suppliers, stock, and customers with one request.
- The trace holds up a movement of the same lot for as long as the read takes.
- A lot is known by item and code. The same code from two suppliers is one lot, as ADR-0131 decided.

## Verification

- `tests/chains/lot-serial-tracking.postgres.test.ts`: supplier to customer, a return, a transfer, and a caller
  without the right to read documents.
- `tests/chains/limited-warehouse.postgres.test.ts`: one warehouse of two.
- `tests/chains/stock-identity-assignment.postgres.test.ts`: units named on hand.
- `erp/modules/inventory/tests/tracked-adjustment.postgres.test.ts`: opening stock and a correction.
- `erp/modules/documents/tests/documents.test.ts`: net per party.
