# Quality Rules

> **Status:** Current rules owned by the Quality extension (ADR-0123). This file wins over ADR text
> for what the extension does now; the ADRs named under each rule record why.
>
> **Does not own:** The condition of stock and the reasons for it (`inventory`), the number series
> (Numbering), or who the second function is (Approvals).

Each rule has an identifier that the test enforcing it names as `[ID]`; `tests/architecture/modules.test.ts`
fails when a rule has no such test or a test names an unknown rule.

Why: [ADR-0197](../../docs/decisions/0197-separate-stock-condition-from-identity-and-place.md),
[ADR-0136](../../docs/decisions/0136-adopt-per-extension-migration-chains.md),
[ADR-0195](../../docs/decisions/0195-match-approval-steps-on-released-measures.md).

### `QC-AUTH-1` Quality capabilities are denied by default

Setting a rule needs `quality.rule.configure` for the tenant, because warehouses share items. Reading
inspections and rules needs `quality.inspection.read`. Opening, deciding, and completing need
`quality.inspection.perform` and, for the stock, `inventory.stock_condition.inspect`. The last three can be
limited to a warehouse, and the list shows only what the caller reaches. The role template
`quality_inspector` has them. `quality.inspection.release` is for the second function: an approval step can
ask for it, as the template `quality_manager` has.

### `QC-ARR-1` Goods to inspect arrive in inspection

When an item's rule says `onReceipt`, a receipt opens one inspection per item in its own transaction, and
the units are never available before the decision. The inspection takes the next `QI/<fiscal year>/<value>`
number of the legal entity and keeps the rule as it was. Other items arrive available. A person can also
open an inspection for stock on hand, available or blocked, with a reason; the id they give makes a
repeated request return the same inspection.

### `QC-DEC-1` A decision accounts for every unit

A decision has one result for each characteristic of the inspection: a number for a range, which passes
within its limits, or `yes` or `no`. It says how many units were checked, and gives every unit, lot, and
serial of the inspection exactly one outcome: `accept`, `reject`, or `return`. What is not accepted has a
reason. Goods accepted although a characteristic failed need a note. Otherwise the decision fails with
`InspectionDecisionInvalid` and nothing changes.

Accepted units become `available`; the others become `blocked`, and go back by a purchase return of blocked
units or are written off by a count. The units of an inspection that is not decided leave `inspection` in no
other way (`INV-COND-4`).

### `QC-REL-1` A second function releases when the item or the policy asks

The inspector's decision is final by default. It waits as `proposed` when the approval policy of
`quality.inspection_release` covers it. The policy can test `second_release` (what the item asks),
`failed_results`, and `accepted_quantity`. The inspector asks for the approval, so they never give it. An
item that asks for a second function without a policy that covers it fails with
`SecondReleaseNotConfigured`; it is never released by one person because of a gap. Refusing every unit
needs no release.

Once approved, `complete` changes the stock. A decision that was refused stays as it is, and the inspector
decides again with a new decision, which asks for a release of its own.
