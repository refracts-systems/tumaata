# ADR-0168: Keep the Spine in the Employee Frame and Group It Past Seven Flows

- Status: Accepted
- Date: 2026-12-10
- Implementation: Not built (decided and drawn in the mockups)
- Amends: ADR-0159 (where the spine shows and how it holds many flows)
- Compatible with: ADR-0158, ADR-0161, ADR-0163
- Supersedes: None
- Amended by: ADR-0248 (decision 1, only the person narrows the spine), ADR-0253 (decision 4, one short word),
  ADR-0283 (decision 1, settings replace the flows), ADR-0301 (decision 3, the order of the flows)
- Superseded by: None
- Changes: `docs/architecture/design-system.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../architecture/design-system.md`](../architecture/design-system.md)
> - Shell: [`./0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md`](./0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md)
> - What the spine lists: [`./0161-place-work-outside-flows-by-its-access-pattern.md`](./0161-place-work-outside-flows-by-its-access-pattern.md)

## Context

ADR-0159 adds the spine and ADR-0161 limits it to flows and books, but neither says which surfaces
show it, and neither says what happens when a role has many flows. Every internal mockup draws the
spine; the partner portal does not. Today's roles have three or four flows, and the 88px rail
shows a hand-written abbreviation for each.

The process engine will let a tenant publish its own flows. A person with several roles, or a group
controller, can then pass seven flows, where the rail starts to scroll and abbreviations collide. A
flow made in flow settings has no abbreviation at all.

The board "0 · Spine: kapan ada dan kapan tidak" on page 0 of the design canvas, drawn on
10 December 2026, sets out where the spine shows and tries a spine with 4, 9, and 14 flows. Board
E4 draws the short name in flow settings.

## Decision

1. The spine belongs to the employee frame, not to a screen. Every workspace inside the frame shows
   it, including its loading, empty, and error states. A screen that needs width narrows it to the
   rail and never hides it.
2. Surfaces outside the frame have no spine: portals for partners and customers, single-task
   devices, output that leaves the application, and the pages before a workspace exists.
3. Up to seven flows the spine is one flat list. Past seven, up to five flows the person pins come
   first and the rest group by book, with counts, collapsible, and open while they hold past-due
   work. Pins belong to the person.
4. Every flow has a short name of two to four characters, unique in the tenant and different from
   the fixed spine items. Flow settings refuse to publish a flow without one. A flow joins a spine
   when it is published and granted to the role.

## Alternatives Considered

- **Let a screen hide the spine for focus.** Rejected: the person loses the way back, and the rail
  already gives the width.
- **Scroll the flat list.** Rejected: past seven items the flows a person uses daily drop below the
  fold of the rail.
- **Group by book always.** Rejected: with three or four flows a group adds a click and no clarity.
- **Pins per role.** Rejected: a person with several roles would lose pins when a role is added.
- **Generate short names.** Rejected: generated letters collide and read as codes nobody chose.

## Consequences

- Current roles keep a flat spine; nothing changes until a role passes seven flows.
- The process engine and flow settings must store a short name and a person's pins; both wait for
  the process engine, which stays deferred.
- `apps/web/src/app/shell.tsx` does not render the spine yet, so this is a difference to close with
  the rest of ADR-0159.

## Implementation status

Compared with the code on 2026-12-25.

- [ ] The shell of the application still has the earlier top bar. It belongs to the new screens
