# ADR-0251: Open the Stages of a Flow Inside the Spine

- Status: Accepted
- Implementation: Not built (decided and drawn in the mockups)
- Date: 2026-12-28
- Compatible with: ADR-0168, ADR-0248, ADR-0250
- Amends: ADR-0159 (decision 3, what a flow in the spine opens), ADR-0161 (decision 1, stages are listed under their flow)
- Amended by: ADR-0253 (decisions 3, 6, and 7, the pill, the tint, and the rail), ADR-0283
  (decision 1, what settings open), ADR-0301 (where the stages come from)
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, `docs/architecture/design-system.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The spine: [`./0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md`](./0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md)
> - Its width: [`./0248-show-the-spine-with-full-names.md`](./0248-show-the-spine-with-full-names.md)

## Context

The home boards (S7) and the organisation boards (A) could widen the spine to a 248px panel with the stages of each flow on
green and orange cards. The work screens (E and L) had no stages at all. The panel is a third width that ADR-0248 does not
allow, and its cards break the rule that the frame has no surfaces (ADR-0177). The maintainer asked on 2026-12-28 whether
every menu can open like this, and accepted the proposal below.

## Decision

1. **A flow opens its stages under its name,** in the same 184px. Books open their pages the same way. "Perlu tindakan",
   search, the flow board, flow settings, and settings open one page and have no stages.
2. **One flow is open at a time.** The name of a flow only opens and closes. A stage opens the page.
3. **The spine follows the tab.** The flow of the current page opens and its stage is marked. When the person closes that
   flow, its name is marked instead. One item is marked at a time.
4. **A person sees only the stages the role may open.** With one stage left, the name of the flow opens it directly.
5. **The count moves with the content.** A closed flow shows the sum of the stages the person sees; an open one shows a count
   for each stage. Zero is not written.
6. **The color of a flow is a 6px dot** beside each stage, with a thin line between them. There are no cards. The names of
   stages start at the same edge as the names of flows.
7. **On the 104px rail the stages open in a floating menu.** On a phone they open inside the "Alur" sheet (ADR-0250).

A stage is the only level below a flow. Subprocesses, approvals, and exceptions stay out of the spine (ADR-0161, ADR-0168).

## Alternatives

- **Keep the 248px panel, on every screen.** The tabs and the sheet move sideways when it opens.
- **Show all stages of all flows at once.** Three flows with their stages take 16 rows.
- **Let the name of a flow open a page too.** One click would do two things, and looking for a stage would leave a tab behind.

## Consequences

- Any stage of any flow is two clicks away on every screen.
- A long stage name is cut with an ellipsis. "Pembayaran masuk" with a three-digit count is about as much as fits.

## Implementation status

- [x] The mockup: `DS-spine` on the canvas, which can be clicked
- [ ] The other mockups: S7 and A still have the old panel, E and L have no stages
- [ ] The application: the shell is not built yet (ADR-0159)
