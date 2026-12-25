# ADR-0191: Report Conflicting Duties Before Blocking Them

- Status: Accepted
- Implementation: Implemented
- Implemented in: `eafe6138` (2026-12-24)
- Date: 2026-12-24
- Amends: None
- Compatible with: ADR-0128, ADR-0170, ADR-0171, ADR-0187
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0199 (decision 2, no blocking)
- Changes: docs/architecture/authorization.md

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../architecture/authorization.md`](../architecture/authorization.md)
> - The four access models: [`./0170-combine-capability-roles-relationships-and-typed-policies.md`](./0170-combine-capability-roles-relationships-and-typed-policies.md)
> - The boards that ask for it: [`../proposals/mockup-screens-backend.md`](../proposals/mockup-screens-backend.md)

## Context

Boards A7 and E11 show an auditor which people hold two duties that should be apart, such as entering a
supplier's bank account and paying that supplier. ADR-0170 names Separation of Duties as a typed policy,
but no rule can be stored, and nobody can ask who breaks one. The gap register asks the owner two
questions first: which pairs conflict, and does a conflict block the grant or only report it?

## Decision

1. **The tenant names the pairs.** A duty rule is two different capabilities and the risk of holding
   both. tumaata ships no pairs, because which duties conflict depends on the size of the company.
2. **A report first, no blocking.** ([ADR-0199](./0199-compose-access-from-scope-time-and-exception.md)
   decision 6 now stops the grant, with exceptions.) A read lists the active members who hold both capabilities of a rule
   now. It reads the same effective grants every authorization check reads, so a revoked, expired, or
   suspended grant is not in it, and a grant through a team is.
3. **A pair conflicts only where both apply.** Two limited grants conflict in the legal entity they
   share. A tenant-wide grant applies in every entity, so it conflicts wherever the other one applies.
4. **Two capabilities of their own**, `authorization.duty_rule.read` and `.configure`, so an auditor can
   read the report without the right to change access.
5. **A rule is removed, not deleted**, with who removed it and when.

## Alternatives Considered

- **Block a grant that creates a conflict.** Not yet. A small company has one person doing both, and a
  block with no recorded exception would stop its work. Blocking needs an exception with an owner and an
  end date, which is a decision of its own. The report shows how many exceptions that would take.
- **Ship a list of pairs.** Rejected for now: it would be a control nobody chose. A template can come with
  a role template later.
- **Check each document afterwards**, such as the same person on the bank account and the payment. That
  finds what happened, not what could happen. It is worth doing, separately.

## Consequences

### Positive

- An auditor gets a current answer without exporting grants.
- The rules hold no copy of the grants, so the report cannot be out of date.

### Negative

- A conflict stays until somebody acts on it.
- The report compares capabilities, not what a person did.

### Risks

- A reader takes an empty report as proof of control when no rule exists. Mitigation: a screen shows the
  number of rules beside the result.

## Validation

- A pair held through a direct grant and a team is reported; a revoked grant and a suspended member are not.
- Two grants for different legal entities do not conflict; a tenant-wide one conflicts in the other's
  entity.
- The same pair in the other order is refused.

## Implementation status

Implemented as of 2026-12-24. The current rules are in
[`authorization.md`](../architecture/authorization.md).
