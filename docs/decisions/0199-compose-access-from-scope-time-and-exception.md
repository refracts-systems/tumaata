# ADR-0199: Compose Access from Scope, Time, and Exception

- Status: Accepted
- Implementation: Partial
- Implemented in: `688c8a56` (2026-12-24), `4d5293a7` (2026-12-24), `b604cbd7` (2026-12-24), `965f24b0` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0187 (decision 1, a grant covers the tenant or one legal entity); ADR-0191 (decision 2, no blocking)
- Compatible with: ADR-0169, ADR-0170, ADR-0171, ADR-0185
- Amended by: ADR-0223 (how a grant starts), ADR-0225 (what a reviewer sees), ADR-0245 (asking for emergency access and
  what was done with it)
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/authorization.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - How the foundations fit together: [`../proposals/depth-foundations.md`](../proposals/depth-foundations.md)
> - Current rules: [`../architecture/authorization.md`](../architecture/authorization.md)
> - Grants per legal entity: [`./0187-limit-role-grants-to-a-legal-entity.md`](./0187-limit-role-grants-to-a-legal-entity.md)
> - Conflicting duties: [`./0191-report-conflicting-duties-before-blocking-them.md`](./0191-report-conflicting-duties-before-blocking-them.md)

## Context

Board E11 asks for five things: access per warehouse or branch, a periodic review, emergency access, role
templates, and a decision on conflicting duties. Built one by one they become five mechanisms that each
answer "may this person do this?" in their own way.

## Decision

1. **There is one answer, and it comes from grants.** A grant is who, which role, where, and from when to
   when. Everything below creates, ends, or comments on grants. Nothing adds a second way to be allowed.
2. **"Where" grows by one step at a time: warehouse, then branch.** The rules of ADR-0187 apply: the place
   comes from the stored record, a list is filtered, a direct request is refused, and a total says what it
   left out. A warehouse grant covers only capabilities whose whole path names the warehouse. It gives no
   right to the stock value of the legal entity.
3. **Emergency access is a short grant to a named person.** It has a reason, at most the hours the tenant
   allows (4 by default), and a review by someone else afterwards. There is no shared account. It lifts no
   business rule: a closed period stays closed, and nobody approves their own request.
4. **A review asks a question about grants that exist.** A campaign takes a list of them at one moment. The
   direct manager answers keep, remove, or ask; the administrator answers where there is no manager;
   nobody reviews themselves. The reviewer sees where the access comes from, its end date, and its
   conflicts. Quarterly by default.
5. **Silence is not an answer.** A grant nobody reviewed is escalated and shown as "not reviewed". It is
   not removed by itself, because one absent manager could stop a warehouse, and it is never shown as kept.
6. **A conflict of duties stops the grant.** It can go on with an exception that has a reason, an owner
   other than the recipient where the tenant has one, an end date, and the legal entity. When the
   exception ends, the conflict returns to the report and to its owner; the grant does not vanish in the
   middle of a working day. Rules are off until a tenant names pairs (ADR-0191 decision 1).
7. **The report compares people; a second check compares documents.** The same person entering a bank
   account and paying it is found on the document, also when an exception allowed both rights.
8. **A role template is copied, not linked.** tumaata ships templates with the capabilities and suggested
   conflict pairs. A copy belongs to the tenant. A new version shows the difference, and an administrator
   accepts each addition; an update never widens access by itself.
9. **Sign-in uses OpenID Connect** (ADR-0169), tested first with the provider of the pilot. Holders of
   step-up capabilities need a second factor. Identity says who someone is and never what they may do.

## Alternatives Considered

- **Remove what nobody reviewed.** Microsoft Entra offers it and warns that it can remove everyone's
  access. Not the default; a tenant setting can come later.
- **A role per warehouse.** Rejected by ADR-0187: roles would multiply by places.
- **A break-glass account.** Rejected: a shared account cannot answer who did it.
- **Block without exceptions.** Rejected by ADR-0191: a small company has one person for both duties.

## Consequences

### Positive

- One explanation, "allowed by this grant, here, until then", covers normal, emergency, and exceptional
  access.
- Branch, department, or project can follow warehouse without a new concept.

### Negative

- Each capability must have its whole path checked before it can be limited to a warehouse.
- An exception that ends asks for work from a person.

## Validation

- A person limited to one warehouse is refused in another of the same entity, by list, by direct link, and
  through a transfer that touches both.
- An emergency grant ends by itself, and an action under it names the person and the grant.
- A conflicting grant without an exception writes nothing, also through a team or a changed role.
- A review that nobody answers changes no access.

## Implementation status

Partial as of 2026-12-24. The current rules are in
[`authorization.md`](../architecture/authorization.md).

- [x] Emergency access: hours per tenant, uses, and a review (decision 3)
- [x] A conflict of duties stops the change, and exceptions with an owner and an end date (decision 6)
- [x] The owner of an exception told before and after it ends (decision 6,
      [ADR-0202](./0202-let-owners-contribute-situation-types.md))
- [x] The check that compares documents (decision 7): `SET-PAYEE-1` of the
      [Settlement rules](../../erp/modules/settlement/RULES.md)
- [x] Grants for a warehouse (decision 2)
- [ ] Grants for a branch (decision 2). No document or warehouse names one of the
      branches that Party keeps, so nothing could be checked against it
- [x] Review campaigns (decisions 4 and 5)
- [x] Someone told that a review is due or that items are unanswered (ADR-0202)
- [x] Role templates and suggested duty pairs (decision 8)
- [ ] Sign-in with the provider of the pilot (decision 9), which needs that provider

Decided while building:

- An exception for one legal entity does not cover somebody who holds both duties in the whole tenant.
- A rule made after the grants reports the conflicts it finds and stops nothing, so a tenant can turn rules
  on without stopping its work first.
- Emergency access needs an exception as well when it opens a conflict. A quick grant is not a way around the
  rule, and the exception takes the same administrator one more step.
- The document check asks for something a person can do: compare the account with what the supplier sent. SAP
  holds a payment back until a second person confirms such a change; tumaata tells first, because a company
  with one bookkeeper must still be able to pay. Holding back can follow as a setting on the same fact.
- A manager answers without a capability, because the manager link already says whose access it is. The
  answer ends access and never gives any.
- A person's direct grants are one question, because they carry no reason or end date to judge one by one.
- A transfer needs the capability in both warehouses, because it changes both. Either side is enough to see
  it, so goods on their way to a warehouse are no surprise there.
- A grant for a warehouse does not post journals. The books belong to the legal entity, so warehouse staff
  hold a second small role there, and templates that mixed the two are split.
- An exception for a legal entity covers its warehouses; there is none for one warehouse, because a conflict
  accepted for a company is not worth a list per warehouse.
- An addition that is not accepted counts as declined and moves to what the copy leaves out, so the same
  question does not come back with every version.
