import { readFile } from "node:fs/promises"

import { isMain } from "./entrypoint.ts"

const subjectPattern =
  /^(feat|fix|docs|refactor|perf|test|build|ci|chore|style|revert)(\([a-z0-9-]+\))?!?: [a-z][^\r\n]*$/u

export const isValidCommitSubject = (subject: string): boolean =>
  subjectPattern.test(subject) && subject.length <= 72 && !subject.endsWith(".")

export const commitSubjectError = (subject: string): string | undefined =>
  isValidCommitSubject(subject)
    ? undefined
    : [
        "Invalid commit subject.",
        "Expected <type>(<optional-scope>)!: <lowercase imperative summary>.",
        "Allowed types: feat, fix, docs, refactor, perf, test, build, ci, chore, style, revert.",
        "Keep the subject at most 72 characters and omit a trailing period.",
        "For breaking changes, add ! and a BREAKING CHANGE: footer.",
      ].join("\n")

const thisRepository = "refracts-systems/tumaata"

/** What makes GitHub write "mentioned" on another project's pull request, issue, or commit. `redirect.github.com` does not. */
const mentionPattern =
  /(?<![\w.-])(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues|commit|discussions)\/\w+|(?<![\w./-])([\w-]+\/[\w.-]+)(?:#\d+|@[0-9a-f]{7,40})\b/giu

export const externalMentions = (text: string): readonly string[] =>
  [...text.matchAll(mentionPattern)].flatMap(([mention, linked, short]) =>
    (linked ?? short)?.toLowerCase() === thisRepository ? [] : [mention],
  )

export const externalMentionError = (text: string): string | undefined => {
  const mentions = externalMentions(text)

  return mentions.length === 0
    ? undefined
    : [
        `Names a pull request, issue, or commit of another project: ${mentions.join(", ")}.`,
        "GitHub writes a mention there that nobody can remove. Leave it out, or write the link with redirect.github.com.",
      ].join("\n")
}

if (isMain(import.meta.url)) {
  const [messagePath] = process.argv.slice(2)

  if (messagePath === undefined) {
    console.error("usage: check-commit-message.ts <commit-message-file>")
    process.exit(2)
  }

  // `git commit --verbose` puts the diff below this line, outside the message.
  const message = (await readFile(messagePath, "utf8")).split(/^# -+ >8 -+$/mu, 1)[0] ?? ""
  const subject = message.split(/\r?\n/u, 1)[0] ?? ""

  const errors = [commitSubjectError(subject), externalMentionError(message)].filter(
    (error) => error !== undefined,
  )

  if (errors.length > 0) {
    console.error(errors.join("\n"))
    process.exit(1)
  }
}
