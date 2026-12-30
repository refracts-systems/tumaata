# ADR-0259: Refuse the Same Supplier Invoice Twice

- Status: Accepted
- Implementation: Partial
- Date: 2026-12-28
- Compatible with: ADR-0104, ADR-0117
- Amends: None
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0261 (decisions 1 and 5, chosen by each legal entity)
- Changes: `erp/modules/billing/RULES.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The bill that differs: [`./0260-post-a-bill-that-differs-and-hold-its-payment.md`](./0260-post-a-bill-that-differs-and-hold-its-payment.md)

## Context

A supplier sends an invoice by post and again by email, and two people enter it. Nothing compares the supplier's number, so
both are posted as long as the received quantity allows it. The second one is then paid.

SAP warns or refuses by company, reference, and date. Dynamics 365 has a setting that rejects a duplicate. Oracle does not
accept the same number of one supplier twice.

## Decision

1. **One legal entity has a supplier's invoice number once.** A second bill of the same supplier with the same number is
   refused and names the bill that has it. Capital letters and spaces make no difference.
2. **PostgreSQL keeps the rule,** so two people who post at the same moment cannot both succeed.
3. **Bills loaded at the cutover count too,** because the previous system has the same paper.
4. **The number is free again when its bill is credited in full.** That is how a wrong bill is entered again.
5. **A number that only looks alike is not refused.** It is a reason to look: the bill is posted and its payment is held
   (ADR-0260). It looks alike when the numbers are the same without punctuation and leading zeros, or when date and total are
   the same and the numbers differ in one character.

## Alternatives

- **A warning.** People learn to press it away, and the money is paid twice.
- **Compare the total or the date as well.** The same paper typed with another date would pass.
- **Refuse numbers that look alike.** Suppliers number their invoices one after another, so many real ones would be refused.

## Consequences

- Two bills that already share a number stay as they are; only the earliest one holds it.
- A supplier who starts again from one every year must have the year in the number, as Indonesian tax practice already asks
  for a number that can be told apart. Otherwise the person adds the year.

## Implementation status

- [x] The number held by one bill, also for opening items
- [x] Free again after a full credit
- [ ] The application, from January 2027
