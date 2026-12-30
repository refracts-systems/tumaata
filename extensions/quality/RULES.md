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
[ADR-0195](../../docs/decisions/0195-match-approval-steps-on-released-measures.md),
[ADR-0203](../../docs/decisions/0203-choose-inspection-effort-from-supplier-history.md),
[ADR-0219](../../docs/decisions/0219-keep-an-inspection-rule-for-a-category.md).

### `QC-AUTH-1` Quality capabilities are denied by default

Setting or removing a rule needs `quality.rule.configure` for the tenant, because warehouses share items. Reading
inspections and rules needs `quality.inspection.read`. Opening, deciding, and completing need
`quality.inspection.perform` and, for the stock, `inventory.stock_condition.inspect`. The last three can be
limited to a warehouse, and the list shows only what the caller reaches. The record of a supplier covers
every warehouse, so it needs the reading grant for the tenant. The role template
`quality_inspector` has them. `quality.recall.read`, `quality.recall.open`,
`quality.recall.contact`, and `quality.recall.close` are for the tenant. `quality.inspection.release` is for the second function: an approval step can
ask for it, as the template `quality_manager` has.

### `QC-ARR-1` Goods to inspect arrive in inspection

When an item's rule says `onReceipt`, a receipt opens one inspection per item in its own transaction, unless
`QC-LEVEL-1` skips it, and the units are never available before the decision. The inspection takes the next `QI/<fiscal year>/<value>`
number of the legal entity and keeps the rule as it was. Other items arrive available. A person can also
open an inspection for stock on hand, available or blocked, with a reason; the id they give makes a
repeated request return the same inspection.

### `QC-CAT-1` An item follows its own rule, or that of its category

A rule can be kept for an item or for a product category. An item with a rule of its own follows only that one,
also when it asks for nothing; nothing of the two is combined. Without one it follows the rule of the category its
product has at the moment of the arrival. Without either its goods arrive available. The record of a supplier
stays that of one item (`QC-LEVEL-1`). A rule for a category that no product has fails with
`InspectionCategoryUnknown`. `GET /quality/items/:id/inspection-rule` says which rule applies and where it comes
from. Setting and removing a rule keep the reason
([ADR-0277](../../docs/decisions/0277-keep-why-a-rule-changed.md)). "The rule of an item" below means the one it follows.

### `QC-DEC-1` A decision accounts for every unit

A decision has one result for each characteristic of the inspection: a number for a range, which passes
within its limits, or `yes` or `no`. It says how many units were checked, and gives every unit, lot, and
serial of the inspection exactly one outcome: `accept`, `reject`, or `return`. What is not accepted has a
reason. Goods accepted although a characteristic or the sample failed need a note. Otherwise the decision fails with
`InspectionDecisionInvalid` and nothing changes.

Accepted units become `available`; the others become `blocked`, and go back by a purchase return of blocked
units or are written off by a count. The units of an inspection that is not decided leave `inspection` in no
other way (`INV-COND-4`).

### `QC-RETEST-1` A decision can say until when a lot is good

A decision can name `retestOn`, the last day the accepted lots may leave without the next test. It needs an accepted
lot. When the decision takes effect, the date holds for each of those lots in every warehouse, and the lot
names the inspection (`INV-TRK-11`). Who carries the decision out also needs `inventory.lot.renew`; without it
nothing of the decision takes effect. Why:
[ADR-0226](../../docs/decisions/0226-test-a-lot-again-before-it-leaves.md). Enforced by: `src/service.ts`;
`tests/chains/quality-inspections.postgres.test.ts`.

### `QC-SAMPLE-1` The sample follows the quantity

An item's rule can hold a sampling plan: from how many units on a sample applies, its size, and how many
defects in it still pass. The inspection takes the tier of its quantity when it opens and keeps it. With
fewer units than the sample, every unit is checked and at least one must be good. A decision then checks at
least the sample and says how many units were defective. Without a plan the inspector chooses.

A decision `passed` when every characteristic passed, the defects stay within what the sample allows, and
no more units were refused than were found defective. Without a sample no defect is allowed. The verdict is
recorded with the decision and never changes.

### `QC-LEVEL-1` The supplier's record decides how closely goods are looked at

An item's rule can say how the record of a supplier for that item changes the inspection of what it
delivers next. The level is worked out at each arrival from the verdicts of the decisions that were carried
out, the newest first, and is stored nowhere but on the inspection it led to:

- `tightened` after a failure, until `tightenedFor` inspections in a row passed. It uses its own plan, or
  checks every unit and allows no defect.
- `relaxed` after `relaxed.after` in a row. One arrival in `inspectOneIn` is inspected; the others arrive
  `available`, and each leaves a row in `skipped_arrivals`, which is never edited or removed.
- `normal` otherwise, and always when the supplier is unknown or the rule has no levels.

A receipt of a purchase order names the supplier's party. A person who opens an inspection for goods on hand
can name it too, so a complaint counts; an unknown party fails with `InspectionSupplierRefused`.

### `QC-REL-1` A second function releases when the item or the policy asks

The inspector's decision is final by default. It waits as `proposed` when the approval policy of
`quality.inspection_release` covers it. The policy can test `second_release` (what the item asks),
`failed_results`, and `accepted_quantity`. The inspector asks for the approval, so they never give it. An
item that asks for a second function without a policy that covers it fails with
`SecondReleaseNotConfigured`; it is never released by one person because of a gap. Refusing every unit
needs no release.

Once approved, `complete` changes the stock. A decision that was refused stays as it is, and the inspector
decides again with a new decision, which asks for a release of its own. An approval can be taken back until `complete` runs,
and the refusal of a replaced decision stands ([ADR-0276](../../docs/decisions/0276-let-an-approver-take-back-a-decision-until-it-is-used.md)).

### `QC-RECALL-2` An open recall without news is told

When nothing was recorded about an open recall for seven days, counted from its last contact or else its
opening, the situation `recall_quiet` tells whoever may record contacts for the legal entity. It is high after fourteen days. A recorded
contact, or closing the recall, ends it. See
[ADR-0233](../../docs/decisions/0233-tell-of-used-time-and-quiet-recalls.md). Enforced by:
`src/situation-source.ts`; `tests/chains/lot-recall.postgres.test.ts`.

### `QC-RECALL-1` A recall counts what movements and customers say

A recall names its reason, who asked for it, and one or more lots. Opening it, or adding a lot, blocks each
lot everywhere, with the caller's own right to hold stock. Who received a lot, how much, and how much came
back are read from the movements of the lot (ADR-0210), never typed in.

Each time a customer is told or answers leaves a `recall_contacts` row, which is never edited or removed.
An answer says per lot how much the customer still has and how much cannot come back; the last one counts.
What is still expected from a customer is what was delivered, less what came back and what is gone.

Closing fails with `RecallStillOpen` when units are still expected or the trace does not name everybody,
unless a note says why it ends. The report is kept as it was at that moment. The lots stay blocked: a
person releases them, or writes them off. See
[ADR-0230](../../docs/decisions/0230-keep-a-recall-as-a-record.md). Enforced by: `src/recall-service.ts`,
`src/recall-report.ts`; `tests/chains/lot-recall.postgres.test.ts`.
