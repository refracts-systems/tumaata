# ADR-0217: Keep the Facts of a Lot

- Status: Accepted
- Implementation: Implemented
- Implemented in: `7e3790ce` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0131 (decision 2: a lot had only an expiry date, and a second one was ignored)
- Compatible with: ADR-0140, ADR-0196, ADR-0210, ADR-0213
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0226 (a fourth fact)
- Changes: `erp/modules/inventory/RULES.md`, `docs/proposals/depth-foundations.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Inventory rules: [`../../erp/modules/inventory/RULES.md`](../../erp/modules/inventory/RULES.md)

## Context

The expiry date of a lot decides whether it may leave (ADR-0140) and which lot leaves first (ADR-0213). Two things
were wrong with it.

- A second receipt of the same lot could name another date. The date was dropped without a word, and the person who
  typed it believed that it was stored.
- A date that was typed wrong stayed for ever. A lot could be refused that was still good, or shipped although it was
  not.

A recall also names a lot as the supplier numbers it. When a company uses its own codes, that number had no place.

## Decision

1. **A lot has three facts besides its code:** the expiry date, the production date, and the supplier's number.
   They are the same in every warehouse, and each may be unknown.
2. **The first receipt records them. A later one may not contradict them.** It is refused, and the message says what is
   recorded. Which of the two is right is a question for a person, not for the order of arrival.
3. **A fact that is not known is not filled in by a later receipt either.** The units that are already there would get
   an expiry date that nobody read from their label.
4. **A correction is a record of its own:** what the facts were, who changed them, and why. It holds for every
   warehouse at once. The database refuses a change without one.
5. **Correcting has its own capability, for the whole tenant.** Whoever can move the expiry date can make old goods
   leave. It is in no role template, so that a company gives it on purpose.
6. **The supplier's number need not be unique.** One delivery of the supplier can be split over several of our lots,
   and two suppliers can use the same number.

## Alternatives

- **Let the latest receipt win.** A typing mistake would change goods that were checked before.
- **Open a new lot when a fact differs.** Two lots would have the code that is printed on one label.
- **Free attributes per item, as other systems have for batches.** They would be stored, but nothing could rely on
  them. A further fact is added when a rule or a report uses it.

## Consequences

- A receipt that used to pass can now be refused. That is the case in which a date was lost before.
- A reservation of a lot stays when its date is corrected to an earlier one. The delivery then refuses it.
- The import of opening stock from a file names only the expiry date. The other two are added by a correction.
- There is no screen for corrections yet.

## Validation

`erp/modules/inventory/tests/lot-facts.postgres.test.ts`: receipts that agree, say nothing, or differ, a search by the
supplier's number, a correction, a repeated one, one without the right, and changes in the database without a record.
