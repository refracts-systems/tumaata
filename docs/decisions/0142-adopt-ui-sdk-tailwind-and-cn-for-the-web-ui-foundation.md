# ADR-0142: Adopt ui-sdk, Tailwind CSS, and cn for the Web UI Foundation

- Status: Accepted
- Date: 2026-11-29
- Implementation: Implemented
- Implemented in: `04a60485` (2026-11-29), `39e9a8ab` (2026-11-29), `1002d089` (2026-11-29), `a51130b0` (2026-11-29)
- Amends: ADR-0127, ADR-0076, ADR-0078 (where tokens, text styles, and motion are expressed; their
  values and rules stand)
- Compatible with: ADR-0056, ADR-0075, ADR-0113
- Supersedes: on cutover only, ADR-0056 for the styling substrate; ADR-0074 and ADR-0114 for the
  accessible primitive source
- Superseded by: None
- Amended by: ADR-0266
- Changes: `docs/architecture/design-system.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Design system: [`../architecture/design-system.md`](../architecture/design-system.md)
> - Frontend architecture: [`../architecture/frontend.md`](../architecture/frontend.md)
> - Kobalte risk being retired:
>   [`./0114-adopt-solid-2-stable-with-bounded-kobalte-risk.md`](./0114-adopt-solid-2-stable-with-bounded-kobalte-risk.md)

## Context

The web application gets accessible behavior from `@kobalte/core@2.0.0-alpha.4` and styling from
Panda CSS 1.12 with `strictTokens`. ADR-0114 records that this Kobalte release does not declare
support for Solid 2.0.0 and is kept as approved with risk.

At commit `260f39d`, Kobalte is imported by four files (`dialog.tsx`, `confirm-dialog.tsx`,
`action-menu.tsx`, `tabs.tsx`). Panda output is imported by 19 files, all under `apps/web/src/ui`.
The UI library has 14 primitive components and 15 patterns. Screens do not import either library, so
the change is contained in `ui/`, the token tests, and the build.

Checked on 2026-11-29:

- `@ui-sdk/solid` declares `solid-js` and `@solidjs/web` `^2.0.0`. It is unstyled, Apache-2.0, and
  beta: npm `latest` was `0.1.0-beta.17` and the `beta` tag `0.1.0-beta.19`. It lists Dialog, Alert
  Dialog, Menu, Tabs, Select, Combobox, and Date Picker. It lists no data table.
- `cn` is MIT, maintained by the shadcn and cnfast authors, at `0.5.2`. It replaces `clsx` and
  `tailwind-merge`, supports Tailwind CSS v4, and accepts custom class groups through `cn/config`.
  The author of `cnfast` discontinued it in favor of `cn`.
- `tailwind-variants` `4.1.0` is MIT and resolves class conflicts itself.
- Tailwind Labs joined Shopify in September 2026 and states the projects stay MIT-licensed.
- Panda is maintained by a small core team and released Panda 2.0, a Rust rewrite, in September 2026.

## Decision

The owner decided on 2026-11-29:

1. Behavior (focus, keyboard, ARIA) comes from `@ui-sdk/solid` and `@ui-sdk/core`, replacing Kobalte.
2. Styling is Tailwind CSS v4, replacing Panda CSS.
3. Component variants use `tailwind-variants`; class merging uses `cn`.
4. tumaata keeps its own components. Libraries are replaced under them, not instead of them.
5. `tokens.json` values become plain CSS custom properties with light and dark values, which Tailwind
   reads. Tailwind's default palette is removed.

Layering rules, unchanged in intent:

- Screens use tumaata components and their props. They write no styling classes and import no ui-sdk,
  Tailwind, `tailwind-variants`, or `cn`.
- Only `apps/web/src/ui` may use those libraries.
- Kobalte and ui-sdk coexist only while step 3 below is in progress.
- Native elements stay where they already do the job. A component being available is not a reason to
  replace `<select>` or a date input.

## Why

- The primitive source declares support for the Solid version in use, which ends the ADR-0114
  exception.
- ui-sdk ships no visual styling, so the Kontainer language does not fight a default theme.
- The owner weighs ten-year maintainability and the number of people (and coding agents) who know the
  tool above build-time token types. This is a judgment, not a measurement.
- Tailwind's output is ordinary CSS with custom properties and cascade layers; keeping tokens as
  plain custom properties means the engine can be replaced again inside `ui/`.

This is not argued from migration ease or from React ecosystem size: shadcn/ui and Radix are React
libraries and give a Solid application little.

## What is given up

- Panda rejects unknown and raw values at build time. Tailwind silently emits nothing for an unknown
  class. Lint must replace this guarantee (step 1).
- A pinned alpha with a peer mismatch is exchanged for a pinned beta with a matching peer. Neither is
  a stable release.
- 19 styled files are rewritten, and there is no automated visual-regression baseline (ADR-0113), so
  appearance is compared by reviewed screenshots.

## Delivery in gated steps

Until a step passes its gate, the current rules and libraries stay authoritative. Each step is its own
pull request and can be reverted alone. A failed gate stops the work and returns this decision to the
owner. Features are not mixed into these pull requests.

| Step | Work                                                                                       | Gate                                                               | If it fails                      |
| ---- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | -------------------------------- |
| 0    | Map each primitive and pattern to: ui-sdk part, own build on `@ui-sdk/core`, or no library | Every Kobalte wrapper has a named replacement                      | Stop; nothing changed            |
| 1    | Install pinned Tailwind, `tailwind-variants`, `cn`; token CSS; lint and boundary rules     | See "Gate for step 1"                                              | Remove the packages              |
| 2    | Move Dialog to ui-sdk                                                                      | See "Gate for behavior"                                            | Revert; Kobalte stays            |
| 3    | Move ConfirmDialog, ActionMenu, Tabs; remove Kobalte                                       | Same gate; `@kobalte/*` gone from the manifest                     | Revert to step 2 or earlier      |
| 4    | Rewrite recipes, primitives, and patterns in Tailwind                                      | Budgets hold; screenshots reviewed in both themes, narrow and wide | Revert the affected pull request |
| 5    | Remove Panda                                                                               | `@pandacss/*` gone; build and all checks pass                      | Revert; Panda stays              |

Steps 2 and 3 are independent of the styling steps and may land first.

### Gate for step 1

- A lint rule fails on a fixture for each of: an unregistered class, an arbitrary value such as
  `p-[13px]` or `bg-[#000]`, and a utility class outside `apps/web/src/ui`.
- `tooling/architecture.ts` treats `@ui-sdk/`, `tailwindcss`, `tailwind-variants`, and `cn` as
  renderer dependencies, with fixtures in `architecture-boundaries.test.ts`.
- `design-tokens.test.ts` and `motion.test.ts` read the new token source and keep their assertions,
  including contrast.
- `tailwind-variants` and `cn` must not disagree about custom tokens: either one of them does the
  merging, or both use the same class groups. A test shows that a later background token replaces an
  earlier one through both paths.

### Gate for behavior

- The existing wrapper tests keep their assertions: keyboard opening, focus containment and
  restoration, opening from a menu item, initial focus in the command palette, Escape, reduced motion,
  forced colors, and axe WCAG 2A/AA. ui-sdk's documentation does not mention forced colors, so this is
  evidence we produce.
- Existing budgets are unchanged: each stylesheet at most 50,000 bytes, each JavaScript chunk at most
  200,000 bytes, theme control within 200 ms.
- Compare against a baseline. Before this decision, three browser tests (`sales-workflow`,
  `sales-documents-workflow`, `product-workflow`) had unexplained intermittent timeouts, and the
  200 ms theme assertion failed intermittently. Record their state before step 2; do not attribute
  them to either library without a trace.

## Operational notes

- Pin exact versions in `apps/web/package.json`; choose them at install time and record them here or
  in the step's pull request. Do not follow a `beta` tag.
- ui-sdk's documentation asks for `@ui-sdk/core` to be excluded from Vite `optimizeDeps`, and for a
  `@layer ui-sdk` declaration first in the global stylesheet so application styles win.
- ui-sdk injects CSS at run time. A Content Security Policy added later needs its documented nonce.
- Popup parts keep browser default border, padding, and background until styled.

## Consequences

- `docs/architecture/design-system.md` keeps describing Panda and Kobalte until the step that changes
  them; each step updates it in the same pull request.
- No data table comes with this change. `DataTable` stays tumaata's own work.
- This decision does not claim to fix the intermittent browser tests.

## Alternatives considered

- **Keep Kobalte and Panda.** No migration cost and build-time token safety. Rejected because the
  Solid 2 support gap stays open and the cost of moving grows with every new screen.
- **Move only the primitives.** Smallest change and the same peer benefit. Rejected by the owner for
  the maintainability reason above; steps 2 and 3 still deliver it first.
- **solid-ui.** A shadcn-style layer over ui-sdk with Tailwind. Rejected: it brings a visual style
  that Kontainer would have to override.
- **cnfast.** Rejected: discontinued by its author.

## Sources

- <https://ui-sdk.dev/docs/solid> and <https://ui-sdk.dev/docs/solid/styling-and-animation>
- <https://www.npmjs.com/package/@ui-sdk/solid>, <https://github.com/shadcn-ui/cn>,
  <https://www.npmjs.com/package/tailwind-variants>, <https://github.com/aidenybai/cnfast>
- <https://tailwindcss.com/blog/tailwind-is-joining-shopify>, <https://panda-css.com/team>,
  <https://panda-css.com/blog>
