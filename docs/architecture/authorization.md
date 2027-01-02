# Authorization Architecture

> **Status:** Canonical
>
> **Related documents**
>
> - Active architecture: [`./architecture-spec-v4.md`](./architecture-spec-v4.md)
> - Search architecture: [`./search-architecture.md`](./search-architecture.md)
> - Authorization ADR:
>   [`../decisions/0006-use-capability-based-authorization.md`](../decisions/0006-use-capability-based-authorization.md)
> - User-account lifecycle and tenant membership:
>   [`../decisions/0030-user-account-lifecycle-and-tenant-membership.md`](../decisions/0030-user-account-lifecycle-and-tenant-membership.md)
> - Capability naming:
>   [`../decisions/0031-capability-naming-and-business-verb-conventions.md`](../decisions/0031-capability-naming-and-business-verb-conventions.md)
> - Plugin trust model: [`./plugin-architecture.md`](./plugin-architecture.md)
> - Process Studio: [`./process-studio.md`](./process-studio.md)
> - Process governance ADR:
>   [`../decisions/0020-adopt-capability-release-and-runtime-governance.md`](../decisions/archive/0020-adopt-capability-release-and-runtime-governance.md)
> - Governed AI recommendation and agent boundary:
>   [`../decisions/0063-define-governed-ai-recommendation-and-agent-boundary.md`](../decisions/0063-define-governed-ai-recommendation-and-agent-boundary.md)
> - Identity and principals: [`./identity-and-principals.md`](./identity-and-principals.md)
> - HTTP API boundary: [`./api.md`](./api.md)
> - IdentityProvider boundary:
>   [`../decisions/0058-define-provider-neutral-identity-and-authentication-boundary.md`](../decisions/0058-define-provider-neutral-identity-and-authentication-boundary.md)
> - RelationshipEngine boundary:
>   [`../decisions/0059-define-replaceable-relationship-authorization-engine.md`](../decisions/0059-define-replaceable-relationship-authorization-engine.md)
> - Access-control models:
>   [`../decisions/0170-combine-capability-roles-relationships-and-typed-policies.md`](../decisions/0170-combine-capability-roles-relationships-and-typed-policies.md)
> - Teams as grant recipients:
>   [`../decisions/0171-add-teams-as-recipients-of-role-grants.md`](../decisions/0171-add-teams-as-recipients-of-role-grants.md)
> - Grants for one legal entity:
>   [`../decisions/0187-limit-role-grants-to-a-legal-entity.md`](../decisions/0187-limit-role-grants-to-a-legal-entity.md)

## Goals

The authorization system must be:

- multi-tenant safe;
- deny by default;
- based on business actions;
- explicitly scoped;
- compatible with Separation of Duties;
- auditable and explainable;
- fast on normal request paths;
- independent of Redis as a source of truth.

tumaata authenticates through OIDC only. SAML, LDAP, Active Directory, MFA, and passkeys live in the
identity provider, and SCIM provisioning is an optional plugin
([ADR-0169](../decisions/0169-select-the-identity-provider-by-deployment-model.md)).
Authentication does not replace authorization.

Search rank, analytic metrics, projection membership, cached results, embeddings, and external
provider ACLs do not grant tumaata capabilities. Search returns candidates; current visibility and
every business action are revalidated by the owning domain. Detailed search behavior is owned by
[`search-architecture.md`](./search-architecture.md).

## Model

The **tumaata Authorization Kernel** is the application authorization boundary. It combines:

```text
active tenant membership
+ roles and capability grants
+ precomputed effective permission matrix
+ explicit organizational scope
+ relationship/object evaluation through the replaceable `RelationshipEngine`
+ domain business policy
+ static and dynamic Separation of Duties
```

The ownership split is:

```text
PostgreSQL / tumaata
  -> membership, roles, capabilities, grants, scopes, authorization policy,
     SoD policy, authorization versions, and owner-domain policy facts

tumaata Authorization Kernel
  -> orchestration, final decision, explanation, and audit evidence

RelationshipEngine
  -> selected relationship/object checks and bounded candidate-resource evaluation

Native PostgreSQL implementation
  -> the RelationshipEngine implementation (a memory implementation serves tests)
```

Neither relationship implementation is authoritative for membership, roles, capabilities, grants,
scopes, SoD, tenant isolation, domain policy, or business facts. Domains never call a provider
directly, and public contracts never expose provider types.

Tenant membership is separate from capability grants. A membership may be `active` or `suspended`;
only an active membership can authorize a capability. Removing a membership removes its
tenant-scoped grants but does not delete the global `UserAccount`.

Ending access does not end work. `GET /tenant-memberships/:userAccountId/work` counts what stands in a person's
name, per kind and counted by its owner, for whoever holds `authorization.tenant_membership.read`. A situation whose owner
can no longer own it goes back and escalates again (ADR-0229).

An outside application is no member ([ADR-0311](../decisions/0311-let-an-outside-application-sign-in-with-its-own-key.md)). It holds
only what an administrator approved from its manifest, in the whole tenant or in some legal entities. It is never in a list of holders, and no
role, team, or direct grant reaches it. What an application can be given at all is the list in
`framework/modules/authorization/src/application-capabilities.ts`, which leaves out paying, posting, stock, approvals, and access.
An extension names its own in its manifest
([ADR-0317](../decisions/0317-answer-who-wrote-a-letter-and-take-work-from-outside.md)).
`GET /applications` shows the last day it used each capability.

An application that acts for a person may do only what both may do
([ADR-0316](../decisions/0316-let-an-outside-application-act-for-a-person-who-agreed.md)): the manifest asks with `forPeople`, an administrator
approves, and the person agrees at `/my-applications`. The grants of the person are read at each request, without emergency access, and legal
entities count only where both have them. `GET /applications/:id/changes` shows what an application changed and for whom.

An approval can limit a capability with `perDay`, the requests a day that change something, and `until`, its last day. Over the number the
answer is `403 daily_limit_reached` until the next day in UTC.

Roles bundle capabilities but do not make the final decision. Scope is metadata on a grant or
policy, not part of the role or capability identifier.

## Access-control models

tumaata combines four models ([ADR-0170](../decisions/0170-combine-capability-roles-relationships-and-typed-policies.md)):

| Model                     | tumaata form                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| RBAC                      | Roles bundle business capabilities.                                                      |
| Organizational attributes | Each grant carries one organizational scope (see [Scope](#scope)).                       |
| ReBAC                     | The `RelationshipEngine` decides access to one object.                                   |
| Typed policies            | Separation of Duties, approval steps and delegation, step-up, and domain business rules. |

Business attributes such as amount, period, stock, and credit limit are checked by the owning
domain, never by a tenant-defined attribute rule. tumaata keeps no per-object access lists: sharing
one object is a relationship the owning domain records. Holding a capability never lets a person
pass it on; creating a grant needs `authorization.role.assign`, and a principal cannot create or
widen a grant for themselves, except a sole administrator with a direct grant
([ADR-0185](../decisions/0185-let-a-sole-administrator-grant-to-themselves.md)). Approval delegation is the only transfer a holder makes. Tenants do
not supply policy code such as Rego, Cedar, SQL, or scripts, and tumaata attaches no clearance or
classification labels.

## Authorization decision order

Every protected command or sensitive query passes the following layers:

```text
Identity
  -> Capability
  -> Scope
  -> Object Relationship
  -> Domain Policy
  -> Separation of Duties
  -> ALLOW / DENY
  -> Authorization decision evidence
```

The effective permission matrix is the cheap coarse-grained gate. Role and grant changes compile
into a versioned matrix; membership suspension, revocation, or policy changes invalidate the
affected matrix entries. A stale matrix cannot authorize sensitive work. The matrix is necessary but
does not prove access to a particular object. Domain policy remains the owner of business validity
such as amount, accounting period, inventory state, credit limit, or approval limit.

## Current implementation versus target architecture

The current repository proves active tenant membership, direct capability grants, roles and role
grants, limited to one legal entity or warehouse where the capability allows it, teams, deny-by-default checks, and PostgreSQL-backed authorization. The target architecture
documented here adds scoped grants, an effective permission matrix, relationship/object
evaluation, first-class SoD, machine/delegated principal context, and explainable decision evidence.

Target documentation is not implementation evidence. Each target layer must gain its own public
contract, failure mapping, invariant tests, and activation gate before production use.

### Roles today

- A role is a tenant's named set of capabilities. It grants nothing until it is given to a member or
  a team, with a reason and an optional last day (UTC, inclusive).
- A member's effective capabilities are their direct grants plus those of every role grant in force
  that names them or a team they are in now. Each check reads the grants themselves, in one query
  that the check and every list of holders share, so revoking, expiring, or suspending takes effect
  at once. There is no permission matrix to go stale; one is added only when a measured need asks
  for it.
- `authorization.role.read` reads roles, grants, and why a member may do something;
  `authorization.role.configure` creates, changes, and removes roles; `authorization.role.assign`
  gives and revokes them. Adding a capability to a role that people have also needs
  `authorization.role.assign`.
- Nobody gives a role to themselves or to a team they are in, adds a capability to a role they have,
  or adds themselves to a team.
- A team has a name, an owner to ask about it, and members, each with an optional last day. Owning a
  team grants nothing. `authorization.team.read` reads teams, and `authorization.team.update`
  renames, hands over, or removes one. A team that still receives a role is not removed.
- Emergency access ([ADR-0199](../decisions/0199-compose-access-from-scope-time-and-exception.md)) is a role
  grant to one person that ends by itself after whole hours: at most what `PUT /access-policy` allows, 4 by
  default and never more than 72. `authorization.emergency_access.grant` gives it, never to oneself, and it
  passes every check of an ordinary grant, duty conflicts included. It lifts no business rule.
  A decision that nothing else would have allowed names the emergency grant and is kept as a use of it.
  After it ended, someone else with `authorization.emergency_access.review` says once whether it was
  justified (`POST /emergency-access/{id}/review`). They see each request that was made with it
  (`GET /emergency-access/{id}/actions`): the capability, the time, the method, and the path. A person can also
  ask for it: a request with `emergencyHours`, which whoever may give emergency access answers
  ([ADR-0245](../decisions/0245-ask-for-emergency-access-and-keep-what-was-done.md)). A situation tells of a
  request that waits and of access that nobody looked back at.
- Emergency sign-in ([ADR-0239](../decisions/0239-admit-emergency-accounts-per-tenant.md)) is a way to sign in
  while the identity provider is down, and grants nothing. `authorization.emergency_sign_in.configure`
  designates accounts and opens a window; `authorization.emergency_sign_in.review` reads the sign-ins, is told
  of each one, and says once whether it was justified. Nobody designates themselves or reviews their own.
- `authorization.sign_in_rules.configure` changes how everybody signs in, and who needs a second factor: nobody,
  everybody, or the chosen teams, roles, and people outside the trusted networks
  ([ADR-0241](../decisions/0241-let-administrators-set-the-sign-in-rules.md),
  [ADR-0244](../decisions/0244-choose-who-needs-a-second-factor-and-pause-accounts.md)).
  `authorization.sign_in_lock.open` sees which accounts are locked and opens them.
- `authorization.sign_in_history.read` reads when members signed in or failed to, and is told of many failures at once
  ([ADR-0242](../decisions/0242-copy-the-sign-in-history.md)). `authorization.upkeep.read` reads whether the sign-in
  system has a known flaw and which secrets are due, and is told of both
  ([ADR-0243](../decisions/0243-watch-the-sign-in-system-and-its-secrets.md)).
- A role can be copied from a template that tumaata ships
  (`framework/modules/authorization/src/role-templates.ts`, `GET /role-templates`). The copy belongs to the
  tenant and remembers the template and its version. `GET /roles/{id}/template` shows what a newer version
  adds, what the tenant left out, and what it added; `POST /roles/{id}/template/accept` takes the additions
  an administrator names, as an ordinary change of the role, and declines the others. An update of tumaata
  changes no role. The same list suggests duty rules; no template holds both halves of one. Each template
  says the narrowest place it can be limited to, so what a company shares or keeps per legal entity stands
  in templates of its own, and a person usually holds several.
- An active member can ask for a role in a place, with a reason and a last day
  ([ADR-0223](../decisions/0223-let-people-ask-for-access.md)). It needs no capability, shows the names of the
  roles and nothing else about them, and gives nothing by itself.
  - Somebody else with `authorization.role.assign` grants or declines (`GET /access-requests`,
    `POST /access-requests/{id}/grant` or `/decline`). Granting writes an ordinary grant with every rule of
    one, at most as long as was asked. Declining needs a note.
  - The person sees the answer (`GET /access-requests/mine`) and can withdraw while it waits.
  - No request is granted or declined because time passed.
- An access review ([ADR-0199](../decisions/0199-compose-access-from-scope-time-and-exception.md)) lists every
  access of the active members when it is opened (`authorization.access_review.open`): a role grant, a team
  membership, or a person's direct grants, each with what it gave then. Emergency access has its own review.
  - The person's direct manager answers until the last day, without any capability
    (`GET /access-reviews/mine`): `keep`, `remove`, or `ask` with a question.
  - A holder of `authorization.access_review.decide` answers what has no active manager, what was asked, and
    anything after the last day. Nobody answers about themselves.
  - `remove` ends that one access at once, except where nobody would be left who can give access. No answer
    changes nothing and shows as `not_reviewed`, never as kept.
  - An item shows the last day anything it gives was used, what was not used at all, and since when uses are
    known ([ADR-0225](../decisions/0225-show-when-access-was-last-used.md)). The first and the last day are kept
    per person and capability, and nothing else about the use. Emergency access does not count.
  - `PUT /access-policy` sets the months between two reviews, 3 by default. The list says when the next one
    is due; nothing opens it by itself.
- A decision names the team its grant came through. When a person holds a capability in several ways,
  it names the direct grant first, then a personal role.
- A role grant covers the whole tenant, one legal entity
  ([ADR-0187](../decisions/0187-limit-role-grants-to-a-legal-entity.md)), or one warehouse
  ([ADR-0199](../decisions/0199-compose-access-from-scope-time-and-exception.md)). A grant for a
  warehouse names only the warehouse; Inventory says which legal entity it belongs to. A direct grant
  covers the tenant.
- Only a capability whose catalog scope includes `legal_entity` or `warehouse` can be limited to one. The
  catalog is `framework/modules/authorization/src/capabilities.ts`. A role that holds any other capability
  cannot be given for that place, and such a capability cannot be added to a role that is.
- `GET /auth/session` returns what the person may do in the whole tenant as `capabilities`, in one legal
  entity as `legalEntityCapabilities`, and in one warehouse as `warehouseCapabilities`.
- A removed capability, a revoked grant, and a removed role stay as history. Removing a membership
  deletes its grants, so a member who returns starts without them.
- A direct grant (`authorization.capability.grant`) to oneself is refused while another active member
  holds that capability. A sole administrator may make it, because nobody else could
  ([ADR-0185](../decisions/0185-let-a-sole-administrator-grant-to-themselves.md)). Every direct grant
  keeps who made it.

## Permission Shape

Permissions represent business capabilities:

```text
accounting.invoice.read
accounting.invoice.submit
accounting.invoice.approve
accounting.invoice.post
accounting.invoice.reverse
inventory.warehouse.read
inventory.warehouse.create
inventory.item.read
inventory.item.create
inventory.stock.read
inventory.stock.receive
inventory.stock.adjust
inventory.stock.reserve
inventory.stock.release
inventory.stock.fulfill
inventory.stock_transfer.create
inventory.stock_transfer.confirm
inventory.stock_transfer.complete
authorization.role.assign
```

Use explicit lifecycle or controlled verbs where the business effect differs. Ordinary `create`,
`read`, or `update` remains acceptable when it accurately names one coherent owner-controlled
action. Broad `manage`, `write`, `admin`, `full_access`, and `execute` capabilities are forbidden by
ADR-0031.

Financial staging evidence deliberately separates `accounting.financial_evidence.record` from
`accounting.financial_evidence.read`; recording binds the evidence operator to the authenticated
principal, while lookup remains tenant-scoped and bounded. Accounting operational projections use
separate narrow read capabilities for legal-entity configuration, accounts, journals, revenue
profiles, and periods; write capabilities do not implicitly grant those reads.

## Scope

A grant may be limited to:

- tenant;
- legal entity;
- branch;
- warehouse;
- department;
- cost center;
- project;
- owned records;
- a specific resource;
- a hierarchy subtree.

Tenant IDs from headers, URLs, cookies, payloads, and IdP organization claims are untrusted
selectors. tumaata resolves the tenant through active membership and scope before reading or mutating
business data. PostgreSQL composite keys and RLS remain an independent tenant boundary.

The first narrower scope is the legal entity
([ADR-0187](../decisions/0187-limit-role-grants-to-a-legal-entity.md)). The ledger, stock, Billing,
Settlement, Sales, Procurement, Approvals, and Situations follow it, and the KPIs through the modules that own
their figures. The rules:

- `scopedCommand` accepts only a tenant-wide grant; `legalEntityCommand`, for input that names one
  legal entity, also accepts a grant for that entity;
- `reachingCommand` is for input that names no entity: the owner filters a list inside its query with
  `within`, and checks the stored entity of the record it reads or changes with `require`;
- a capability gets the scope `legal_entity` only when the owner's checks of it name the entity, with a test
  that a limited person is refused in another. A check in another module that does not name the entity
  yet refuses a limited grant;
- a check that names no legal entity accepts only a tenant-wide grant;
- the legal entity comes from the stored record, and a record without one needs a tenant-wide grant;
- a list is filtered to the entities the person may see, and a total names the entities it counted. A
  consolidated read marks an entity the person may not read as `denied`, without its currency or figures, and
  marks each total it is missing from as incomplete; someone who may read none is refused;
- a notice goes to people who hold its capability in the entity it is about. Situations tells followers and
  the people it escalates to this way, and an owner of a situation needs `situations.flow.own` there. A
  situation about access itself belongs to the whole tenant, and only a tenant-wide grant shows it. A
  situation is detected for the whole tenant, by a principal with a tenant-wide grant.

A warehouse is the next step down
([ADR-0199](../decisions/0199-compose-access-from-scope-time-and-exception.md)):

- `reachingWarehouses` is like `reachingCommand`, with the stored warehouse and its legal entity. A document
  of another module, such as a receipt or a delivery, gives the entity of its order with the warehouse, and
  one grant has to cover both;
- a grant for a warehouse never answers a question about its legal entity: `authorize` without the
  warehouse, `legalEntityCommand`, and `reachingCommand` refuse it;
- it covers moving, counting, holding, and reading stock, and the receipts and deliveries that pass through
  the warehouse. Stock value, opening stock, closed stock days, and lots of the whole tenant stay outside;
- posting the journal of a valued movement (`accounting.document_journal.post`) and reading the order belong
  to the legal entity, so warehouse staff need a second role there;
- a transfer needs the capability in both warehouses. Whoever may see one of them sees the transfer.

Branch is not built: Party keeps the branches of a legal entity, but no document or warehouse names one, so
there is no stored record to check.

Scopes are never encoded into role or capability IDs. Do not create role variants such as
`FINANCE_MANAGER_PT_A_JAKARTA`; use one role plus explicit scoped grants.

### Teams

A grant names one recipient: a tenant membership or a team
([ADR-0171](../decisions/0171-add-teams-as-recipients-of-role-grants.md)). A team is a flat,
tenant-owned set of active memberships kept in Authorization; it is not a provider group, a party,
or a scope. A person's effective grants are their own plus those of every team they belong to while
both memberships are active. Team creation and membership changes are capabilities
(`authorization.team.create`, `authorization.team_membership.add`,
`authorization.team_membership.remove`); adding a member to a team that holds a step-up capability
requires step-up, and nobody adds themselves. A mapped directory group may feed a team, except a
team holding a step-up or SoD-listed capability. Separation of Duties and decision evidence stay per
person, a team never decides an approval step, and team changes invalidate the affected members'
matrix entries.

## Object-level Authorization

A capability and scope do not authorize every object in that scope. For a request such as
`payment.approve(P1)`, the kernel must also prove that the principal may act on `P1`.

The relationship/object layer is evaluated through the tumaata `RelationshipEngine` abstraction.
Native PostgreSQL is the implementation. The SpiceDB adapter option of ADR-0059 was withdrawn by
ADR-0091; a second engine needs a new ADR. A missing, stale, unknown, or unavailable relationship result is never interpreted as
`ALLOW` for sensitive work.

Search results, projection membership, entity addresses, provider ACLs, and cached permissions are
candidate or convenience data. The owning domain revalidates current tenant, object relationship,
domain policy, and SoD before a sensitive response or command succeeds.

## Policy Safety

Tenant administrators must not provide arbitrary SQL, JavaScript, or other unrestricted code.
Dynamic conditions use a typed, validated policy model.

Business policy is evaluated by the owning domain or an explicit tumaata policy contract. The
relationship evaluator must not contain amount, period, inventory, balance, credit, manufacturing,
approval-limit, or other mutable business invariants.

## Admission Is Not Authorization

Workload class, criticality, WorkloadCell placement, shuffle-shard membership, and ResourceLease
acquisition do not grant a business capability. They control where and whether work may begin after
trusted routing metadata is resolved.

A caller must still pass tenant membership, scoped capability, scope, relationship, domain policy,
and Separation of Duties checks. A query projection or isolated executor must fail closed when
authorization context is missing, stale beyond its contract, or invalid. Sensitive isolated queries
invoke a bounded owner-controlled authorization-check contract with no access to the command reserve
or use an owner-approved fail-closed authorization projection with explicit scope, relationship,
SoD, revocation, and freshness behavior. If current owner state cannot be evaluated through that
path, the query is authoritative and does not claim hard projection isolation. WorkloadCell or lease
membership must never be accepted as proof of tenant visibility or mutation authority.

Capability IDs retain business ownership and verbs. They must not encode `command`, `query`,
`priority`, pool, cell, region, or executor names.

## Enforcement Layers

```text
tumaata AuthZ Kernel
  -> membership, capability matrix, scope, relationship, SoD, decision

Owning domain
  -> business policy, current state, command semantics, and typed failures

PostgreSQL constraints and transaction
  -> structural and concurrency integrity

PostgreSQL RLS
  -> tenant isolation and defense in depth
```

Authorization is fail-closed. An unavailable selected engine, stale revocation, missing tenant
context, unknown relationship result, or policy-version mismatch must deny or return typed
unavailability; it must never silently fall through to an allow path.

## Process Execution Authority and Separation of Duties

A workflow runtime does not become an authorization superuser. Every process command is authorized
by the owning domain using explicit execution context:

```text
ProcessInstanceId
TenantId
OrganizationScope
Initiator
CurrentActor
ExecutionPrincipal
DelegatedAuthority
BusinessObjectId(s)
CorrelationId
CausationId
```

Principal kinds remain distinct:

```text
HumanPrincipal
ServicePrincipal
ProcessPrincipal
DelegatedPrincipal
```

A `ServicePrincipal` receives explicit machine capabilities and is not an administrator by default.
A `ProcessPrincipal` identifies durable runtime execution; it does not grant capabilities by itself.
A `DelegatedPrincipal` preserves the effective actor, delegating authority, scope, expiry, and
reason. A process definition cannot grant, widen, or substitute a business capability.

Separation of Duties is a policy layer in addition to domain invariants:

```text
Domain invariant:
  journal must balance

Organization policy:
  creator != approver
  amount > threshold requires designated approver
```

A tenant can also name duties that one person should not hold together
([ADR-0191](../decisions/0191-report-conflicting-duties-before-blocking-them.md)). A duty rule is a pair of
capabilities with the risk of holding both. `GET /duty-conflicts` lists the active members who hold a pair
now, through any grant, role, or team, and in which legal entities; a tenant-wide grant counts in every
entity, and one for a legal entity in each of its warehouses. Reading it needs `authorization.duty_rule.read`, and changing the rules
`authorization.duty_rule.configure`. Removing one
needs a reason (`POST /duty-rules/:id/removal`). A removed rule is kept as history.

A conflict of duties stops the change that would open it
([ADR-0199](../decisions/0199-compose-access-from-scope-time-and-exception.md)):

- a direct grant, a role grant, a new team member, or a capability added to a role is refused as
  `DutyConflictOpen` when somebody then holds a pair they did not hold before, and nothing is written. The
  refusal names the rule, the person, the legal entity, and the warehouse. Suspended members count, because they may come
  back;
- a conflict that is there already, for example because the rule is newer than the grants, is only reported
  and stops no other change;
- an exception (`POST /duty-exceptions`, `authorization.duty_exception.configure`) lets one person hold one
  pair, in the whole tenant or in one legal entity, with a reason, an owner who answers for it, and a last
  day (UTC). The person neither gives nor owns it, unless they are the only active member;
- after that day, or when it is ended, the report shows the conflict as `open` again. The access stays:
  nobody loses it in the middle of a working day. The owner is told seven days before and again after it,
  through a situation ([ADR-0202](../decisions/0202-let-owners-contribute-situation-types.md));
- changes to one tenant's access run one after the other, so two halves of a pair cannot both get in.

It stops a grant, not a command. An owner-domain rule such as "nobody approves their own request" holds
whether or not there is a duty rule.

### Approval steps and delegation

An approval policy is an ordered list of steps ([ADR-0128](../decisions/0128-adopt-tiered-approvals-and-delegation.md)):
each has an approver capability and says which requests it covers: an amount range (above, up to and
including) or every amount, and tests on released measures that must all hold
([ADR-0195](../decisions/0195-match-approval-steps-on-released-measures.md)). A measure is something the
owner of the subject type states beside the amount, such as `discount_percent` of a quotation; the
composition root names each type with its measures, and a step on another measure is refused. A measure a
request does not state counts as met, so a gap asks for an approval. The request keeps its measures as
submitted, and its owner accepts the approval only for exactly those (`standsFor`). A decision may carry a
reason, which the step keeps, and a rejection must (`ApprovalReasonRequired`).
A request copies the steps that cover it when it is submitted and they are decided in order;
a rejection ends the request. The requester decides no step, nor does anyone the document's owner names as
a contributor, such as who drafted it when somebody else submits; and one person decides only one step of
a request. Each holds through a delegation too. A policy is accepted only for a subject type whose
owner asks for approval; the composition root names those types. Reading policies needs
`approvals.policy.read`, and a type listed without steps needs no approval.

A request stores the legal entity of its document, which the document's owner gives, and a step is decided
by a holder of its capability in that entity or in the whole tenant
([ADR-0187](../decisions/0187-limit-role-grants-to-a-legal-entity.md)). A request without a legal entity
needs a tenant-wide holder. The same entity decides for whom a resolver names, for a delegator, for the
simulation of a draft, and for what `GET /approvals/my-day` shows; reading requests is limited in the
same way. A step that names a legal entity itself is refused at configuration.

A policy has a general table of steps, and a legal entity may have its own
([ADR-0302](../decisions/0302-set-approval-levels-inside-the-approval-step.md)). The own table counts alone for the
documents of that entity; it has its own draft, simulation, and history, and
`POST /approvals/policies/{subjectType}/legal-entities/{legalEntityId}/follow-general` takes it away. Every limit says its
currency: the base currency of the entity for an own table, and for the general one the currency that all entities
share or the one that is stated. An owner states the currency of its document, or null for a document that is always in the
base currency. An amount in another currency is converted with the latest rate on or before the entity's day, and the
request keeps what the document said and the rate (`converted`). Without a rate the command fails with
`ApprovalRateMissing`. `standsFor` compares what the document says and not the converted amount, so a later rate takes no
approval away. A simulation uses the rate of the day each request was submitted.

A step may also name a resolver, an Approvals extension point that answers which members may decide
it for one request ([ADR-0174](../decisions/0174-narrow-approval-steps-with-resolvers.md)). Resolvers
narrow and capabilities decide: a member decides a resolved step only if they are in the answer, or
are a delegate in force of someone in it, and hold the step's capability at decision time. The answer
is frozen on the request step with the resolver's name at submission. If no member qualifies, the
step fails closed as a "no approver resolved" exception, never falling back to all capability
holders. The request stays pending and says so (`noApprover`); the next detection run opens a
situation for it, before it is late too, and puts it in the inbox of the holders of
`approvals.policy.configure`. A holder may re-run the resolver after the cause is fixed: each run is
kept, and it is refused while someone can still decide, so a request in flight never moves to another
approver. A policy may also name one team that is told with them
(`PUT /approvals/policies/{subjectType}/exception-team`), which changes who hears of an exception and never who
decides. `team:<id>` names the active members of a team, and `direct_manager` the requester's manager from
the tenant membership ([identity-and-principals.md](./identity-and-principals.md#provisioning-and-deprovisioning))
and does not climb further. Steps without a resolver are used as soon as they are configured. Steps
with one wait as a draft that never changes, while the policy in use stays; configuring again
replaces the draft. A draft cannot be activated until a simulation of it has replayed Approvals' own
requests of the last 90 days; the activation records which one.

A step takes one decision, or with `agreement: "all"` an approval of everyone its resolver named, which is
why it needs a resolver ([ADR-0195](../decisions/0195-match-approval-steps-on-released-measures.md)). They agree in
any order, a delegate agrees for one of them, and one rejection ends the request. The step shows who agreed
and who is awaited. Members who asked, took part, or decided an earlier step are not waited for. When one who
is awaited can no longer decide, the step is a "no approver resolved" exception; naming the members again
keeps the agreements already given and passes the step when nobody else is named.

Each step may wait a number of working days (`withinDays`, two when the policy says nothing), counted in the working
hours of the document's legal entity ([ADR-0218](../decisions/0218-give-each-approval-step-a-deadline.md)). Its clock
starts at the submission or at the approval of the step before, and `dueAt` is stored then. A late step opens a
situation in the flow of its document and tells whoever can decide it now. Nothing is decided because time passed.

The requester may withdraw a pending request, for as long as they are an active member
(`POST /approvals/requests/{id}/withdraw`). The request, its steps, and its decisions stay as history,
and it no longer counts for its subject. The subject's owner then submits a new one, which takes the
amount, policy, and approvers of that moment, starts at the first step, and starts the waiting time
used for escalation again. Nobody who asked for the subject before decides the new request. A rejected
or approved request cannot be withdrawn.

Whoever decided a step may take that decision back until something used it
(`POST /approvals/requests/{id}/decision/withdraw`,
[ADR-0276](../decisions/0276-let-an-approver-take-back-a-decision-until-it-is-used.md)): the next step was decided, or
the owner of the document acted on it. An owner that acts on an approval calls `useDecision` in that same
transaction, after its own checks, and refuses when it returns false. The step then waits again with the due time it
had, and `takenBack` keeps what was decided.

`GET /approvals/my-day` gives a person the steps they decided on a date in the tenant's time zone and
the requests they could decide now, judged by the same rules as a decision. It is a view of one
person's day and closes nothing ([ADR-0161](../decisions/0161-place-work-outside-flows-by-its-access-pattern.md)).

An approver may delegate one capability they hold to one other user for a range of days (UTC). The
delegation is created and revoked, never edited or deleted; it is not transitive; and it works only
while and where the delegator still holds the capability, so someone who holds it for one legal entity can
delegate it and the delegate decides only there. A decision made through it records the delegate and
the delegator ("on behalf of"). Approvals owns this; it is not a grant.

High-risk workflows must preserve actor, initiator, delegation, capability, scope, and approval
history. Approval completion must be conditional or otherwise protected against duplicate or
unauthorized completion.

### AI recommendations are not principals or approvals

A model, provider, prompt, embedding, confidence value, or recommendation is not a tumaata principal
and cannot receive an implicit `AgentPrincipal` identity. An AI adapter may use an explicit
least-privileged service principal to read approved context or create a draft, but that identity
does not acquire domain mutation, approval, delegation, or Separation-of-Duties authority.

Authorization distinguishes three decisions:

```text
observation
  -> may this principal read the scoped evidence now?
review
  -> may this reviewer assess and accept this exact recommendation?
execution
  -> may this execution principal invoke this exact owner command now?
```

Each stage revalidates current tenant membership, scope, object relationship, domain policy,
Separation of Duties, actionability/expiry, and any required admission. A process definition or
model output cannot grant a capability, widen scope, choose an approver, satisfy SoD, or replace the
current actor. A proposed action reaches the owning public command, which remains authoritative for
business validation, idempotency, transaction, audit, and typed failure behavior. Detailed evidence
binding and unknown-outcome handling are owned by
analytics-architecture.md and
[`process-studio.md`](./process-studio.md).

## Audit and Explainability

Every high-risk authorization decision records safe, tenant-scoped evidence:

```text
principal and principal kind
tenant
capability
resource
scope result
relationship result
domain policy result
SoD result
decision
reason
policy/grant version
provider consistency evidence
request, correlation, and causation identifiers
timestamp
```

The public response may expose a user-safe reason such as `APPROVAL_LIMIT_EXCEEDED` or
`SEGREGATION_OF_DUTIES`. It must not expose raw SQL, credentials, provider tuples, private policy
expressions, or sensitive resource-existence signals.

Domain-owned business history remains the authority for business facts. Authorization decision
evidence follows the audit boundary in ADR-0037 and does not replace owner-local history.

### Why a rule changed

A rule that a company sets changes only with a reason
([ADR-0277](../decisions/0277-keep-why-a-rule-changed.md)). Its owner calls `changeRule`, which keeps the value before, the
value after, who, when, the reason, and an optional `https` link in the transaction of the change. Changes of one rule wait
for each other, and saving the same value keeps nothing. `GET /rule-changes` lists the newest 100, by kind of rule, subject,
legal entity, and words of the reason; it shows the kinds whose read capability the caller holds, where they hold it. The
rows are never changed or deleted.

It covers approval policies, their exception team, bill tolerances, look-alike rules, reminder policies, duty rules, the
access policy, the sign-in rules, payment terms and who has which, inspection rules, and service targets.

## Performance and Query Safety

Relationship traversal may help build projections, but the hot request path uses the precomputed
permission matrix and bounded indexed scope/object checks. List and search queries must push tenant
and scope restrictions into the owner-controlled query path or use a bounded candidate/batch check;
they must not fetch all rows and filter unauthorized records in application memory.

A projection-safe query path has its own authorization budget and explicit revocation/freshness
contract. If current access cannot be proven by the selected RelationshipEngine, it fails closed or
uses a separately declared authoritative path.
