# ADR-0139: Eliminate Intercompany Balances in Group Reads

- Status: Accepted
- Date: 2026-11-29
- Amends: ADR-0130 (point 5, elimination deferred)
- Compatible with: ADR-0042, ADR-0091
- Supersedes: None
- Superseded by: None
- Changes: None

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Organization units and consolidation: [`./0130-adopt-organization-units-and-read-only-consolidation.md`](./0130-adopt-organization-units-and-read-only-consolidation.md)

## Context

Group reads (ADR-0130) add up each legal entity's figures and flag that intercompany balances are not
eliminated. A group that trades with itself therefore overstates sales, receivables, and payables. No
record says that a customer or supplier of one entity is another entity of the same group, and the
translation uses one rate per figure with no translation-adjustment account.

## Decision

1. **A counterparty can name the legal entity it stands for.** `party` records, for a party that is also
   a legal entity of the tenant, that link; nothing is inferred from names.
2. **Elimination is a read-side step, never a posting.** In a group read over a unit, amounts whose
   owner and counterparty are both under the unit are subtracted from net sales, receivables, and
   payables. No ledger entry changes. Profit and loss and balance sheet lines wait until Accounting
   marks intercompany roles, which it does not yet do; until then those lines are not eliminated and
   the read says so.
3. **Each owner returns its intercompany part.** Billing and Settlement expose, per figure, the part
   whose counterparty is a legal entity under the unit; `insights` never reads their tables.
4. **A mismatch is shown, not hidden.** If one side's intercompany amount differs from the other's
   after translation, the read returns both and a difference line, and eliminates the smaller.
5. **Translation adjustment stays out.** Elimination does not add a translation-adjustment account;
   a difference from rates appears in the difference line.

## Alternatives Considered

- **Elimination journals in a consolidation entity.** Rejected for now: it adds a posting entity and
  a close process for a read-only first version.
- **Match documents one to one across entities.** More exact, but needs a shared document reference
  that does not exist.

## Owner decisions (2026-12-17)

The owner accepted the proposals:

1. Read-side elimination is enough for the first version; no elimination journals.
2. A difference is eliminated at the smaller side and shown as a difference line.
3. No translation-adjustment account in this change.
4. The first version eliminates net sales, receivables, and payables only (decision 2).

This is a decision; nothing is built yet. Group reads still return `intercompanyEliminated: false`
until the implementation. No owner document covers consolidation yet, so this record is the
reference.

## Validation

- A group with two entities trading with each other reports neither sale nor balance twice, and the
  difference line is zero when both sides agree.
- A unit that holds only one side eliminates nothing.
