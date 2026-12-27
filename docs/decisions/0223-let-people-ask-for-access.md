# ADR-0223: Let People Ask for Access

- Status: Accepted
- Implementation: Implemented
- Implemented in: `371d0b6f` (2026-12-25)
- Date: 2026-12-25
- Amends: ADR-0199 (how a grant starts)
- Compatible with: ADR-0170, ADR-0187, ADR-0202, ADR-0218
- Amended by: ADR-0245 (a request can ask for emergency access)
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/authorization.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Access as grants: [`./0199-compose-access-from-scope-time-and-exception.md`](./0199-compose-access-from-scope-time-and-exception.md)
> - Current rules: [`../architecture/authorization.md`](../architecture/authorization.md)

## Context

A grant started with an administrator who had heard somewhere that a person needs it. Who asked, when, and what
was said no to were not kept, and the reason on the grant was the administrator's version of it. Somebody new
had no way to say what they miss.

What others do:

| System | Behavior |
| --- | --- |
| Microsoft Entra | The person gives [a justification and, if they want, a period, and can cancel while it waits](https://learn.microsoft.com/sl-si/entra/id-governance/entitlement-management-request-access); a request that nobody answers [expires and has to be made again](https://learn.microsoft.com/en-au/entra/id-governance/entitlement-management-process) |
| Oracle Fusion | For oneself or for others, with or without an end date. An approver decides per role, and [may ask the manager, whose word does not bind](https://docs.oracle.com/en/cloud/saas/risk-management-and-compliance/26b/faacm/overview-of-advanced-access-requests.html). Conflicts are found by a job, and not for temporary access |
| SAP Access Control | A workflow of several stages, with [risks shown before access is given](https://learning.sap.com/courses/discovering-the-main-functionalities-of-sap-access-control/submitting-an-access-request_cb2e5303-cde9-45bf-a084-426270826afc) |

## Decision

1. **A request is a question, not a grant.** It names one role, one place, a last day if there is one, and a
   reason. It gives nothing. There is still one answer to "may this person do this", and it comes from grants.
2. **Any active member asks, and only for themselves.** Asking needs no capability, or the people who need it most
   could not. They see the names of the roles and not what a role can do or who has it.
3. **Whoever may give the role answers, and nobody answers their own request.** Granting writes an ordinary grant
   with every rule of one: the place, the duties of ADR-0199, and never to oneself. A conflict of duties
   stops the answer at that moment, also for short access, and the request waits until there is an exception.
4. **The answer can give less than was asked, never more.** It can name an earlier last day. For another role or a
   wider place the person asks again, so the record always shows what they wanted.
5. **Declining needs a note, and the person reads it.** They can withdraw while the request waits. An answer is final;
   afterwards one can ask again.
6. **Whoever can answer is told at once, and again after three days.** It is a situation of the access flow, so it
   escalates like the others. A request does not expire: silence is not an answer (ADR-0199 decision 5).
7. **The person who answers sees the manager to ask.** The manager does not have to agree first.

## Alternatives

- **A step of Approvals.** Its steps match measures of a business document and its approvers can themselves come
  from roles. Who may give access is already one capability, and a second way to decide it would be a way around it.
- **The manager agrees first.** Useful where administrators do not know the people. It can be added as one more fact
  about a request. As a rule it would stop everybody whose manager is away.
- **Asking for somebody else.** An administrator gives the grant, and anybody else has no business naming another
  person's access.
- **Showing what each role can do.** It would list the controls of the company to every member.

## Consequences

- The reason on the grant is the person's own, and the grant can be traced to its request.
- Role names are now read by every member, so a role should not be named after a secret.
- A request for a role that was removed can only be declined or withdrawn.

## Validation

`tests/chains/access-requests.postgres.test.ts`: who may ask and answer, a conflict that stops the answer, a shorter
last day, declining, withdrawing, asking again, and an answer forged in the database.
`tests/chains/situation-sources.postgres.test.ts`: who is told, and when.
