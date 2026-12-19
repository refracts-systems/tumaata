# Documentation Workflow

> **Related documents**
>
> - Documentation index: [`../README.md`](../README.md)
> - ADR index: [`../decisions/README.md`](../decisions/README.md)
> - Agent rules: [`../../AGENTS.md`](../../AGENTS.md)
- Documentation ownership: [`../documentation-boundaries.md`](../documentation-boundaries.md)

## Before Implementation

1. Identify the affected source of truth.
2. Review related ADRs.
3. Record unresolved assumptions.
4. Do not turn an exploration document into an active decision implicitly.

## During Implementation

Update contracts, invariants, ownership, failure models, and operational
requirements while the implementation context is still available.

## After Implementation

- Update the architecture overview when system shape changes.
- Update the relevant domain specification when a contract changes.
- Create an ADR when a significant decision is introduced. List the owner documents it changes in
  its `Changes:` header and update them in the same change (ADR-0123).
- Mark earlier ADRs as superseded instead of deleting history.
- Keep links in `docs/README.md` and all related-document notes valid.

## ADR Gate

Create an ADR when a decision:

- is difficult to reverse;
- affects multiple domains;
- changes the source of truth;
- changes transaction or consistency semantics;
- introduces a strategic dependency;
- changes authorization or a trust boundary;
- changes the extension model;
- is likely to be questioned again.

## ADR Implementation Status

An ADR's status describes the decision, not the code. Progress is recorded separately, so the
decision stays stable while it is built.

- The status stays `Accepted` before, during, and after implementation, unless the decision itself
  is superseded or deprecated. There is no `Implemented` status.
- The change that builds all or part of an accepted ADR updates its `## Implementation status`
  section in the same pull request, adding the section if it is missing. Replace text that is no
  longer true, such as "nothing is built yet".
- Say whether the ADR is not built, partially implemented, or implemented, and as of which date.
  While it is partial, list the parts, checked or unchecked, with the decision each belongs to.
  Never call an ADR implemented while a decided part is missing.
- Keep it short: current behavior belongs in the owner document, which the section links, and tasks
  belong in the roadmap.
- Nothing else in an accepted ADR changes this way. A different decision needs a new ADR.
