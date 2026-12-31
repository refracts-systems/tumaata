# ADR-0303: Let One Document Skip One Step

- Status: Accepted
- Implementation: Partial (the mockups; the rest comes with the process track)
- Date: 2027-01-01
- Amends: None
- Compatible with: ADR-0018, ADR-0103, ADR-0278, ADR-0296, ADR-0297, ADR-0301, ADR-0302
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/process-studio.md`

> **Related documents**
>
> - Typed process studio: [`./0018-adopt-typed-process-studio.md`](./0018-adopt-typed-process-studio.md)
> - Rules that must always hold: [`./0297-search-a-flow-for-documents-that-escape-its-rules.md`](./0297-search-a-flow-for-documents-that-escape-its-rules.md)
> - Architecture: [`../architecture/process-studio.md`](../architecture/process-studio.md)

## Context

A flow can be changed only by publishing a new version. A customer who paid this morning, but whose money is not recorded yet, stays on
hold by the credit check. The people involved can then publish a version for one order, or work outside the system. Neither leaves a
usable record.

Schonenberg and others name four kinds of flexibility: by design, by deviation, by underspecification, and by change
([survey](https://www.vdaalst.com/publications/p460.pdf)). Tumaata has the first and a part of the last. This decision adds deviation, in a
narrow form.

## Decision

1. **One document may skip one step.** The flow, its version, and every other document stay the same. A skipped condition counts as passed.
2. **Two owners must allow it.** The module that owns the step says in the catalog that the step can be skipped, and why its result is not
   needed later. The version of the flow then names the role that decides. Without both, the step cannot be skipped.
3. **These can never be skipped:** the first step, an approval, a step whose result a later step needs, the final result of the flow, and a
   step that is part of a rule that must always hold (ADR-0297). Adding such a rule to a draft ends the permission.
4. **The person who asks gives a reason from a list and an explanation. Another person decides** (ADR-0103). Until then the document stays
   where it is. The request can be withdrawn or refused, and asked again.
5. **The document keeps every request and decision** in its timeline, with who, when, and why. A monitor shows the skipped step as skipped,
   not as done.
6. **The step shows how often it was skipped and the most common reason.** A reason that keeps returning is a sign that the flow should
   change. Nothing changes by itself.
7. **An agent may point at such a pattern and may not ask for, or decide, an exception.**

## Alternatives Considered

- **A new version for each case.** It changes the flow for everyone and needs a review of the whole flow.
- **A right to skip any step.** It is simple, and removes every guarantee that the checks and ADR-0297 give.
- **Give the step to another person for one document.** Useful, but it does not skip anything. Delegation already covers approvals, so it
  is not part of this decision.

## Consequences

- An urgent case has a path inside the system, with a record.
- Each module must decide for each step whether it can be skipped. The default is no.
- A replay of old documents (ADR-0296) must count a document with an exception apart, because its path did not follow the version.

## Validation

- A test tries to skip each kind of step in decision 3 and is refused, also when the version names a role.
- A test shows that the person who asked cannot decide.
- The owner reviews the reasons after three months of use.

## Implementation status

- [x] The mockups `E4-atur-alur` and `E2-dokumen`
- [ ] The catalog, the engine, and the application
