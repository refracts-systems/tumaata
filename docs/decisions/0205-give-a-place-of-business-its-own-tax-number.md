# ADR-0205: Give a Place of Business Its Own Tax Number

- Status: Accepted
- Implementation: Implemented
- Implemented in: `67349ce9` (2026-12-24)
- Date: 2026-12-24
- Amends: ADR-0028 (the free-text tax registration of a branch is a note only)
- Compatible with: ADR-0016, ADR-0111, ADR-0172, ADR-0199
- Supersedes: None
- Superseded by: None
- Changes: `docs/proposals/open-findings.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Indonesian localization: [`./0111-sequence-localization-id-on-public-contracts.md`](./0111-sequence-localization-id-on-public-contracts.md)
> - Branch metadata: [`./0028-complete-p0-identity-party-and-branch-metadata.md`](./0028-complete-p0-identity-party-and-branch-metadata.md)

## Context

An Indonesian tax invoice names two places with a NITKU each: where the seller delivers from, and where the
buyer receives. A NITKU has
[22 digits](https://www.pajak.go.id/index.php/system/files/2023-12/FAQ%20Terkait%20NITKU.pdf): the 16-digit NPWP
of the taxpayer and six digits that Coretax gives the place. A branch had one free text for it, and a
customer had nowhere to put one.

Other countries ask the same question with other answers. In Texas each place of business has its
[own permit](https://www.law.cornell.edu/regulations/texas/34-Tex-Admin-Code-SS-3-286). Japan numbers the company
only. So the place and its number are neutral, and the rule of the number belongs to a localization.

## Decision

1. **A registered place belongs to a party**, with a scheme, a number, a name, and the days it is valid. Our
   legal entity is a party too, so our places and a customer's are one kind of record.
2. **A branch points to a place of its own legal entity**, or to none. Two branches at one address share the
   place, because the authority numbers the address.
3. **The number never changes.** A place that moves or closes gets an end, and the new number is a new place.
   PostgreSQL refuses any other change, and a number that is already recorded.
4. **The localization judges the number** through the port that judges NPWP and NIK. A NITKU has 22 digits and
   starts with the NPWP of its party, which therefore has to be recorded first.
5. **We never make a NITKU.** It is copied from Coretax. A place without one stays without one.
6. **Adding and ending ask for the right to record a party's identifiers**; placing a branch asks for the right
   to configure a legal entity.
7. **The free text of a branch stays as a note.** No rule reads it. Its old values cannot be converted, because
   nothing says what they are.

## Alternatives considered

- **A NITKU column on the branch:** puts one country into a neutral module, and leaves out customers.
- **An identifier of the party with the place in its scope:** an identifier has no validity, and nothing would
  tie it to a branch.
- **A number per warehouse:** a warehouse is not always a place that the authority knows, and an office has
  none.

## Consequences

- A document that needs the number copies it when it is issued, since the place can end later.
- The place of an address in the contact book is not linked. Whoever makes a tax invoice chooses it.

## Implementation status

Implemented as of 2026-12-24 in Party and `extensions/localization_id`.

- [x] Registered places, their end, and the place of a branch, over HTTP (decisions 1 to 3, 5, 6)
- [x] The rule of a NITKU (decision 4)
