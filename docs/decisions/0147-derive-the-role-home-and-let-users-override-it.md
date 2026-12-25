# ADR-0147: Derive the Role Home and Let Users Override It

- Status: Accepted
- Date: 2026-11-29
- Implementation: Not built (the home has one fixed layout)
- Amends: None
- Compatible with: ADR-0006, ADR-0129, ADR-0144
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/frontend.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../architecture/frontend.md`](../architecture/frontend.md)
> - Authorization: [`../architecture/authorization.md`](../architecture/authorization.md)
> - Home screen mapping: [`../proposals/s7-home.md`](../proposals/s7-home.md)

## Context

The S7 mockup shows a home screen per role, such as finance staff or flow owner. tumaata has
capabilities, not roles. A role table would be a second description of who a person is, beside the
grants that actually decide what they may do.

## Decision

The owner decided on 2026-11-29.

1. The home layout is derived from the capabilities a person holds and the flows they follow.
2. A user may override the derived layout.
3. There is no role table, and no role is stored.
4. Layout is presentation only. Neither the derived layout nor an override grants anything: the
   server checks every read and command, and a block the server denies is not shown as empty or zero.

Not decided here: which capabilities select which blocks, what an override may change, and where it
is stored.

## Alternatives Considered

- **A stored role per user.** Simple to render, but it drifts from the grants and invites using the
  role as permission.
- **Derived layout only.** No storage needed, but a person who holds many capabilities cannot arrange
  their own work.

## Consequences

### Positive

- Granting or revoking a capability changes the home without a second assignment.
- Nothing new can be mistaken for authorization.

### Negative

- An override needs per-user storage that does not exist yet.
- "Why do I see this block" has to be answered from capabilities and follows, not a role name.

### Risks

- A saved override can name a block the user may no longer read. Such a block is left out.
- A followed flow is a situation type today (ADR-0129), not a business flow such as order to cash.

## Validation

Two users with different capabilities get different homes with no role assigned; removing a
capability removes its block, including from an override; and an override adds no data or command the
server would otherwise deny.

## Related Documents

- [ADR-0006](./0006-use-capability-based-authorization.md)
- [ADR-0129](./0129-adopt-situations-escalation-and-follow.md)

## Implementation status

Compared with the code on 2026-12-25.

- [ ] A home that follows what a person may do, and the changes a person makes to it. It belongs to the new screens
