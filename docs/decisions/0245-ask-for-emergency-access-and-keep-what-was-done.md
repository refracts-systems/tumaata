# ADR-0245: Ask for Emergency Access, and Keep What Was Done With It

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-27
- Compatible with: ADR-0170, ADR-0202, ADR-0239, ADR-0240
- Amends: ADR-0199 (decision 3), ADR-0223 (a request can ask for emergency access)
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/authorization.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Emergency access: [`./0199-compose-access-from-scope-time-and-exception.md`](./0199-compose-access-from-scope-time-and-exception.md)
> - Requests: [`./0223-let-people-ask-for-access.md`](./0223-let-people-ask-for-access.md)
> - Emergency sign-in: [`./0239-admit-emergency-accounts-per-tenant.md`](./0239-admit-emergency-accounts-per-tenant.md)
> - Current rules: [`../architecture/authorization.md`](../architecture/authorization.md)

## Context

The owner wants to keep emergency access as it is, and to add what the emergency access module of SAP Access Control
has. There, a person asks for a "firefighter" ID, an owner approves, every step is logged, and a controller is
told and looks through the log.

tumaata already had a named person instead of a shared ID, a limit in hours, a reason, and a review by somebody else. It
did not have:

- a way to ask, so the person had to find an administrator first;
- what was done, because only the first and last use of a capability were kept;
- anybody told that a review was waiting.

## Decision

1. **A person asks for emergency access like for a role, and names hours instead of a last day.** It uses the requests of
   ADR-0223, and can wait beside an ordinary request for the same role.
2. **Only whoever may give emergency access answers it** (`authorization.emergency_access.grant`), never the person who
   asked. They can give fewer hours. The limit of the tenant is checked again with the answer.
3. **Every request made only because of emergency access is kept:** the capability, the time, the method, and the path,
   which names the record. Reading counts too. What the person sent or searched for is not kept.
4. **The reviewer reads it** with `GET /emergency-access/{id}/actions`. Nothing in tumaata changes or removes a row.
5. **Two situations tell people.** Asked for: at once, to whoever may give it, and `high`. Ended without a review: to
   whoever may review, and `high` after three days.
6. **There is still no shared ID.** The rest of ADR-0199 stays: it lifts no business rule and no duty rule.

## Alternatives

- **A shared "firefighter" account.** SAP needs one because its roles belong to a user record. It cannot say who did it
  without a second log. ADR-0199 rejected it.
- **Access that a person gives themselves in advance,** as SAP allows with a list of approved people. Faster at night, but
  nobody else knows. Emergency access given ahead by a colleague covers a planned night.
- **Keeping the content of every change.** The records of the modules already keep who changed what. A second copy would
  hold personal data and bank accounts without the access rules of those modules.

## Consequences

- When a change is refused or undone, its row can be missing, because it was part of the same transaction. The first and last
  use have the same limit.
- Something that a worker does later because of the request is not in the list. The record that it changed names the
  person.
- The service account of the situations worker needs `authorization.emergency_access.grant` and
  `authorization.emergency_access.review`, or nobody is told.

## Validation

- `tests/chains/access-requests.postgres.test.ts`: who sees and answers which request, the hours, and a limit that
  changed.
- `tests/chains/emergency-access.postgres.test.ts`: each request is kept once, and who may read it.
- `tests/chains/situation-sources.postgres.test.ts`: both situations and their end.

## Implementation status

- [x] Asking, answering, the record of actions, and the situations
- [ ] The screens
