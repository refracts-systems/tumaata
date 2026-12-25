# ADR-0170: Combine Capability Roles, Relationships, and Typed Policies

- Status: Accepted
- Date: 2026-12-11
- Implementation: Partial
- Implemented in: `39ddbb07` (2026-12-23)
- Compatible with: ADR-0006, ADR-0031, ADR-0059, ADR-0091, ADR-0128, ADR-0169
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0185 (decision 4: an exception for a sole administrator), ADR-0187 (decision 1: which grants carry a
  scope, and which scopes exist first)
- Changes: `docs/architecture/authorization.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Authorization: [`../architecture/authorization.md`](../architecture/authorization.md)
> - Scoped capability authorization: [`./0006-use-capability-based-authorization.md`](./0006-use-capability-based-authorization.md)
> - RelationshipEngine: [`./0059-define-replaceable-relationship-authorization-engine.md`](./0059-define-replaceable-relationship-authorization-engine.md)
> - Tiered approvals and delegation: [`./0128-adopt-tiered-approvals-and-delegation.md`](./0128-adopt-tiered-approvals-and-delegation.md)
> - Identity provider by deployment model: [`./0169-select-the-identity-provider-by-deployment-model.md`](./0169-select-the-identity-provider-by-deployment-model.md)
> - Teams as grant recipients: [`./0171-add-teams-as-recipients-of-role-grants.md`](./0171-add-teams-as-recipients-of-role-grants.md)

## Context

ADR-0006 adopts scoped capability authorization, ADR-0059 adds a relationship engine for object
checks, ADR-0128 adds approval steps and delegation, and ADR-0169 adds step-up for sensitive
capabilities. Each names its own layer. None says which access-control models tumaata uses as a
whole, or which ones it rejects.

Reviewers and customers ask in the standard vocabulary: RBAC, ABAC, ReBAC, PBAC, ACL, DAC, and MAC.
Enterprise customers also ask to share a record with one person, to let an owner pass access on, or
to write their own policy rules. An ERP holds financial authority and Separation of Duties, so each
of those requests either fits a layer that exists or weakens a control that an auditor relies on.

## Decision

1. **tumaata combines four models, in one decision order.** Identity, capability, scope, object
   relationship, domain policy, and Separation of Duties are evaluated in that order, and any layer
   can deny:

   | Model                     | tumaata form                                                                                                                                                              | Owner                                                                              |
   | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
   | RBAC                      | A role bundles business capabilities (ADR-0006, ADR-0031).                                                                                                                | Authorization                                                                      |
   | Organizational attributes | A grant carries one organizational scope: tenant, legal entity, branch, warehouse, department, cost center, project, owned records, one resource, or a hierarchy subtree. | Authorization                                                                      |
   | ReBAC                     | The `RelationshipEngine` decides whether a principal may act on one object (ADR-0059).                                                                                    | Authorization, native PostgreSQL                                                   |
   | Typed policies            | Separation of Duties, approval steps and delegation (ADR-0128), step-up (ADR-0169), and business rules such as amount, period, stock, and credit limit.                   | Authorization for SoD and step-up; Approvals; the owning domain for business rules |

2. **Attributes stay organizational or domain-owned.** The authorization kernel reads only the
   organizational scope of a grant. Business attributes such as amount, accounting period, stock
   level, credit limit, and document state are checked by the owning domain inside its own
   transaction. There is no general attribute-rule model in which a tenant combines arbitrary
   attributes.

3. **No access-control lists.** tumaata keeps no per-object list of principals and rights. Sharing
   one object with one person is a relationship fact that the owning domain records through a
   capability-checked command, and the `RelationshipEngine` evaluates it. Access lists of external
   providers, such as search, storage, or a directory, remain candidate data and never grant a
   capability.

4. **No discretionary access.** Holding a capability never lets a person pass it on. Creating a
   grant requires `authorization.role.assign`, which is a step-up capability under ADR-0169, and a
   principal cannot create or widen a grant for themselves. The only transfer a holder makes is an
   approval delegation under ADR-0128: one capability, one person, a range of days, not transitive,
   and recorded as "on behalf of".

5. **No tenant policy language.** Tenants configure policies through typed, validated models:
   approval steps, SoD rules, and step-up flags. tumaata does not evaluate tenant-supplied Rego,
   Cedar, SQL, JavaScript, or scripts on the authorization path. A general policy engine needs a new
   ADR.

6. **No mandatory classification labels.** tumaata does not attach clearance levels to principals
   or classification labels to objects. Restricted visibility for sensitive records, such as a
   whistleblower case or an HR ticket, is a relationship the owning domain declares.

7. **Fail closed in every layer.** A missing scope, an unknown relationship result, a stale matrix,
   or a policy-version mismatch denies sensitive work, as `authorization.md` already requires.

## Alternatives Considered

- **General ABAC.** Tenant administrators could express any condition over user, object, and
  environment attributes. Business attributes would then be checked outside the owning domain's
  transaction, and an auditor could not list who may do what without evaluating every rule on every
  record.
- **Per-object ACLs.** Familiar from file systems and document tools, but they grow with the number
  of records, bypass the effective permission matrix, and let access spread record by record without
  a role or grant to review.
- **Discretionary sharing by owners.** Lets the person who issues an invoice hand write-off access to
  a colleague, which defeats Separation of Duties.
- **An external policy engine such as OPA or Cedar.** Adds a second source of policy truth and a
  language in the authorization path. tumaata keeps PostgreSQL as the source of truth for policy.
- **Classification labels.** Useful in defense and government systems; ERP customers express the same
  need through relationships on a small number of sensitive record types.

## Consequences

- `authorization.md` gains an access-model section that names the four models and the rejected ones,
  and states the self-grant rule.
- The self-grant refusal is not implemented. The grant command needs it, with a typed error and a
  regression test.
- Requests to share a record, to let owners pass access on, or to write custom policy rules are
  answered with the relationship layer, approval delegation, or a typed policy model, not with a new
  mechanism.
- Groups of people receiving the same grants are covered by ADR-0171, not by ACLs.
- Implementation status is unchanged: the repository proves membership, direct capability grants,
  and deny-by-default; role compilation, scoped grants, the matrix, the relationship engine, and
  first-class SoD remain target layers.

## Implementation status

Partially implemented as of 2026-12-24. The current contract is in
[`authorization.md`](../architecture/authorization.md#roles-today).

- [x] Roles that bundle capabilities, given to a member for the whole tenant (decision 1, RBAC)
- [x] Grants scoped to a legal entity ([ADR-0187](./0187-limit-role-grants-to-a-legal-entity.md)) or a
      warehouse ([ADR-0199](./0199-compose-access-from-scope-time-and-exception.md)) (decision 1,
      organizational attributes)
- [ ] Grants scoped to a branch, which no document names yet (ADR-0199)
- [x] Nobody gives a role to themselves or widens a role they have (decision 4)
- [x] The direct capability grant refuses oneself too, except for a sole administrator, as
      [ADR-0185](./0185-let-a-sole-administrator-grant-to-themselves.md) decides (decision 4)
- [ ] Step-up for `authorization.role.assign`: waits for the sign-in provider of ADR-0169
      (decision 4)
- [x] Separation of Duties: a rule refuses the grant that would open a conflict, an exception allows it for a
      time, and what happened on documents is checked apart (ADR-0199)
- [x] No access lists, tenant policy language, or classification labels (decisions 3, 5, and 6)
