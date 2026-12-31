# ADR-0218: Give Each Approval Step a Deadline

- Status: Accepted
- Implementation: Implemented
- Implemented in: `3e746b29` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0129 (decision 2: an approval was late two working days after the request, whatever its step)
- Compatible with: ADR-0128, ADR-0174, ADR-0187, ADR-0195, ADR-0198, ADR-0202
- Amended by: ADR-0302 (decision 5, a policy may let the level above decide a late step)
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/authorization.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Situations and escalation: [`./0129-adopt-situations-escalation-and-follow.md`](./0129-adopt-situations-escalation-and-follow.md)
> - Approval steps: [`./0195-match-approval-steps-on-released-measures.md`](./0195-match-approval-steps-on-released-measures.md)
> - Current rules: [`../architecture/authorization.md`](../architecture/authorization.md#approval-steps-and-delegation)

## Context

A request was late when it was older than two working days. Four things were wrong with that.

- The clock ran from the submission. The second approver of a request that waited two days for the first was late
  the moment it arrived.
- Every step had the same two days, a quick look at a discount as well as a review by the board.
- The people who could decide were not told. Only followers heard of it, and later the flow owner.
- An approval always counted as Procure-to-Pay, although quotations, orders, and returns ask for one too. Whoever
  followed Order-to-Cash was not told, and buyers were told about sales.

What others do when a step is late:

| System                 | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SAP S/4HANA            | A deadline per step that [starts when the document reaches it](https://blogs.sap.com/t5/enterprise-resource-planning-blogs-by-sap/deadline-monitoring-in-workflows-for-purchase-order/ba-p/12838694); it is marked overdue or [an e-mail is sent](https://learning.sap.com/courses/implementing-sap-s-4hana-cloud-public-edition-sourcing-and-procurement/defining-workflows-in-sourcing-and-procurement_a17030df-33b7-4c0e-a8c6-31ec490618e9) |
| Dynamics 365 Finance   | A time limit with a calendar, a path that assigns the document to others, and [a final action that the system takes](https://learn.microsoft.com/en-gb/dynamics365/fin-ops-core/fin-ops/organization-administration/configure-approval-step-workflow), such as reject                                                                                                                                                                          |
| Oracle SOA human tasks | Escalation to the manager, [up to a number of levels](https://docs.oracle.com/en/middleware/soa-suite/soa/14.1.2/develop/how-escalate-task-policy.html)                                                                                                                                                                                                                                                                                        |

## Decision

1. **A step of a policy says how many working days it may wait,** from 1 to 60. One that says nothing has two, as
   before. The number is copied to the request with the rest of the step.
2. **The clock of a step starts when its turn comes:** at the submission for the first, and at the approval of the
   step before for each later one. The due time is stored then and stays, also after the decision, so that a late
   decision can be recognized. A holiday that is entered later does not move it.
3. **Working days are those of the document's legal entity,** by the hours of ADR-0198. A request without a legal
   entity counts Monday to Friday. Approvals does not know calendars; the composition root answers for it.
4. **When a step is late, whoever can decide it now is told first:** the people named by the resolver, or the holders
   of the capability in that legal entity, and their delegates. Those who asked, took part, or decided already are
   left out, because they can do nothing.
5. **After that it escalates like every situation:** to the flow owner and then the supervisor. Escalation gives
   nobody the right to decide.
6. **No step is approved, rejected, or handed over because time passed.** Silence is not a decision. Whoever is away
   delegates, and the requester can withdraw.
7. **A situation stores its business flow.** An approval has the flow of its document. For every other type the type
   decides.

## Alternatives

- **A final action after the last deadline.** An approval that nobody gave defeats the control, and a rejection that
  nobody gave has no reason, which ADR-0195 requires.
- **Move the step to the manager of the approver.** The manager may lack the capability, and the answer of a resolver
  is frozen for a reason (ADR-0174).
- **Compute the due time when it is read.** A change of the calendar would make a decision late, or on time, in
  hindsight.
- **Hours instead of days.** Nobody asked for it. A published working day can be shorter than a day of the calendar,
  so a day is already precise.

## Consequences

- A request with three steps can now wait six working days without a situation. Before, it had two for all of them.
- A situation closes when its step is approved, and a new one opens if the next step is late as well.
- Steps that were waiting at the migration got two calendar days from when their turn came. Steps that were decided
  before have no due time.
- Screens do not show the due time yet.

## Validation

`tests/chains/approval-deadlines.postgres.test.ts`: the default, both clocks, a policy changed in flight, who is named,
a delegate, a holiday of one legal entity, and who is told in which flow.
