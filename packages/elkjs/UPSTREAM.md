# Copy of elkjs, the JavaScript rewrite

Source: [steveruizok/elkjs](https://github.com/steveruizok/elkjs), commit
`c7d81b0f35fb55943159bc8e2883470f87f049ad` (2026-12-18), under EPL-2.0 or GPL-3.0-or-later. tumaata uses it under EPL-2.0, whose text is
`LICENSE.md`. It is a fork of [kieler/elkjs](https://github.com/kieler/elkjs) and is not published on npm. The reason and the end date are in
[ADR-0294](../../docs/decisions/0294-lay-out-processes-with-the-javascript-elk.md).

| Here | Upstream |
| --- | --- |
| `src/js/`, `typings/elk-api.d.ts`, `LICENSE.md` | the same paths, unchanged |
| `lib/elk.mjs` | built from `src/` by `scripts/build.mjs`, which has the options of upstream's `scripts/build.cjs` and adds the license notice |
| `package.json`, `tsconfig.json`, `scripts/`, `test/` | written here |

Left out: the separate worker, the CommonJS and script builds, the benchmark, and upstream's 55 tests. They passed on this commit on
2026-12-31, on Node only.

- Never change `src/` by hand. EPL-2.0 asks that a changed file is published under the same license, and a fix belongs upstream.
- For a newer commit: run upstream's own tests, copy the files, name the commit above, run
  `pnpm --filter elkjs build`, and then `pnpm exec varlock run -- vitest run packages/elkjs`.
- Every build that holds this package must keep its notice and say where the source is. The first line of `lib/elk.mjs` does both; a
  bundler has to keep comments that start with `/*!`.
