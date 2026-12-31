# ADR-0302: Set Approval Levels Inside the Approval Step of a Flow

- Status: Accepted
- Implementation: Partial (the mockup, and the ranges and simulation of approval policies; the rest comes with the process track)
- Date: 2027-01-01
- Amends: ADR-0297 (its decision 5, the total of a day is chosen for the levels of an approval)
- Compatible with: ADR-0103, ADR-0125, ADR-0128, ADR-0174, ADR-0195, ADR-0296, ADR-0298, ADR-0301
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/process-studio.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Ranges and steps of an approval policy: [`./0128-adopt-tiered-approvals-and-delegation.md`](./0128-adopt-tiered-approvals-and-delegation.md)
> - Who may decide a step: [`./0174-narrow-approval-steps-with-resolvers.md`](./0174-narrow-approval-steps-with-resolvers.md)
> - Rules that must always hold: [`./0297-search-a-flow-for-documents-that-escape-its-rules.md`](./0297-search-a-flow-for-documents-that-escape-its-rules.md)

## Context

The flow editor drew "above Rp 500 million" as a line to a second approval step. The amount was text and could not be changed. On
2027-01-01 the owner asked why, and asked for levels such as 50 to 100 million for senior finance staff, 100 to 500 million for the
CFO, and more for the directors. With lines, each level adds a step and two lines, and nothing prevents a gap or an overlap.

Approval policies already hold up to ten ranges, freeze the matching steps on a request, and replay old requests (ADR-0128, ADR-0174).

## Decision

1. **An approval is one step in a flow, and its levels are a table in that step.** A row is an upper limit and the role that approves. The
   last row has no upper limit. A row starts where the row above ends, so no amount is left out and none is in two rows. An amount
   equal to a limit belongs to the lower row.
2. **The author chooses two more things.** The amount that counts: one document, or the total of one customer or supplier in a day. And
   who approves: only the level of the amount, or every level from the first up to it, in order.
3. **A level may say "no approval".** It must be chosen. An empty role blocks publishing, and so do limits that do not rise.
4. **Approvals stays the owner.** The editor writes the draft of the approval policy, and publishing the version activates it in the same
   transaction. There is no second place that decides an approval. A document type that no flow uses keeps its policy in the
   settings; one that a flow uses is shown there with a link to the flow.
5. **A role narrows and gives no right.** The step keeps the approver capability. The role is a resolver (ADR-0174), so a member needs both,
   and nobody approves an own document (ADR-0103).
6. **A published version is locked.** Changing a limit needs a new draft and a second person. A request that was submitted keeps the levels
   of that moment.
7. **The checks, the trial, and the search for gaps read each level.** The trial shows how many documents each role would get, because a
   level can be correct and still put too much work on one person. The editor also answers who approves one amount.

## Alternatives Considered

- **A line with a condition for each level.** Four levels need four steps and eight lines, and gaps are easy to make.
- **Lower and upper limit in each row.** Two numbers must then agree between two rows.
- **Levels only in the settings.** The flow would show an approval without saying who decides, and its trial could not include a change.
- **Name a person in a level.** It is wrong after the first job change (ADR-0128).

## Consequences

- A flow has fewer steps, and a new level changes no line.
- Two documents of one customer on one day can still pass a level when it counts one document. The search shows this and offers the
  total of the day.
- A condition on something other than the amount, such as a discount, uses the tests of ADR-0195. The editor does not offer it yet.

## Validation

- With limits of 50, 100, and 500 million, the amounts 50, 51, 100, 300, 500, and 501 go to levels 1, 2, 2, 3, 3, and 4.
- A limit that is not above the one before it blocks publishing.

## Implementation status

- [x] Ranges, order, frozen steps, and simulation in Approvals (ADR-0128, ADR-0174)
- [x] The mockup `E4-atur-alur`
- [ ] A resolver for a role
- [ ] The total of a customer or supplier in a day as a measure, read and written in one transaction
- [ ] Editing the policy from a draft version and activating it on publishing
- [ ] The application
