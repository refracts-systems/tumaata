# ADR-0225: Show When Access Was Last Used

- Status: Accepted
- Implementation: Implemented
- Implemented in: `d9eddb37` (2026-12-25)
- Date: 2026-12-25
- Amends: ADR-0199 (what a reviewer sees)
- Compatible with: ADR-0170, ADR-0187, ADR-0223
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/authorization.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Access reviews: [`./0199-compose-access-from-scope-time-and-exception.md`](./0199-compose-access-from-scope-time-and-exception.md)
> - Current rules: [`../architecture/authorization.md`](../architecture/authorization.md)

## Context

A manager who reviews access sees what it gives, until when, and what it clashes with. Whether the person uses it at
all, the question a manager can answer least, was missing. So the easy answer was "keep".

What others do:

| System | Behavior |
| --- | --- |
| Microsoft Entra | Shows the last sign-in, and recommends to deny whoever did not sign in for 30 days. It is [computed once, when the review starts](https://learn.microsoft.com/entra/id-governance/review-recommendations-access-reviews) |
| AWS IAM | Shows [when each action was last used](https://aws.amazon.com/blogs/security/review-last-accessed-information-to-identify-unused-ec2-iam-and-lambda-permissions-and-tighten-access-for-iam-roles), as far back as uses were tracked |
| SAP Access Control | Its course on the [review of user access](https://learning.sap.com/courses/discovering-the-main-functionalities-of-sap-access-control/performing-user-access-review_f0a1d920-abe1-4637-9a1f-5dc9b84b37ad) names approve, remove, and forward, and no usage |

A last sign-in says little in an ERP: somebody signs in every day and has not made a payment for a year.

## Decision

1. **A decision that allows something keeps the day the person used that capability:** the first day and the last, in UTC.
   A refusal is no use.
2. **Only the day.** No time, no count, no record. That is enough to judge access and too little to watch a person
   at work.
3. **A review item shows the last day anything it gives was used, and what was not used at all,** with the day from which
   uses are known. "Not used" without that day would be a claim about a time nobody recorded.
4. **It is evidence and not advice.** Nothing is recommended or removed because it was not used. A right for the year-end closing is
   unused for eleven months, and rightly there.
5. **Emergency access keeps its own uses** (ADR-0199), and those do not count for ordinary access.
6. **Keeping a use never makes anybody wait.** It is one write per person, capability, and day. When another transaction is
   writing the same one, this one goes on without it.

## Alternatives

- **The grant that was used.** A person can hold a capability in several ways, and which one a check names is a matter of
  order. The review says that both count as used.
- **An event per use.** Governance logs who read a restricted note (ADR-0134). For this question it would be a large
  log to find one date.
- **Freeze it when the review opens.** A reviewer who answers three weeks later would see less than is known.

## Consequences

- Each check reads one more row by its key.
- Uses are known from this version on. For the first months "not used" says little, and the item shows since when.
- A capability that a screen checks to show a list counts as used when the person opens the screen.
- When somebody leaves the tenant, their uses go with the membership.

## Validation

`tests/chains/capability-uses.postgres.test.ts`: one write a day, refusals, emergency access, a later day, a use that another
transaction is keeping, and what the reviewer sees.
