# ADR-0304: Let a Person Choose Some Steps While a Document Runs

- Status: Accepted
- Implementation: Partial (the mockups; the rest comes with the process track)
- Date: 2027-01-01
- Amends: None
- Compatible with: ADR-0018, ADR-0103, ADR-0278, ADR-0296, ADR-0297, ADR-0303
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/process-studio.md`

> **Related documents**
>
> - Typed process studio: [`./0018-adopt-typed-process-studio.md`](./0018-adopt-typed-process-studio.md)
> - Skipping one step: [`./0303-let-one-document-skip-one-step.md`](./0303-let-one-document-skip-one-step.md)
> - Architecture: [`../architecture/process-studio.md`](../architecture/process-studio.md)

## Context

ADR-0018 already has parallel branches, waiting for an event, and timers. It does not say what makes them safe to set for a person who is
not a programmer. It also has no step whose content is unknown when the flow is published. A custom order may need a function test, a
photo, special packing, or none of these, and only the sales manager knows after reading the order.

Research calls this underspecification, one of four kinds of flexibility
([Schonenberg and others](https://www.vdaalst.com/publications/p460.pdf)). Worklets are the best known form: a step is filled at run time
from a list of allowed parts ([Adams and others](https://www.vdaalst.com/publications/p350.pdf)). That paper shows an architecture and
an example. It does not measure the effect on users.

## Decision

**A step that is filled while the document runs**

1. The version fixes the place of the step, the role that fills it, the list of steps that may be chosen, and a time limit.
2. The list comes from the catalog. Each module says which of its steps may be chosen. An approval, and a step that changes money or stock,
   can never be in the list, so a choice cannot weaken a control.
3. The person chooses none, one, or more. The chosen steps run one after the other, in the order of the list. When the time limit passes,
   the document continues without them.
4. The choice belongs to one document and is final. It is kept in the timeline with who and when. The flow and its version do not change.
5. A rule that must always hold (ADR-0297) cannot name a step from the list, because nobody has to choose it.

**Parallel branches, waits, and timers**

6. Parallel branches start at one step and meet again at one step. All branches must finish there. There is no "the first one wins", because
   the other branches would leave work that nobody closes.
7. Every wait has a time limit and a path for "too late". A flow without them cannot be published.
8. A timer counts the working days of the company and follows its date when that date changes.

## Alternatives Considered

- **One condition for each optional step.** It works for facts that the system knows. Here only a person knows, and the diagram would fill
  with conditions.
- **Let the person add any step.** It is the most flexible, and it puts steps in the flow that no check has seen.
- **A new flow for each kind of order.** The flows would differ by one step and drift apart.

## Consequences

- The checks and the replay (ADR-0296) treat the step as one step. They cannot predict how long the chosen work takes.
- Each module must mark the steps that may be chosen. The default is no.
- A choice that is almost always the same is a sign that the step belongs in the flow.

## Validation

- A test offers an approval and a stock step to the list and is refused.
- A test lets the time limit pass and sees the document continue.
- A test publishes a flow with an open parallel branch, and one with a wait that has no "too late" path. Both are refused.

## Implementation status

- [x] The mockups `E4-atur-alur` (flow "Order khusus") and `E2-dokumen` (SO/2026/00421)
- [ ] The catalog, the engine, and the application
