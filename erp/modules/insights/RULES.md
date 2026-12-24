# Insights Rules

> **Status:** Current rules owned by the Insights module (ADR-0123). This file wins over ADR text for
> what the module does now; the ADRs named under each rule record why.
>
> **Does not own:** The figures. Each comes from the module that owns the data, with that module's
> permission.

Each rule has an identifier that the test enforcing it names as `[ID]`, in a comment above the test
or in its title; `tests/architecture/modules.test.ts` fails when a rule has no such test or a test
names an unknown rule. A rule no test enforces says `unenforced`.

### `INS-TARGET-1` A target is a dated version, and a month keeps the one that applied to it

`setKpiTarget` (`insights.kpi_target.set`) says what one figure of one legal entity should reach from a month
on, with the reason. A grant for that legal entity is enough. A version is never edited or deleted. For each
month the latest version that covers it applies, so a target set from this month on leaves earlier months
alone. A version that starts in a month that was already over is marked `corrects`. One without an amount
takes the target of its months away. Whoever sets a version names the latest one they saw
(`KpiTargetVersionConflict`).

The target says whether the figure should reach it (`at_least`) or stay under it (`at_most`), and how many
percent beside it still count as `near`. A figure without a target has none; it is not a target of zero. A
figure that is missing, or in another currency than the target, gives `unknown`. Until the month is over the
result is not `final`. Whoever may not read a figure does not see its target either. A month is over when its last day has passed in UTC.
Why: [ADR-0201](../../../docs/decisions/0201-version-targets-and-recheck-before-sending.md).

### `INS-TARGET-2` The target of a group is a figure of its own

A target can be set for an organization unit, with a grant for the whole tenant, because a unit can span
legal entities. It is compared with the consolidated figure and is never the sum of its entities' targets.
While a figure leaves an entity out, the result is `unknown`.
Why: [ADR-0201](../../../docs/decisions/0201-version-targets-and-recheck-before-sending.md).
