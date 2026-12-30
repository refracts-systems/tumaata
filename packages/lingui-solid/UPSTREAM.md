# Copy of Lingui's Solid package for Solid 2

Source: [lingui/js-lingui#2787](https://github.com/lingui/js-lingui/pull/2787), commit
`5837903f08f035868d4a98809bab4b8c092876e5` of `rickyraz/js-lingui`, under Lingui's MIT license in `LICENSE`. The reason
and the end of the copy are in
[ADR-0279](../../docs/decisions/0279-use-lingui-for-interface-text-from-the-first-screen.md).

| Here                                                | Upstream                           |
| --------------------------------------------------- | ---------------------------------- |
| `src/`, `macro/`                                    | the same paths in `packages/solid` |
| `test-utils/index.ts`                               | `packages/test-utils/index.ts`     |
| `LICENSE`                                           | the repository's `LICENSE`         |
| `package.json`, `tsconfig.json`, `vitest.config.ts` | written here                       |

Left out: the type tests in `macro/__typetests__`, the build, the changelog, and the draft's server rendering tests,
which need Lingui's own repository. The web application compiles the source itself. Every other Lingui package comes from
npm.

Never change the copied files by hand. A fix goes to the draft first; then copy the files of its new commit, name that
commit above, and run `pnpm exec varlock run -- vitest run --project lingui-solid`.
