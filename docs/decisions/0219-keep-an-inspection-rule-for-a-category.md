# ADR-0219: Keep an Inspection Rule for a Category

- Status: Accepted
- Implementation: Implemented
- Implemented in: `aedb1729` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0197 (an inspection rule belonged to one item only)
- Compatible with: ADR-0097, ADR-0136, ADR-0203
- Supersedes: None
- Superseded by: None
- Changes: `extensions/quality/RULES.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Quality rules: [`../../extensions/quality/RULES.md`](../../extensions/quality/RULES.md)

## Context

Every item needed its own inspection rule. A company with four hundred kinds of bolts entered the same sampling plan
four hundred times, and a bolt that was added later arrived available because nobody thought of the rule. A missing
rule cannot be seen: the goods simply pass.

Odoo lets a [control point](https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/quality/quality_management/quality_control_points.html)
name products or product categories, and applies it to everything when neither is set. Dynamics 365 has
[quality associations](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-associations) for one
item, a group, or all items. Neither page says which one applies when several match.

## Decision

1. **A rule can be kept for a product category.** It has the same terms as the rule of an item.
2. **Exactly one rule applies: the item's own, or else that of its category.** They are not combined, so what was
   asked of the goods can be read in one place. An item leaves the rule of its category by a rule that asks for
   nothing.
3. **The category is the one the product has when the goods arrive.** Product owns it and answers through a port.
   The inspection keeps the terms it was opened with, as before.
4. **The record of a supplier stays per item.** A shared rule says how a record changes the inspection. It does not
   make the good bolts of a supplier an argument for its paint.
5. **A category that no product has is refused.** Categories are free text, and a rule with a typing mistake would
   be another gap that nobody sees.
6. **The rule that applies can be asked for, with where it comes from.** A rule of its own can be taken away, and
   the item then follows its category again.

## Alternatives

- **Copy the rule to every item of the category.** New items would still have none, and a change would have to find
  the copies.
- **Combine the two field by field.** The result would be a rule that nobody wrote.
- **A rule for all items.** It would hold up every receipt of a company that wanted to inspect one thing. Not built
  until someone asks.

## Consequences

- A product that is created in a category is inspected from its first receipt.
- An item whose product has no category needs a rule of its own, or a category (ADR-0220).
- Two receipts of different items wait for each other when they share the rule of a category, until the first is
  stored.

## Validation

`tests/chains/quality-categories.postgres.test.ts`: items inside and outside the category, a supplier's record per item,
an item's own rule and its removal, a category nobody uses, and an inspection that outlives its rule.
