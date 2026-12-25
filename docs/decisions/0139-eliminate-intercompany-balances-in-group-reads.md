# ADR-0139: Eliminate Intercompany Balances in Group Reads

- Status: Accepted
- Implementation: Implemented
- Implemented in: `ae1c780d` (2026-12-19)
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

## Validation

- A group with two entities trading with each other reports neither sale nor balance twice, and the
  difference line is zero when both sides agree.
- A unit that holds only one side eliminates nothing.

## Implementation status

Implemented as of 2026-12-19, in the Insights, Billing, and Party services and the HTTP API. No owner
document covers consolidation yet, so this record is the reference. No web screen shows it.

- **The link (decision 1) is the one Party already had:** the organization party of a legal entity,
  unique per tenant. The context above says no record existed; that was not accurate. A document is
  intercompany when its customer or supplier is that party. A second party record for the same company
  is not linked, so its amounts are not eliminated; the owner accepted this on 2026-12-19.
- **Receivables and payables (decision 2) are the overdue figures,** the only ones the group KPIs have.
  Each side ages by its own payment terms, so a difference can be only a matter of due dates.
- **Net sales (decision 4) are compared with the buyer's supplier bills less credit notes** in the same
  period, before tax. Each pair of entities is compared on its own, and a pair with a side that is
  denied or has no rate eliminates nothing and is marked.
- **The combined totals stay** beside the consolidated ones (ADR-0161 decision 3).
- **Profit and loss and balance sheet lines are not eliminated** and the read says so, as decided.
