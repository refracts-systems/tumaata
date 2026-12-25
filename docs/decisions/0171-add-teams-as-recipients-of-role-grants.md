# ADR-0171: Add Teams as Recipients of Role Grants

- Status: Accepted
- Date: 2026-12-11
- Implementation: Partial
- Implemented in: `cb307c2d` (2026-12-23)
- Amends: ADR-0169 (a mapped directory group may also add a team membership)
- Compatible with: ADR-0006, ADR-0030, ADR-0059, ADR-0128, ADR-0170
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/authorization.md`, `docs/architecture/identity-and-principals.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Authorization: [`../architecture/authorization.md`](../architecture/authorization.md)
> - Identity and principals: [`../architecture/identity-and-principals.md`](../architecture/identity-and-principals.md)
> - Access-control models: [`./0170-combine-capability-roles-relationships-and-typed-policies.md`](./0170-combine-capability-roles-relationships-and-typed-policies.md)
> - Identity provider by deployment model: [`./0169-select-the-identity-provider-by-deployment-model.md`](./0169-select-the-identity-provider-by-deployment-model.md)
> - Company org charts: [`../design/company-org-charts.md`](../design/company-org-charts.md)

## Context

A grant gives one role, in one scope, to one tenant membership. At four people that is a short
list. At 750 people it is thousands of rows: 312 cashiers each need the cashier role on their branch,
and every new cashier needs the same grants again. In the org charts, C4 has 40 branches with eight
staff each, and C9 has a shared-service clerk who needs the same grant on 18 legal entities.
Administrators then copy grants by hand, and a missed revocation leaves access behind when someone
changes job.

The usual answer is a group. Directory groups already exist, but ADR-0058 and ADR-0169 refuse to let
a provider group become ERP authority, because the directory administrator is not the person who
answers for financial access. ADR-0059 already names `principal -> team` as a relationship path, but
no team exists as a recipient of grants.

## Decision

1. **A team is a tenant-owned set of members.** A team has a name, an owner, and members, which are
   active tenant memberships. It lives in tumaata, in the Authorization module. It is not a
   provider group, a party, a scope, or an organizational unit.

2. **A grant names one recipient: a membership or a team.** A team grant carries the same role,
   scope, optional end date, and reason as a personal grant. A person's effective grants are their
   own grants plus the grants of every team they belong to, while both the tenant membership and
   the team membership are active. Removing a tenant membership ends its team memberships.

3. **Teams are flat.** A team cannot contain another team. Effective grants are one join deep, and an
   administrator can read who holds a capability without walking a tree.

4. **Changing a team is an authorization change.** Creating a team uses `authorization.team.create`.
   Adding and removing members use `authorization.team_membership.add` and
   `authorization.team_membership.remove`; a team membership may have an end date. Granting a role to
   a team uses `authorization.role.assign`. When a team holds a step-up capability under ADR-0169,
   adding a member to it also requires step-up. A principal cannot add themselves to a team, as
   ADR-0170 refuses self-grants.

5. **A directory group may feed a team, with limits.** The SCIM plugin of ADR-0169 may map a directory
   group to a team membership, in a mapping the tenant administrator keeps in tumaata. The authority
   is still the administrator's grant to the team; the directory only says who is in it. A team
   whose grants include a step-up capability or a capability named in a Separation of Duties rule
   cannot be fed from a directory; its members are added in tumaata.

6. **Decisions stay per person.** Separation of Duties is evaluated over each person's effective
   grants, so a conflict that arises from a personal grant and a team grant is still found. A team
   never approves: approval steps under ADR-0128 are decided by a person who holds the capability,
   through a personal or a team grant, and delegation stays person to person. Decision evidence
   records whether a grant came through a team and which one.

7. **Teams are not scopes.** A team named "Region 1 branch staff" does not create a region scope. Its
   grants name branches, warehouses, or legal entities, as personal grants do, until a level above
   them exists (ADR-0021, hierarchy subtree grants).

8. **The matrix follows team changes.** Adding or removing a member, changing a team grant, and ending
   a team membership invalidate the affected members' entries in the effective permission matrix.
   The `RelationshipEngine` may read team membership as a relationship fact for object checks, but a
   team grants nothing on an object unless the owning domain declares that relationship.

## Alternatives Considered

- **Directory groups as roles.** Moves ERP authority to the directory administrator; ADR-0058 and
  ADR-0169 reject it.
- **A role per team, such as "Cashier Bekasi 2".** Role variants are forbidden by `authorization.md`;
  they multiply roles instead of grants.
- **Nested teams.** Convenient for large matrices, but effective grants become a graph walk, SoD
  explanations get longer, and a membership change far down a tree changes access far away.
- **Teams as a scope dimension.** Mixes who receives a grant with where it applies, and duplicates
  the hierarchy subtree that ADR-0021 defers.
- **Bulk-copying personal grants.** Keeps the model as it is, but every new hire and job change is a
  manual copy, and nothing ties the copies together for review.

## Consequences

- The Authorization module gains team, team membership, and grant-recipient tables, with constraints
  that keep a team and its members in one tenant, refuse nested teams, and refuse self-membership,
  and invariant tests for each.
- The effective permission matrix compiles team grants per member; a team grant change recompiles
  every member of that team.
- The SCIM plugin's mapping gains team targets and refuses a team that holds a step-up or SoD-listed
  capability.
- Access review lists team grants once, with their members, instead of one row per person.
- The settings screen shows teams beside roles, and a user's grants show which came through a team.
- None of this is implemented. The repository still proves direct capability grants only.

## Implementation status

Partially implemented as of 2026-12-23. The current contract is in
[`authorization.md`](../architecture/authorization.md#roles-today).

- [x] Flat teams with a name, an owner, and members who may have a last day (decisions 1 and 3)
- [x] A role grant names a member or a team, never both, and ends for a person when either
      membership ends (decision 2)
- [x] Team capabilities, and nobody adds themselves (decision 4). Two capabilities were added:
      `authorization.team.read` and `authorization.team.update`
- [ ] Step-up when a member joins a team that holds a step-up capability: waits for ADR-0169
      (decision 4)
- [ ] Directory groups that feed a team: waits for the SCIM plugin of ADR-0169 (decision 5)
- [x] Decisions stay per person, and an authorization decision names the team it came through
      (decision 6)
- [x] Separation of Duties over a person's effective grants, those of a team included
      ([ADR-0199](./0199-compose-access-from-scope-time-and-exception.md), decision 6)
- [x] Team changes take effect at once. There is no permission matrix to invalidate, because every
      check reads the grants (decision 8)
