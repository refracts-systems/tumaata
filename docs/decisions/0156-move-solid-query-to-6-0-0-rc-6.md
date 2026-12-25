# ADR-0156: Move Solid Query to 6.0.0-rc.6

- Status: Accepted
- Date: 2026-12-04
- Implementation: Implemented
- Implemented in: `a05e839a` (2026-12-04)
- Amends: ADR-0114 (the Solid Query pin)
- Compatible with: ADR-0072, ADR-0142
- Supersedes: None
- Superseded by: None
- Changes: `docs/proposals/solidjs-2-stable-migration.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Frontend architecture: [`../architecture/frontend.md`](../architecture/frontend.md)
> - Migration record: [`../proposals/solidjs-2-stable-migration.md`](../proposals/solidjs-2-stable-migration.md)

## Context

ADR-0114 adopted Solid 2 stable and kept `@tanstack/solid-query` at `6.0.0-rc.5`. The Sales browser
test then failed intermittently: a command succeeded, but its dialog stayed on "Saving…" and a list
stayed on "Loading". When the mocked responses arrived late and unevenly, the same hang reproduced
at several commands. Late list responses during the route change that follows a new sales order
reproduce it every time, on `main` as well. Not refetching a query that is already in flight did not
help, and neither did upgrading Solid alone.

## Decision

Pin `@tanstack/solid-query` at `6.0.0-rc.6`, which pins `@tanstack/query-core` at `5.107.1`. The
Solid runtime, renderer, compiler, router, and Vite plugin pins do not change.

`rc.6` changes how the query hook matches a cache event while a transition holds its options, which
fits the observed loss of a settle. The two packages were upgraded together, so this decision does
not claim which of them carries the fix.

## Alternatives Considered

- **Keep `rc.5` and make the test wait longer.** Rejected: the page never recovers, for a user as
  much as for the test.
- **Move the Solid runtime and router to their newer patch releases as well.** Rejected: they are not
  needed for this defect, and ADR-0114 ties their pins to separate validation.

## Consequences

### Positive

- A route change with reads in flight no longer leaves the page loading for good.
- `tests/frontend/sales-workflow.test.ts` fails on `rc.5` and passes on `rc.6`.

### Negative

- Solid Query remains a prerelease.
- Under random latency, a command clicked on a list before the route had left the detail page was
  still lost with `rc.6`. The test now waits for the detail page to leave; the application behaviour
  is unchanged and not addressed here.

### Rollback

Restore both pins and their lockfile entries together. The Sales browser test then fails again.
