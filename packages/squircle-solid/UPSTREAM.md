# Copy of squircle-js's Solid package

Source: [bring-shrubbery/squircle-js](https://github.com/bring-shrubbery/squircle-js), commit
`cb13fda2322fd3ce119df727f917bc1068e9ae52` (2026-12-29), under its MIT license in `LICENSE`. Upstream supports Solid 1 only.

This is a trial on Solid 2.0.4. Nothing in tumaata uses it, and the web application stays on Solid 2.0.0. `pnpm-workspace.yaml`
gives this package alone the signals and the compiler of 2.0.4. Before the application uses it, an ADR decides that, and it
moves to the Solid version of the application.

| Here | Upstream |
| --- | --- |
| `src/`, `LICENSE` | the same paths in `packages/solid`, changed for Solid 2 |
| `src/Squircle.browser.test.tsx` | its one test, and three written here, in Chromium |
| `examples/` | `apps/examples-solid` on one page, without Tailwind |

What changed for Solid 2:

- `merge` and `omit` replace `mergeProps` and `splitProps`, and `JSX` comes from `@solidjs/web`.
- The wrapper is a plain `div` instead of `Dynamic`.
- The signal behind the `ref` allows a write while the component is made, and `asChild` is read once.
- `@solid-primitives/resize-observer` is 4.1.2, which supports Solid 2.

Left out: the packages for React, Vue, and Svelte, the build, and the example with Motion One, which has no version for Solid 2.

See the examples with `pnpm --filter @squircle-js/solid dev` at <http://127.0.0.1:5199>.
