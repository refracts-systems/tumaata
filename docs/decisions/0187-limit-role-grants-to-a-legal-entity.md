# ADR-0187: Limit Role Grants to a Legal Entity

- Status: Accepted
- Implementation: Partial (role grants; reads; commands of the modules; approvals; KPIs,
  consolidated reads, and situations)
- Implemented in: `a538fe63` (2026-12-24), `46cc6012` (2026-12-24), `360fb2fd` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0170 (decision 1: which grants carry a scope, and which scopes exist first)
- Compatible with: ADR-0006, ADR-0021, ADR-0128, ADR-0130, ADR-0162, ADR-0171, ADR-0185
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0199 (decision 1, a grant covers the tenant or one legal entity)
- Changes: `docs/architecture/authorization.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../architecture/authorization.md`](../architecture/authorization.md#scope)
> - Access models: [`./0170-combine-capability-roles-relationships-and-typed-policies.md`](./0170-combine-capability-roles-relationships-and-typed-policies.md)
> - Approval steps and delegation: [`./0128-adopt-tiered-approvals-and-delegation.md`](./0128-adopt-tiered-approvals-and-delegation.md)
> - Units and consolidated reads: [`./0130-adopt-organization-units-and-read-only-consolidation.md`](./0130-adopt-organization-units-and-read-only-consolidation.md)
> - Partial scope on screen: [`./0162-keep-scope-per-tab-and-order-perlu-tindakan-by-ownership-and-urgency.md`](./0162-keep-scope-per-tab-and-order-perlu-tindakan-by-ownership-and-urgency.md)

## Context

A tenant can hold several legal entities. Every grant covers the whole tenant, so a bookkeeper hired
for one company of a group can read and post for all of them. ADR-0006 and ADR-0170 promise scoped
grants, but a narrower grant is refused today, because no check says in which legal entity it acts.

More than fifty files check a capability. They cannot all change at once, and a check that ignores the
scope of a grant would turn a narrow grant into a tenant-wide one without anyone noticing.

Invoices, bills, and payments always store a legal entity. Sales customers,
quotations, sales orders, purchase orders, and journal entries may have none: some predate the column,
and a purchase order, or a sales order made without a quotation, records its entity only when it is
confirmed. Products, parties, price lists, tax
codes, and exchange rates belong to the tenant.

## Decision

### Grants

1. **A role grant covers the whole tenant or one legal entity.** One entity per grant; three entities
   are three grants. A grant to a team works the same way. Existing grants stay tenant-wide. A legal
   entity created later is covered only by tenant-wide grants.
2. **A direct capability grant stays tenant-wide.** It exists for setup. Limited access is given with a
   role, which has a reason, an end date, and a history.
3. **The capability catalog says which capabilities can be limited.** A capability about a shared
   record, such as a product or a party, or about identity and authorization itself, cannot be. Giving
   a role for one legal entity is refused when the role holds such a capability, and the refusal lists
   them. Adding such a capability to a role that has a limited grant in force is refused the same way.
   A person who also needs shared records gets a second, tenant-wide role for them.

### Checks

4. **A check that names no legal entity accepts only a tenant-wide grant.** A check that names one
   accepts a tenant-wide grant or a grant for that entity. Code that has not changed yet therefore
   refuses a limited grant and never widens it. The list of holders of a
   capability follows the same rule. The checks against granting to oneself do the opposite: a limited
   grant counts as having the role, so its holder cannot add a capability to that role. The list of a
   person's capabilities and the explanation of why they may act show a limited grant with its legal
   entity, never as tenant-wide.
5. **A capability becomes limitable only when its whole path is ready.** A command that calls another
   module as the same person needs that module's checks to name the legal entity too. The change that
   marks a capability in the catalog has a test in which a person limited to one entity is refused in
   another.
6. **The legal entity comes from the stored record.** Only a command that creates something, and a read
   that asks for an entity, take it from the request. A command that changes a record reads the record's
   entity and checks it in the transaction that changes it.
7. **A record without a legal entity needs a tenant-wide grant.** No entity is guessed from its
   customer or its lines, neither in a list nor for one record. A module therefore stores the entity
   from the first draft before its capabilities become limitable; otherwise a limited person could not
   open the draft they just made.
8. **A command that touches two legal entities needs the capability in both.**

### Lists and totals

9. **A list is filtered; a request for a forbidden entity is refused.** Authorization answers a list with
   "the whole tenant" or the set of entities in which the person holds the capability. An empty set is a
   refusal. The owning module applies the set inside its query, so counts, totals, and page cursors
   cover the same rows.
10. **A total names what it covers.** The response lists the legal entities it counted and says when
    the person sees only a part, so that the screen can say so (ADR-0162 decision 3). It does not
    reveal how many others exist. A consolidated read marks an entity the person may not read as left
    out, never as zero (ADR-0130 decision 3).

### Approvals and evidence

11. **An approval step looks for holders in the document's legal entity.** A request then stores that
    entity, which it does not do today. A delegate decides only where the delegator could. Steps that
    name a scope stay refused until this is built.
12. **A decision says how far it reaches.** The answer to "what may I do" and the decision itself name
    the legal entity, or the whole tenant.

### Order of work

13. **Reads before commands, one module at a time.** First Authorization together with the ledger
    reports, which always name one entity. Reading an exchange rate uses the same capability today and
    is a shared record, so it gets its own capability first. Then the reads of Billing and
    Settlement, then Sales and Procurement, then commands in the order in which they call each other,
    then Approvals, then the KPIs and the situations. Each step ships on its own.

Not decided here: grants for a warehouse, a branch, or an organization unit, and Separation of Duties
per legal entity. Warehouse comes next, then branch. A unit grant keeps the meaning ADR-0130 gives it,
the legal entities under the unit.

## Alternatives Considered

- **Let every check accept a limited grant until its module is ready.** The person could work sooner,
  but in every legal entity, which is the opposite of what the administrator asked for.
- **Drop the capabilities that cannot be limited when the role is given.** Fewer refusals, but the role
  then grants less than it says, and nobody is told.
- **Let a limited role read shared records of the whole tenant.** Convenient for a sales clerk who needs
  products, but a grant for one company would then quietly reach further. Two grants say it openly.
- **A list of entities on one grant.** Changing the list would rewrite an existing grant. Separate
  grants keep the reason, the end date, and the revocation of each.
- **A general scope table for every kind of scope now.** No warehouse or branch check exists that would
  use it.
- **Refuse a list when the person may see only some entities.** Safe, but a bookkeeper of one company
  could then open no list without choosing it first.
- **Guess the entity of an old order from its customer.** The answer could differ between the list and
  the record, and would change when the customer changes.

## Consequences

- During the work, most roles cannot be limited yet, and the refusal says which capabilities stand in
  the way.
- Administrators keep two kinds of roles: work in one legal entity, and shared records.
- Old orders without a legal entity disappear from the lists of limited people. A tenant that wants them
  back must record the entity; no command does that yet.
- Authorization is part of the framework and does not know legal entities. It learns that one exists
  through a port that Party answers.
- The grant query gains a column, and each reader of it needs a test, because a forgotten one would
  widen access.

## Validation

- A person limited to one legal entity is refused, by the unchanged check, everywhere else in the
  tenant.
- For each limitable capability: allowed in the entity, refused in another, refused for a record without
  an entity, and allowed everywhere with a tenant-wide grant.
- A list, its count, and its total cover the same entities.
- A revoked, expired, or suspended limited grant stops at once, as today.
- Nobody limits, widens, or gives a grant to themselves by naming a legal entity. A person who holds a
  role for one entity only cannot add a capability to it.

## Implementation status

Partially implemented as of 2026-12-24. The current rules are in
[`authorization.md`](../architecture/authorization.md#roles-today).

- [x] Limited role grants, the two checks, and the capability catalog (decisions 1 to 5)
- [x] The ledger reports, with a separate capability for exchange rates (decision 13). Whoever could read
      rates through the ledger keeps that right. The migration therefore adds the rate capability, which
      cannot be limited, to every role that reads the ledger: to give such a role for one legal entity,
      take that capability out of it first, or make a separate role.
- [x] The decision, the session, and the explanation of access name the legal entity (decision 12)
- [x] The set of entities that filters a list (decision 9)
- [x] The refusal of a role that cannot be limited names the capabilities, also over HTTP (decision 3)
- [x] Reads of Billing and Settlement. Sending an invoice and its render worker still need
      `billing.document.read` for the whole tenant.
- [x] Reads of Sales and Procurement. Their drafts store the legal entity (decision 7), and a supplier
      account keeps the one of its Party relationship. Customer custom fields still need a tenant-wide grant.
- [x] Ledger and stock commands, which the other modules call. A warehouse gives stock its legal entity.
      The older journal command names no legal entity and still needs a tenant-wide grant. A serial that left has no warehouse, so
      only a tenant-wide reader finds it.
- [x] Commands of Billing and Settlement. Sending an invoice, a capability of Communication, still needs a
      tenant-wide grant.
- [x] Commands of Sales and Procurement, with the process module and the revenue journal of an order. A
      customer without a Party has no legal entity, and price lists, customer groups, and custom fields
      are shared, so these need a tenant-wide grant. So do the recovery commands of the process module
      and the revenue journal of the inactive ledger cutover.
- [x] Approval steps in the document's legal entity (decision 11). Requests made before it have none and stay
      with the tenant-wide approvers. A step that names a legal entity is still refused: neither this ADR
      nor ADR-0128 says whether it selects the documents of that entity or the place where the approver
      holds the capability, and nobody has asked for it. The delegations of others are listed only for a
      tenant-wide reader.
- [x] KPIs, consolidated reads, and situations (decision 10). Detecting situations, and reading or resolving
      the e-mails of an escalation in Communication, still need a tenant-wide grant.
- [x] Tickets of the Helpdesk extension. Incidents group tickets of any legal entity and still need a
      tenant-wide grant.
