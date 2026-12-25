# ADR-0185: Let a Sole Administrator Grant to Themselves

- Status: Accepted
- Implementation: Implemented
- Implemented in: `c2640cff` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0170 (decision 4: an exception for a sole administrator)
- Compatible with: ADR-0006, ADR-0169, ADR-0171
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/authorization.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Access models: [`./0170-combine-capability-roles-relationships-and-typed-policies.md`](./0170-combine-capability-roles-relationships-and-typed-policies.md)
> - Current rules: [`../architecture/authorization.md`](../architecture/authorization.md#roles-today)

## Context

ADR-0170 decides that nobody creates or widens a grant for themselves. Roles and teams refuse it. The
older direct grant did not, because refusing it always would leave some tenants stuck.

A tenant starts with one administrator, who holds only the capabilities needed for setup. A new version
may also add a capability that somebody must grant before its screen works. A company with one
administrator has nobody who could do either for them. The other ways out are to create a second account
that the same person uses, or to change the database by hand. Both hide what happened.

## Decision

1. **A direct grant to oneself is refused while another administrator can make it.** Another
   administrator is an active member of the tenant, other than the caller, who holds
   `authorization.capability.grant` directly, through a role, or through a team.
2. **A sole administrator may make it.** As soon as a second administrator is active, the exception ends.
   Grants already made stay.
3. **Every direct grant keeps who made it.** When that is the holder, the grant was made under this
   exception. Grants made before this decision, and those of the trusted setup of a tenant, name nobody.
4. **Roles and teams keep refusing without an exception.** The direct grant is the one way out, so there
   is one place to look for it.

## Alternatives Considered

- **Refuse always.** It is the simplest rule and the strictest. A small company would be locked out of
  each new capability until someone changes its database.
- **Require a second administrator at setup.** One person would use both accounts in a one-person
  company, and the record would show two people where there was one.
- **Allow it and only record it.** Two administrators could then each skip the other, which is what
  Separation of Duties is meant to stop.

## Consequences

- A sole administrator can hold every capability. Their approvals are still limited: the requester of a
  request never decides it.
- An administrator who may suspend members could suspend the others and then grant to themselves. The
  grant names them, and an access review can find it. Preventing it needs a second person for the
  suspension itself, which is not decided here.
- A member removed and added again starts without grants, as before.

## Validation

- With one administrator, a direct grant to oneself succeeds and names its maker.
- With a second active administrator it is refused; when that one is suspended it succeeds again.

## Implementation status

Implemented as of 2026-12-24. The current contract is in
[`authorization.md`](../architecture/authorization.md#roles-today).
