# ADR-0195: Match Approval Steps on Released Measures

- Status: Accepted
- Implementation: Implemented (measures and the discount of a quotation)
- Implemented in: `a3799882` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0128 (decision 1, the amount range; decision 2, one decision per step)
- Compatible with: ADR-0103, ADR-0125, ADR-0174, ADR-0187
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/authorization.md`, `erp/modules/sales/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - How the foundations fit together: [`../proposals/depth-foundations.md`](../proposals/depth-foundations.md)
> - Tiered approvals: [`./0128-adopt-tiered-approvals-and-delegation.md`](./0128-adopt-tiered-approvals-and-delegation.md)
> - Resolvers: [`./0174-narrow-approval-steps-with-resolvers.md`](./0174-narrow-approval-steps-with-resolvers.md)

## Context

An approval step matches one thing: a money amount in a range. Three accepted needs do not fit. A
discount review looks at a percent, a quality release has no amount, and a refund looks at an amount but
also at whether goods come back. Encoding a percent as money would make a policy that reads wrongly and
adds up in no currency. A step also takes exactly one decision, so a committee where everyone must agree
needs one step per person, in an order that means nothing.

## Decision

1. **The owner of a subject releases its measures.** A measure has a name, a kind (`money`, `percent`,
   `quantity`, or `choice` with a closed list), and a label. The composition root provides them beside the
   subject types. `amount` stays the measure every existing subject has. Approvals knows no business
   meaning of a measure.
2. **A step has a condition: always, or one or more tests that must all hold.** A test is a range on a
   number measure or a set of values of a choice measure. "Or" is written as two steps. There are no
   formulas and no scripts, and a policy that names an unreleased measure is refused when it is saved.
3. **A request carries the measures as they were submitted.** They are frozen with the steps. The
   approval is valid for exactly those values, as ADR-0125 says for the amount: an owner that acts with a
   changed discount, quantity, or amount is refused and submits again.
4. **A step says how many must agree: one, or everyone the step names.** "Everyone" needs a resolver, whose
   answer is frozen, because every holder of a capability is not a fixed list. One rejection rejects the
   request in both cases. The number is part of the frozen step.
5. **A rejection says why.** Rejecting needs a reason. The request shows who rejected it, the reason, and
   the steps that were never reached.
6. **Separation of duties does not depend on the measure.** The requester decides nothing, and one person
   decides at most one step. An owner may name further people who took part, such as the inspector of a
   lot; they are refused the same way.
7. **Existing policies become a step with one range on `amount`.** Requests in flight keep their frozen
   steps. A simulation (ADR-0174) replays the measures a request stored.

## Alternatives Considered

- **One policy table per kind of subject.** Rejected: ordering, delegation, resolvers, and simulation
  would be built once per owner.
- **A majority or a percentage of approvers.** Dynamics 365 offers both. Not built until a board or a
  tenant asks; the number in decision 4 is where it would go.
- **An expression language.** Rejected by ADR-0170: tenants run no scripts, and a formula cannot be
  explained on a card.

## Consequences

### Positive

- Discount, quality release, refund, and any later subject use one approval engine.
- The "why this approver" card can name the measure and the range that matched.

### Negative

- Every owner must state its measures before a tenant can use them.
- A step where everyone must agree waits for the slowest person; delegation is the way out.

## Validation

- A policy on 10% leaves a 10% discount alone and asks for one at 10.01%.
- A request approved at 12% does not cover the same order at 13%.
- In a step where everyone must agree, one rejection ends the request, and the last approval passes it.
- The inspector of a lot cannot release it, directly or as a delegate.
- Existing policies and requests behave as before the migration.

## Implementation status

Implemented as of 2026-12-24. The current rules are in
[`authorization.md`](../architecture/authorization.md) and `SAL-QUOT-4` of the
[Sales rules](../../erp/modules/sales/RULES.md).

- [x] Released measures, and a policy refused for another one (decision 1)
- [x] Steps that cover every amount, or test ranges and choices (decision 2)
- [x] Measures frozen on the request; the owner compares them exactly (decision 3)
- [x] A step where everyone must agree, for a team or another resolver (decision 4)
- [x] A reason kept with a decision (decision 5)
- [x] A rejection refused without a reason (decision 5)
- [x] People who took part named by the owner and refused: who drafted a purchase order or a quotation
      (decision 6). A quality release names its inspector when it uses approvals
- [x] Existing policies keep their amount range, and a simulation replays the measures (decision 7)
