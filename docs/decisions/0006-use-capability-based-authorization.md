# ADR-0006: Use Capability-Based, Scoped Authorization

- Status: Accepted
- Date: 2026-08-01
- Implementation: Implemented
- Implemented in: `95e4f39e` (2026-09-11), `39ddbb07` (2026-12-23), `688c8a56` (2026-12-24)
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0059 (relationship checks)

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Canonical architecture: [`../architecture/architecture-spec-v4.md`](../architecture/architecture-spec-v4.md)

## Context

ERP actions carry different business risk and often apply only inside a company,
branch, warehouse, project, or other scope.

## Decision

Use deny-by-default authorization combining RBAC, scoped grants, constrained
ABAC, relationship context, and Separation of Duties. Permissions represent
business actions rather than generic CRUD alone.

## Consequences

Application authorization remains primary for business policy. PostgreSQL RLS
provides tenant isolation and defense in depth.

## Validation

Test allow, deny, scope, SoD, and explanation behavior for high-risk actions.
