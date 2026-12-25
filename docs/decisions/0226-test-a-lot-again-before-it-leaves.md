# ADR-0226: Test a Lot Again Before It Leaves

- Status: Accepted
- Implementation: Implemented
- Implemented in: `4033fab3` (2026-12-25)
- Date: 2026-12-25
- Amends: ADR-0217 (decision 1: a lot had three facts), ADR-0213 (which lots are passed over)
- Compatible with: ADR-0140, ADR-0195, ADR-0197, ADR-0199
- Supersedes: None
- Superseded by: None
- Changes: `erp/modules/inventory/RULES.md`, `extensions/quality/RULES.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Inventory rules: [`../../erp/modules/inventory/RULES.md`](../../erp/modules/inventory/RULES.md)
> - Quality rules: [`../../extensions/quality/RULES.md`](../../extensions/quality/RULES.md)

## Context

A lot had one date that ends its use, the expiry. Raw materials, chemicals, and ingredients often have another one:
the day after which a sample is tested, and the lot goes on when it still passes. For a drug substance the guidelines
of ICH call it the re-test date. After it the lot can be examined and used further, while nothing makes a product good
after its expiry ([gmp-compliance.org](https://www.gmp-compliance.org/gmp-news/shelf-life-vs-retest-date-whats-the-difference)).

A company could only write that day as the expiry and correct it after each test. The record then says that the
first date was wrong, which it was not, and that person can move real expiry dates too.

SAP keeps a next inspection date per batch. A report that runs on a schedule moves the units of a batch that is due
from usable to inspection stock, and the usage decision can set the next date
([SAP](https://learning.sap.com/courses/applying-sap-s-4hana-quality-management/recurring-inspections-for-batch-managed-materials_a090c963-bd0a-47d6-894a-c7a76affc8de)).
Until that report runs, a batch that is due can be used.

## Decision

1. **A lot has a fourth fact: the last day it may leave without being tested again.** The receipt names it, like the
   others, and it lies between production and expiry.
2. **The date itself stops the lot.** After it, a delivery, a reservation, and a fulfilment are refused with a failure of
   their own, `LotRetestDue`. No job has to run first, and the units do not change their condition. What an expired
   lot may still do, such as go back to the supplier, this one may too.
3. **A test moves the date, and only forward.** That is a change with a reason, in the same history as corrections, and it
   names the inspection that tested the lot. An earlier date is a correction, and needs that right.
4. **The decision of an inspection can carry the next date.** It then holds for each lot with accepted units, in every
   warehouse: what was tested is a sample of the lot. When a second function has to release the decision, the date
   moves after the release.
5. **Moving the date has its own capability, for the whole tenant.** Whoever inspects goods in one warehouse does not
   decide for all of them because of that. It is in no role template.
6. **A proposal passes over a lot that is due on the day the goods leave,** and names its date. Lots can be listed by the
   day until which they have to be tested, which is the work list of a laboratory.
7. **There is no best-before date beside the expiry.** Nothing would follow from it: the days a customer
   still wants are a question of the request (ADR-0213), and a lot that must not leave has an expiry.

## Alternatives

- **Move due units to inspection with a job.** The lot would be usable until the job ran, in each warehouse apart, and
  reservations would be changed by a clock.
- **Compute the date from an interval of the item.** The next date comes from what the test found, and an
  interval would hide that. It can fill in a suggestion later, without a change to what a lot records.
- **Use a hold of the lot (ADR-0197).** A hold says that something is wrong. Here nothing is known yet.

## Consequences

- Nothing changes for a lot without the date, which is every lot recorded before.
- Whoever corrects a lot states this fact with the others.
- A reservation made in time is refused at the fulfilment when the date has passed. The test comes first.
- The import of opening stock does not name the date. A correction adds it.

## Validation

`erp/modules/inventory/tests/lot-facts.postgres.test.ts`: the order of the dates, delivery, reservation, and fulfilment on
the day and after it, proposal, work list, a renewal, one that shortens, and one without the right.
`tests/chains/quality-inspections.postgres.test.ts`: a decision that renews the lot, and one that may not.
