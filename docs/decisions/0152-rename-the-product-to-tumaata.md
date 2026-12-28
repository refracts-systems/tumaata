# ADR-0152: Rename the Product to tumaata

- Status: Accepted
- Date: 2026-12-03
- Implementation: Implemented
- Implemented in: `39f30e5e` (2026-12-03)
- Amends: ADR-0143 (decision 6, the mark)
- Compatible with: ADR-0127, ADR-0142, ADR-0144
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0153 (decision 5), ADR-0158 (the design system has no fixed name),
  ADR-0246 (decision 4, the mark)
- Changes: `docs/design/DESIGN.md`, `docs/architecture/design-system.md`,
  `docs/product/vision.md`, `README.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The owner's statement of the name: [`../product/name.md`](../product/name.md)

## Context

The product was named RITSEI, from the kanji 律 and 整. The owner judged that a name which always
needs explaining does not belong to its users, who work in Indonesian companies.

## Decision

The owner decided on 2026-12-03.

1. The product, repository, and project are named **tumaata**, from Javanese *tumata*, "set in
   order". The owner cites the entry *tata* in the online Javanese–Indonesian dictionary of Balai
   Bahasa Daerah Istimewa Yogyakarta. The added "a" is brand stylization.
2. The name is written in lowercase, also at the start of a sentence. Code constants may be
   uppercase and type names capitalized.
3. The tagline stays "Order, by design". The design system stays Kontainer.
4. The 律整 stamp is replaced by the letter "t" in a container frame, also used as the stamp on a
   posted document. This amends ADR-0143 decision 6.
5. The rename lands in two changes. This one covers prose, interface text, package names, type and
   service names, file names, and the repository. Names that live outside git or travel on the wire
   keep their old spelling until the second: `RITSEI_*` environment variables, database names,
   roles, and settings, browser storage keys, the `x-ritsei-*` headers, OIDC audience and client ids,
   the `ritsei-pdfnative` renderer version, the system sender id, and container and volume names.
6. Applied migrations, vendored files, and recorded build artifacts are not rewritten.

Earlier ADRs have the new name in their text and file names. Their decisions are unchanged.

## Alternatives Considered

- **Keep RITSEI.** Rejected for the reason in Context.
- **Rename every identifier at once.** Rejected: it would require new database migrations, renamed
  roles, and edited environment files together with a text change.

## Consequences

### Positive

- The name is close to the language of its users and needs less explaining.

### Negative

- Both spellings exist until the second change.
- Open branches conflict with the renamed files and must apply the same replacement.

### Risks

- No logo or mark asset exists in the repository yet.
- Trademark, domain, and package-name availability were not checked.

## Validation

All checks pass on the renamed tree, and a search for the old name returns only the names listed in
decision 5, the exclusions of decision 6, and historical statements.

## Related Documents

- [ADR-0143](./archive/0143-finalize-kontainer-typography.md)
