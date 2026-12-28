# ADR-0159: Adopt a Spine and Open-Document Tabs in the Shell

- Status: Accepted
- Date: 2026-12-04
- Implementation: Not built (decided and drawn in the mockups)
- Amends: None
- Compatible with: ADR-0077, ADR-0142, ADR-0158
- Supersedes: None
- Amended by: ADR-0165 (point 1, the top bar has two surfaces grouped by task), ADR-0168 (where the spine shows and
  how it holds many flows), ADR-0161 (what the spine may list), ADR-0162 (decision 1, the entity in the top bar),
  ADR-0163 (decision 2, the tab row), ADR-0248 (decision 3, the width of the spine),
  ADR-0251 (decision 3, stages open under their flow), ADR-0252 (decision 2, no daily tab row)
- Superseded by: None
- Changes: `docs/architecture/design-system.md`, `docs/design/DESIGN.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../architecture/design-system.md`](../architecture/design-system.md)
> - Mockups: [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

`design-system.md` describes a shell with one top bar and no sidebar. The maintainer approved a
different shell on 4 December 2026: the role homes on page 1 of the design canvas (S7-W8, S7-W11,
S7-W12) and the work screens on page 2 (E2 to E8) now share one frame with a spine on the left and
a row of open-document tabs under the top bar. Shell structure needs an ADR (ADR-0158).

## Decision

1. The top bar holds, in order: the product name, the search and command field (Ctrl K), Create,
   the entity and period, notifications, and the account. Each item is its own white surface.
2. A row of open-document tabs sits under the top bar. "Perlu tindakan" is always first. Each open
   document or work screen adds a tab that can be closed; the current tab carries
   `aria-current="page"`.
3. A spine on the left lists the role's home, its flows with their open counts, and, after a
   divider, search, the day recap, the flow board, and flow settings. It shows as an 88px rail with
   short labels by default and widens to full labels on request. On a phone it sits behind one
   toggle.
4. The spine and the tabs replace the grouped workspace links in the top bar. Each module still
   declares its navigation in its `*.workspace.ts` sidecar.
5. Skip link, exactly one `main`, keyboard reach, and the 390px floor are unchanged.

## Consequences

- `apps/web/src/app/shell.tsx` must change to match; until then the application differs from the
  mockups in shell structure, and that difference is a defect to fix, not a value to keep.
- Loading states keep the shell real and draw skeletons only inside `main` (ADR-0160).

## Implementation status

Compared with the code on 2026-12-25.

- [ ] The shell of the application still has the earlier top bar. It belongs to the new screens
