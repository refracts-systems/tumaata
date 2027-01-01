# ADR-0302: Set Approval Levels Inside the Approval Step of a Flow

- Status: Accepted
- Implementation: Partial (the mockup, and the ranges and simulation of approval policies; the rest comes with the process track)
- Date: 2027-01-01
- Amends: ADR-0297 (its decision 5, the total of a day is chosen for the levels of an approval), ADR-0218 (its decision 5, a policy may
  let the level above decide a late step)
- Compatible with: ADR-0103, ADR-0125, ADR-0128, ADR-0174, ADR-0195, ADR-0214, ADR-0257, ADR-0258, ADR-0276, ADR-0296, ADR-0298, ADR-0301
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
   equal to a limit belongs to the lower row. A row also says how many must agree, one person or everybody in the role (ADR-0195),
   and how many working days it may take (ADR-0218).
2. **The author chooses two more things.** The amount that counts: one document, or the total of one customer or supplier in 1, 7, or 30 days. And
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
8. **The level above can step in.** When nobody at a level can decide, for example because the only holder made the document, or when the
   step is late, the next level with another role may decide too, and is told then. The policy gives this right, and the author can turn
   it off. One person still decides at most one step of a document, so where two steps can apply, the role that steps in needs two
   people. The last level has nobody above it, and the checks warn when one person holds it.
9. **A table says the currency of its levels.** The own table of a legal entity is in its base currency. The general table is in the
   currency that all entities share, or in the one it names where they differ. A document in another currency is converted with the
   rate of the day it is submitted, and the request keeps the amount and currency of the document, the rate, and its date. Without a
   rate it cannot be submitted. The number of a foreign amount is never compared with a limit. An approval stands for the amount that
   the document says, so a rate of a later day takes no approval away.
10. **A legal entity may have its own table.** An entity without one follows the general table. Only the table differs; the choices of
    decision 2 and 8 are the same for all.
11. **A fact of the document may add one approver, whatever the amount.** For an order this is a discount above a percent (ADR-0214), and for
    a payment a supplier bank account that is new or changed (ADR-0258). The person is added after the level, and once if both name the
    same role.
12. **A payment is approved in its own step.** The approval of a purchase order does not cover the money that leaves. Each step has its
    own table, and the trial and the rules tell the two apart.

## Alternatives Considered

- **A line with a condition for each level.** Four levels need four steps and eight lines, and gaps are easy to make.
- **Lower and upper limit in each row.** Two numbers must then agree between two rows.
- **Levels only in the settings.** The flow would show an approval without saying who decides, and its trial could not include a change.
- **Leave a late step to escalation only.** ADR-0218 tells a supervisor, who then cannot decide. With one CFO, every order that the CFO
  drafts would wait for a new policy.
- **The number of the general table in the base currency of each entity.** Rp 500 million would be read as S$500 million for an entity in
  Singapore.
- **Limits for each currency.** Each new currency would need a new table, and one that is missing would open a gap.
- **A flow for each legal entity.** The steps would drift apart, although only the limits differ.
- **Two of the people in a role.** It needs a count in the frozen step, and nobody asked for it. It can be added without a change here.
- **Name a person in a level.** It is wrong after the first job change (ADR-0128).

## Consequences

- A flow has fewer steps, and a new level changes no line.
- Two documents of one customer on one day can still pass a level when it counts one document. The search shows this and offers the
  total of the day.
- A rule can now ask for the total of 7 or 30 days, and the search then finds documents that were split over several days. Documents
  split over several customers or suppliers are not found.
- Every entity table is searched too, so a mistake in the table of one entity blocks publishing.

## Validation

- With limits of 50, 100, and 500 million, the amounts 50, 51, 100, 300, 500, and 501 go to levels 1, 2, 2, 3, 3, and 4.
- A limit that is not above the one before it blocks publishing, also in the table of one entity.
- US$400,000 at a rate of Rp16,000 goes to the last level. An order of 40 million goes to level 1, and with a discount of 40% also to
  the added approver. In the entity with a first limit of 20 million it goes to level 2.
- With the total of 7 days as a rule, two orders of 300 million on two days are found. Counting the total of 7 days closes it.

## Implementation status

- [x] Ranges, order, frozen steps, and simulation in Approvals (ADR-0128, ADR-0174)
- [x] The mockup `E4-atur-alur`
- [ ] A resolver for a role
- [x] One or everybody, days to decide, the discount of an order, and the bank account of a payment (ADR-0195, ADR-0218, ADR-0214,
      ADR-0258)
- [ ] The level above decides when nobody can or the step is late
- [x] The amount in the currency of the levels, with the rate kept on the request. Sales orders, quotations, and returns may be in another
      currency; purchase orders, bills, and payments are in the base currency and are converted where the table is in another one
- [x] A table for one legal entity, with its own draft, simulation, and history, and the way back to the general table
- [ ] The total of a customer or supplier in 1, 7, or 30 days as a measure, read and written in one transaction
- [ ] Editing the policy from a draft version and activating it on publishing
- [ ] The application
