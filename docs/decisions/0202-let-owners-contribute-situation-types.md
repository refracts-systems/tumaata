# ADR-0202: Let Owners Contribute Situation Types

- Status: Accepted
- Implementation: Implemented
- Implemented in: `aed4adce` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0129 (decisions 1 and 2: Situations read three modules itself, and every situation had a legal entity)
- Compatible with: ADR-0133, ADR-0141, ADR-0180, ADR-0187, ADR-0198, ADR-0199
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0211 (decision 6: two more types and their thresholds), ADR-0212 (decision 6: one more type)
- Changes: `docs/architecture/authorization.md`, `extensions/helpdesk/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Situations: [`./0129-adopt-situations-escalation-and-follow.md`](./0129-adopt-situations-escalation-and-follow.md)
> - Service clocks: [`./0198-measure-service-time-with-segments.md`](./0198-measure-service-time-with-segments.md)
> - Access: [`./0199-compose-access-from-scope-time-and-exception.md`](./0199-compose-access-from-scope-time-and-exception.md)

## Context

Three accepted decisions waited for the same thing. A ticket should warn at 50%, 75%, and 100% of its
promise (ADR-0198 decision 7). The owner of a duty exception should hear that it ends, and somebody should
hear that an access review is due or unanswered (ADR-0199 decisions 5 and 6). Two facts stood in the way:

- Situations imported each module it detects in. Helpdesk is an extension and may be absent, and
  Authorization is a framework module that knows no ERP module, so neither can be read that way.
- Every situation belonged to a legal entity. Access belongs to the tenant.

SAP Business Client situations, Oracle alerts, and Odoo activities each attach the rule to the object that
owns the fact, and leave the list, the owner, and the escalation in one place.

## Decision

1. **The owner of a fact says when it needs a person.** A `SituationSource` names a type and returns, for
   an instant, the subjects that need somebody with a severity and whom to tell. Situations keeps the record,
   the inbox, the assignment, and the escalation. Each owner
   adds a Layer (`contributeSituations`) that the application stacks; an extension that is absent adds none.
2. **The types stay a closed list.** The list is in Situations, with a check in the database, because each
   type needs words, a next step, and a flow (ADR-0180). Adding one is a change of code and a migration.
3. **A situation belongs to a legal entity or to the whole tenant, decided by its type.** The database refuses
   any other pair. Somebody whose access is limited to a legal entity does not see one of the tenant. It has
   no calendar of a legal entity, so its escalation counts Monday to Friday.
4. **Getting worse is told once.** A situation whose severity rises notifies again (`raised`), to the people
   the source names at that moment. Falling severity changes the record and tells nobody.
5. **The person who can act is told, not everyone.** A source names people (the assignee of the ticket, the
   owner of the exception, the managers with open items) or a capability (whoever may open or decide a
   review). A named person needs no right to read situations to be told, and still needs the right of the
   owner to act.
6. **Thresholds are constants until a pilot needs otherwise,** as in ADR-0129:

   | Type                                                      | Low | Medium                             | High              |
   | --------------------------------------------------------- | --- | ---------------------------------- | ----------------- |
   | `ticket_response_deadline`, `ticket_resolution_deadline`  | 50% | 75%                                | 100%, breached    |
   | `duty_exception_ending`                                   |     | ends within 7 days                 | ended, still held |
   | `access_review_due`                                       |     | due, and no review is open         | 30 days late      |
   | `payee_account_unconfirmed` (ADR-0199)                    |     |                                    | paid by who entered it |
   | `access_review_unanswered`                                |     | last day within 3 days; managers   | after it; deciders |

7. **One source that fails or is denied stops no other.** The service account of the worker needs the read
   capability of each owner: `helpdesk.ticket.read`, `authorization.duty_rule.read`, and
   `authorization.access_review.decide`, which is what reading a whole review needs today, beside those it had.
   Without one, that type reports `denied`.

## Alternatives Considered

- **Each module sends its own notices.** Rejected: a second inbox, a second escalation, and no single list of
  what needs a person.
- **Free types registered at run time.** Rejected: a type without words, next step, and flow would show codes
  to people, and a wrong name would open situations nobody resolves.
- **Use the main legal entity for access.** Rejected: it hides who the situation concerns, and shows
  tenant-wide access to people limited to that entity.
- **A job per ticket at each threshold.** Exact to the second, and rejected: every pause, priority change, and
  answer would have to move the job. The detector recomputes from the clock, at most one interval late.

## Consequences

- Another module adds a type without an import into Situations.
- A deadline notice is late by at most the interval of the detector.
- The worker runs more jobs: five per legal entity and three per tenant.

## Validation

`tests/chains/situation-sources.postgres.test.ts` follows a ticket through its three thresholds, an exception
past its end, and a review before and after its last day, and checks that somebody limited to one legal entity
sees no situation of the tenant. `erp/runtime/worker/situations-jobs.postgres.test.ts` runs the jobs of both
places.
