# Copy of Skullet with its Solid wrapper

Source: [lochie/skullet#49](https://github.com/lochie/skullet/pull/49), commit
`32ebef2b725729134dcb0910af013a29f4b1c42a` of `rickyraz/skullet` (2026-12-30), under Skullet's MIT license in
`LICENSE`. The reason and the end date are in
[ADR-0280](../../docs/decisions/0280-use-the-solid-wrapper-of-skullet-from-the-first-screen.md).

| Here                                                    | Upstream                                    |
| ------------------------------------------------------- | ------------------------------------------- |
| `src/index.ts`, `src/lib/*.ts`, `src/solid/`, `LICENSE` | the same paths in `packages/skullet`        |
| `test-cases/`                                           | `packages/test-cases/src`                   |
| `vitest.serve.ts`                                       | the `serve` command of its Vitest configuration |
| `package.json`, `tsconfig.json`                         | written here                                |

Left out: the tests of the core, the React, Vue, and Svelte wrappers, the custom element, and the build. The web
application compiles the source itself. The `browser` field of `package.json` leaves out the script that only server
HTML needs, as upstream's build does.

Never change the copied files by hand. A fix goes to the proposal first; then copy the files of its new commit, name that
commit above, and run `pnpm exec varlock run -- vitest run packages/skullet`.
