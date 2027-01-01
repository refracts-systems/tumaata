# ADR-0308: Turn Changes On by Company and Rehearse Upgrades

- Status: Accepted
- Implementation: Implemented
- Date: 2027-01-01
- Amends: None
- Compatible with: ADR-0094, ADR-0136, ADR-0277, ADR-0307
- Supersedes: None
- Superseded by: None
- Changes: `docs/operations/upgrading.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Versions and channels: [`./0307-publish-one-version-in-channels-with-its-build.md`](./0307-publish-one-version-in-channels-with-its-build.md)
> - How to upgrade: [`../operations/upgrading.md`](../operations/upgrading.md)
> - Why a rule changed: [`./0277-keep-why-a-rule-changed.md`](./0277-keep-why-a-rule-changed.md)

## Context

An upgrade does two things at once: it changes the program, and it changes how people work. A warehouse that finds a new step on
Monday morning stops. And an upgrade that fails halfway, or quietly changes a balance, is worse than none.

Oracle delivers such changes turned off, each with a day on which it turns on. Dynamics 365 asks customers to turn on new
features, and applies an update to a test environment before production.

## Decision

1. **A change to existing work comes turned off.** The owning module declares it in its manifest as a feature: a name, what will be
   different at work, the day it was delivered, and the day it is on for all. New work that nobody has to use needs no feature.

2. **The company turns it on, with a reason.** Until the day for all it can also go back. Each choice is kept in the history of ADR-0277.

3. **From the day for all it is on for everybody,** so the old way can leave the code. The day is in the notes of the version that
   delivers the feature, and is not moved forward.

4. **A company that starts after the delivery has the feature on.** It never knew the old way.

5. **The server decides, not the screen.** The owning module asks inside its command. Documents made while a feature was on stay valid when
   it is turned off.

6. **An upgrade is rehearsed on a copy of the data.** The rehearsal runs the real migrations and compares before and after: no table loses
   rows, and account balances, stock, and open invoices are the same. It writes a report.

7. **A released build asks for that report.** Its migrator refuses to upgrade a database with companies unless the rehearsal was of the
   same upgrade, found nothing, and is at most 14 days old. Development upgrades directly.

## Alternatives Considered

- **A setting for each change.** Settings stay forever, and each doubles what has to be tested. A feature has an end.
- **Features by person or by percentage.** Good for a website. In an ERP two people on one order would follow different rules.
- **A copy made by the migrator.** PostgreSQL can copy a database only while nobody uses it. Restoring last night's backup gives the copy,
  and proves that the backup works.
- **A rehearsal that is only advice.** It is skipped on the day it matters.

## Consequences

- While a feature is optional, its module carries and tests both ways. So few are declared, and each ends.
- An upgrade that moves rows or changes a balance on purpose is reported too. Its notes have to explain it, and the check of that version
  has to know it.
- The rehearsal needs room for a second copy of the data.
- No screen shows features yet. `GET /features` and `PUT /features/:feature` are ready for it.

## Validation

`framework/modules/features/tests/features.postgres.test.ts` covers who may turn what on, and when.
`erp/runtime/migrator/rehearsal.postgres.test.ts` covers the report and every reason to refuse.
