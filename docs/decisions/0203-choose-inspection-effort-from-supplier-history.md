# ADR-0203: Choose Inspection Effort from the Supplier's History

- Status: Accepted
- Implementation: Implemented
- Implemented in: `56e0800d` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0197 (sampling plans, supplier quality levels, and skipped inspections were left out)
- Compatible with: ADR-0100, ADR-0136, ADR-0187, ADR-0195
- Supersedes: None
- Superseded by: None
- Changes: `extensions/quality/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Condition of stock: [`./0197-separate-stock-condition-from-identity-and-place.md`](./0197-separate-stock-condition-from-identity-and-place.md)
> - Quality rules: [`../../extensions/quality/RULES.md`](../../extensions/quality/RULES.md)

## Context

Since ADR-0197 an item is inspected at every receipt or never. A company that receives the same bolts every
week either checks a supplier that has not failed in a year, or stops checking and learns of a bad batch
from a customer. How many units to look at is left to each inspector.

Other systems split this over several objects:

- SAP keeps a quality level per material and supplier and moves it by a
  [dynamic modification rule](https://learning.sap.com/courses/implementing-sap-s-4hana-quality-management/setting-up-dynamic-modification_ead5a5e0-ba61-4dee-9533-f152b8c981bc),
  with stages from normal to skip. The level is a record of its own, next to the inspections it came from.
- Dynamics 365 has [item sampling](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-item-sampling)
  as a fixed quantity or a percentage, and
  [acceptance sampling](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-acceptance-sampling)
  by lot size and an acceptable quality level beside it.
- Odoo sets a [frequency on a control point](https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/quality/quality_management/quality_control_points.html):
  every time, once per period, or a random percentage, whatever the supplier did before.

## Decision

1. **A plan is a table on the item's rule:** from a quantity on, a sample size and the defects that still
   pass. That is the form of the tables of ISO 2859-1, so a company enters the rows it uses. The product
   ships no such table, because the choice of level is the company's.
2. **A decision records a verdict, `passed`.** It is worked out once from the results, the defects, and what
   was refused, and is immutable. It is the only thing a supplier's record is made of.
3. **The level is derived, never kept.** `tightened`, `normal`, or `relaxed` follows from the newest verdicts
   for the supplier and the item at the moment of the arrival. The inspection keeps the level it was opened
   with, so what applied then can still be explained.
4. **Skipping leaves a fact.** An arrival that is not inspected is recorded with its document, so "why was
   this not checked?" has an answer, and the one in `n` that is inspected is counted from these facts.
5. **The supplier is a party.** A factory that delivers to two legal entities has one record. Inventory
   passes on who supplied the goods and gives it no meaning of its own.
6. **One failure is enough to tighten.** A failure also counts when the goods were accepted with a note, and
   when a person opened the inspection after a complaint and named the supplier.
7. **Every part is optional.** A rule without a plan or levels works as before.

## Alternatives Considered

- **A stored quality level per supplier and item.** Rejected: two arrivals and a correction can make it
  differ from its history, and then nobody can say which is right.
- **A percentage instead of a table.** Rejected: ten percent of 20 units finds nothing and of 20,000 is a
  week of work. A table says both.
- **A score per supplier with weights.** Rejected: a number that no one can recalculate by hand decides
  about goods. Delivery and price belong to purchasing, not to this rule.
- **Tightening after two failures in five, as ISO 2859-1 does.** Rejected for now: one rule that people can
  explain is worth more, and the verdicts that such a rule needs are kept.

## Consequences

### Positive

- The effort of inspecting follows evidence, and falls for suppliers that earn it.
- Changing a rule applies at once to the whole history; nothing has to be recalculated.

### Negative

- Receipts of one item that has a rule are written one after the other, so that skips are counted exactly.
- Defects that surface after a skipped arrival count only when someone opens an inspection for them.

## Validation

- The sample follows the quantity, and a decision without it, or without the defects, changes nothing.
- A failure tightens the next arrival of that supplier and of no other; enough passes relax it.
- A relaxed supplier has exactly one arrival in `n` inspected, and the others can be listed.
- A direct write cannot edit or remove a verdict or a skipped arrival.

## Implementation status

Implemented as of 2026-12-24 in `extensions/quality`; the rules are `QC-SAMPLE-1` and `QC-LEVEL-1`.

- [x] Plans, verdicts, levels, and skipped arrivals (decisions 1 to 4, 6, 7)
- [x] Purchase receipts name the supplier's party (decision 5)
- [x] The record of a supplier or an item: level, inspected, passed, and skipped
