import { spawnSync } from "node:child_process"

import { commitSubjectError, externalMentionError } from "./check-commit-message.ts"

const args = process.argv.slice(2)
const [base, head] = args

if (base === undefined || head === undefined || args.length !== 2) {
  console.error("usage: check-commit-range.ts <base-sha> <head-sha>")
  process.exit(2)
}

const zeroSha = /^0+$/u
const range = zeroSha.test(base) ? head : `${base}..${head}`

const result = spawnSync(
  "git",
  ["log", "--no-merges", "-z", "--format=%H%n%B", "--no-decorate", range],
  {
    encoding: "utf8",
  },
)

if (result.status !== 0) {
  const stderr = (result.stderr ?? "").trim()
  console.error(`Unable to inspect commit range: ${stderr}`)
  process.exit(1)
}

const commits = result.stdout.split("\0").filter(Boolean)

const failures = commits.flatMap((commit) => {
  const [sha, subject = ""] = commit.split("\n", 2)

  return [commitSubjectError(subject), externalMentionError(commit)].flatMap((error) =>
    error === undefined ? [] : [`${sha}: ${error}`],
  )
})

if (failures.length > 0) {
  console.error(failures.join("\n"))
  process.exit(1)
}

console.log(`Validated ${commits.length} commit message${commits.length === 1 ? "" : "s"}.`)
