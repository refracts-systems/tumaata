# ADR-0160: Adopt Skullet for Skeleton Loading

- Status: Accepted
- Date: 2026-12-04
- Implementation: Not built (`skullet` is not installed)
- Amends: ADR-0113 (Boneyard is no longer a target), ADR-0158 (the motion floor and a looping
  skeleton shimmer)
- Compatible with: ADR-0057, ADR-0072, ADR-0075, ADR-0142, ADR-0159
- Supersedes: ADR-0080
- Superseded by: None
- Amended by: ADR-0163 (decision 6, where shapes are kept), ADR-0280 (decision 4, a copy with the Solid wrapper)
- Changes: `docs/architecture/skeleton.md`, `docs/architecture/design-system.md`,
  `docs/documentation-boundaries.md`, `docs/design/DESIGN.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Skeleton architecture: [`../architecture/skeleton.md`](../architecture/skeleton.md)
> - Superseded decision: [`./archive/0080-adopt-solid-native-boneyard-skeleton-boundary.md`](./archive/0080-adopt-solid-native-boneyard-skeleton-boundary.md)
> - Skullet: <https://skullet.lochie.me>, npm `skullet`, MIT

## Context

ADR-0080 chose Boneyard: capture skeleton geometry from real components at build time with a
browser, commit `*.bones.json` artifacts and a typed registry, and forbid DOM measurement in
production. Boneyard was never installed and the adapter never activated (ADR-0113). Every screen
would need a capture run and a registry entry, and a capture goes stale whenever the layout moves.

On 4 December 2026 the maintainer asked that every loading state follow Skullet. Skullet lets the
browser lay out the real component with the closest data it has (data on screen, the shape last
shown under the same id, a remembered shape, then sample data), measures the result, and draws one
bar per text line and one block per image, control, or painted box. Version 0.0.3 ships a vanilla
`Reveal` class and a `<skullet-reveal>` element with no runtime dependencies; its React, Vue, and
Svelte peers are optional. It has no Solid adapter. The design canvas uses it on every board through
`skullet-tumaata.js` (`docs/design/tumaata/mockups/`).

## Decision

1. Skeleton loading measures the real component at runtime with Skullet. There are no capture
   runs, geometry artifacts, or skeleton registry.
2. The shell stays real while a screen loads. Only a region that waits for data becomes a
   skeleton: the whole of `main` on first open, or the list or panel that waits inside it.
3. A tumaata-owned `Skeleton` boundary in `apps/web/src/ui/` is the only importer of `skullet`.
   Features pass `loading` and sample data; they never import `skullet`.
4. `skullet` enters `apps/web/package.json` with an exact pin in the change that adds the adapter.
   Its optional React, Vue, and Svelte peers must stay uninstalled; the lockfile is checked for
   them in that change. Each upgrade is reviewed, because the package is before 1.0.
5. Loading semantics do not change: a skeleton shows only for initial pending state, never for a
   background refetch, an empty result, or an error.
6. Skullet remembers shapes in `localStorage`. The application calls `forgetShapes()` on sign-out
   and on an entity switch.
7. The skeleton shimmer is a loading indicator, not interface motion: it may loop, it holds still
   under reduced motion, and the 320ms floor does not apply to it. Reveals of real content stay
   within the motion tokens.

## Consequences

- Loading costs one layout measurement per loading region and a `ResizeObserver` while it loads.
  No build step or browser capture is needed.
- The skeleton matches the current layout by construction, including wrapped text.
- The Boneyard proposal in `docs/proposals/boneyard-js-solid/` is superseded and kept as a record.
- A pre-1.0 dependency can change its API; the adapter keeps that change in one file.

## Implementation status

Compared with the code on 2026-12-25.

- [ ] The `Skeleton` boundary and its use. It belongs to the new screens
