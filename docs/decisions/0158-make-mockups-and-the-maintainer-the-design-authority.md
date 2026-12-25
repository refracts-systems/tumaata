# ADR-0158: Make Mockups and the Maintainer the Design Authority

- Status: Accepted
- Date: 2026-12-04
- Implementation: Implemented
- Implemented in: `fb2de60a` (2026-12-04), `fd008b19` (2026-12-04), `4346b28f` (2026-12-04)
- Amends: ADR-0152 (the design system has no fixed name)
- Compatible with: ADR-0077, ADR-0113, ADR-0142
- Supersedes: ADR-0056 (what ADR-0074 and ADR-0142 left), ADR-0076, ADR-0078, ADR-0090, ADR-0112,
  ADR-0127, ADR-0143, ADR-0146, ADR-0157
- Superseded by: None
- Amended by: ADR-0160 (the motion floor and a looping skeleton shimmer)
- Changes: `AGENTS.md`, `apps/web/AGENTS.md`, `docs/architecture/design-system.md`,
  `docs/architecture/frontend.md`, `docs/design/DESIGN.md`, `docs/design/tumaata/README.md`,
  `docs/documentation-boundaries.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../architecture/design-system.md`](../architecture/design-system.md)

## Context

Ten ADRs and about 6,000 words of design documents fixed visual values: text sizes, row heights,
radii, typefaces per role, easings. Moving the interface a few pixels toward an approved mockup took
a new ADR and a browser test that pinned the new value.

## Decision

1. The design authority, in order: the maintainer's explicit instruction, then the mockups in
   `docs/design/tumaata/mockups/` with the maintainer references in `docs/design/DESIGN.md`, then
   the current code.
2. Visual values change in `apps/web/src/ui/` without an ADR.
3. An ADR is required only for the shell structure, Product Patterns, UI dependencies, and the
   tested floors.
4. Tests enforce only floors: WCAG AA contrast, 44px controls, even table rows, motion at most
   320ms with exit shorter than enter, the icon sprite, and the bundle budgets. No test asserts an
   exact visual value.
5. The visual ADRs listed in `Supersedes` move to the archive.
6. The design system has no fixed name. The mockups live in `docs/design/tumaata/`.

## Consequences

- A visual change is one diff in `apps/web/src/ui/`, checked in the browser.
- Visual values have no decision record beyond the commit and the mockup.
- `design-system.md` and `DESIGN.md` are the only current design documents.
