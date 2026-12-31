# Commit-message standard

> **Status:** Canonical
>
> **Owns:** Commit message format, subject/body rules, commit types, and
> breaking-change notation.
>
> **Related documents**
>
> - Agent rules: [`../../AGENTS.md`](../../AGENTS.md)
> - Contributor workflow: [`../../CONTRIBUTING.md`](../../CONTRIBUTING.md)
> - Documentation workflow: [`./documentation-workflow.md`](./documentation-workflow.md)
> - Documentation boundaries: [`../documentation-boundaries.md`](../documentation-boundaries.md)

## Policy

tumaata uses a type-first [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/)
format with an optional subsystem/package scope. This is tumaata’s hybrid convention:
the type stays first for changelog and release tooling, while the scope provides
package-level navigation. It also follows the concise, imperative, focused-history
practices documented by
[Git](https://git-scm.com/book/en/v2/Distributed-Git-Contributing-to-a-Project)
and [GitHub](https://docs.github.com/en/get-started/exploring-projects-on-github/contributing-to-open-source).
“Silicon Valley standard” is not a formal authority; this is tumaata’s explicit
repository standard.

## Format

```text
<type>(<optional-scope>)!: <imperative summary>

[optional body]

[optional footer(s)]
```

### Types

Use one of these types:

| Type       | Use for                                        |
| ---------- | ---------------------------------------------- |
| `feat`     | A new capability                               |
| `fix`      | A bug or incorrect behavior                    |
| `docs`     | Documentation-only changes                     |
| `refactor` | Internal restructuring without behavior change |
| `perf`     | Performance improvements                       |
| `test`     | Test changes                                   |
| `build`    | Build system or dependency changes             |
| `ci`       | Continuous-integration changes                 |
| `chore`    | Maintenance that does not fit another type     |
| `style`    | Formatting or non-semantic style changes       |
| `revert`   | Reverting an earlier commit                    |

## Rules

- Keep each commit to one logical change; do not mix unrelated refactors or
  formatting.
- Write the summary in lowercase, imperative present tense, without a period:
  `docs: define the commit message standard`.
- Keep the summary concise: target 50 characters and do not exceed 72 characters
  unless the scope is necessary for clarity.
- If a body is needed, separate it with one blank line, wrap lines at 72
  characters, and explain the motivation, important constraints, or migration
  impact.
- Use a scope only when it adds useful package or subsystem context, such as
  `accounting`, `inventory`, `kernel`, or `docs`.
- CI validates authored commits only and skips merge commits, because the
  default GitHub merge subject (`Merge pull request #N ...`) cannot follow this
  format. Prefer squash or rebase merges so history stays conventional.
- Mark an incompatible change with `!` after the type or scope and explain it in
  a `BREAKING CHANGE:` footer.
- Do not rewrite shared or already-published history without explicit approval.

## Other projects

Do not name a pull request, issue, or commit of another project in a commit message, a pull request, or a comment,
neither by its link nor as `owner/repository#number`. GitHub writes a mention on that project's page, and nobody here
can remove it. Say what it is in words, or point to the file that keeps the source, such as `UPSTREAM.md`. If a link is
needed, write its host as `redirect.github.com`
([GitHub's own way](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/autolinked-references-and-urls)).
Links inside the files of the repository are allowed.

The commit hook and CI reject such a commit. Nothing stops a pull request before it is opened, so check its title and
body first: write them to a file and run `pnpm exec tsx tooling/check-commit-message.ts <file>`.

## Whitespace-only commits

A commit that only changes layout, such as an autofix that inserts blank lines across the repository,
is recorded in [`.git-blame-ignore-revs`](../../.git-blame-ignore-revs) so that `git blame` skips it.
GitHub reads the file by itself; locally, run this once per clone:

```sh
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

Add the hash in a follow-up commit, because a commit cannot contain its own hash.

## Examples

```text
feat(inventory): add idempotent stock correction

fix(accounting): reject blank operation identities

docs: clarify transaction rollback evidence

refactor(kernel)!: replace the database client port

BREAKING CHANGE: callers must provide the new transaction capability.
```

## Research basis

- [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/)
- [Pro Git: Contributing to a Project](https://git-scm.com/book/en/v2/Distributed-Git-Contributing-to-a-Project)
- [GitHub: Contributing to open source](https://docs.github.com/en/get-started/exploring-projects-on-github/contributing-to-open-source)
- [GitHub: Using Git on GitHub Docs](https://docs.github.com/en/contributing/collaborating-on-github-docs/using-git-on-github-docs)
