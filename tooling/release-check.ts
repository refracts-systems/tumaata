// Checks a product version before it is published (ADR-0307). The tag exists already, or
// `RELEASE_PLANNED_TARGET` names the commit that it will be made on.

import { spawnSync } from "node:child_process"
import { appendFile } from "node:fs/promises"

import {
  finalTagOf,
  isPreRelease,
  lastCandidate,
  lineProblem,
  parseReleaseVersion,
  previousRelease,
  releaseOrderProblem,
} from "./release-version.ts"

const env = (name: string) => process.env[name] || undefined

const given = process.argv.slice(2)[0] ?? env("RELEASE_TAG") ?? env("GITHUB_REF_NAME")
const version = given === undefined ? undefined : parseReleaseVersion(given)

if (version === undefined) {
  throw new Error(
    "release version must look like v1.2.3, v1.2.3-alpha.1, v1.2.3-beta.1 or v1.2.3-rc.1",
  )
}

const { tag } = version

const tryGit = (...args: string[]) => {
  const result = spawnSync("git", args, { encoding: "utf8" })

  return result.status === 0 ? result.stdout.trim() : undefined
}

const git = (...args: string[]) => {
  const output = tryGit(...args)

  if (output === undefined) throw new Error(`git ${args.join(" ")} failed`)

  return output
}

const commitOf = (ref: string) => git("rev-parse", "--verify", `${ref}^{commit}`)

const tagType = tryGit("cat-file", "-t", `refs/tags/${tag}`)
const planned = env("RELEASE_PLANNED_TARGET")

if (tagType === undefined && planned === undefined) throw new Error(`${tag} does not exist`)

if (tagType !== undefined && tagType !== "tag") throw new Error(`${tag} must be an annotated tag`)

const existing = git("tag", "--list", "v*")
  .split("\n")
  .flatMap((name) => parseReleaseVersion(name) ?? [])
  .filter((other) => other.tag !== tag)

const candidate = lastCandidate(version, existing)

// A final version is its last release candidate again, so a planned one needs no commit from a person.
const target =
  tagType === undefined
    ? commitOf(candidate === undefined ? planned! : `refs/tags/${candidate.tag}`)
    : commitOf(`refs/tags/${tag}`)

if (candidate !== undefined && target !== commitOf(`refs/tags/${candidate.tag}`)) {
  throw new Error(`${tag} must be on the commit of ${candidate.tag}`)
}

if (tagType === undefined) {
  const problem = releaseOrderProblem(version, existing)

  if (problem !== undefined) throw new Error(problem)

  // Extensions compare themselves with the version in the source, so it must be the one of the tag.
  const source = tryGit("show", `${target}:framework/modules/module/src/product-version.ts`)
  const inSource = source?.match(/productVersion = "([^"]+)"/)?.[1]

  if (finalTagOf(version) !== `v${inSource}`) {
    throw new Error(`${tag} does not match productVersion ${inSource} of ${target}`)
  }
}

const expectedTarget = env("RELEASE_EXPECTED_TARGET")

if (expectedTarget !== undefined && target !== expectedTarget) {
  throw new Error(`${tag} targets ${target}, expected ${expectedTarget}`)
}

const baseRef = env("RELEASE_BASE_REF")

if (baseRef !== undefined && tryGit("merge-base", "--is-ancestor", target, baseRef) === undefined) {
  throw new Error(`${tag} target ${target} is not contained in ${baseRef}`)
}

const wrongLine = baseRef === undefined ? undefined : lineProblem(version, baseRef)

if (wrongLine !== undefined) throw new Error(wrongLine)

// Supported production use starts with 1.0.0, so its evidence must be there first.
const evidence = "docs/operations/production-profile-evidence.json"

if (!isPreRelease(version) && tryGit("cat-file", "-e", `${target}:${evidence}`) === undefined) {
  throw new Error(`${tag} needs the approved production profile in ${evidence}`)
}

// An alpha, beta, or release candidate shares the notes of the version it prepares, unless it has its own.
const notesRef = env("RELEASE_NOTES_REF") ?? "HEAD"

const notesPath = [...new Set([tag, finalTagOf(version)])]
  .map((name) => `.github/release-notes/${name}.md`)
  .find((path) => tryGit("cat-file", "-e", `${notesRef}:${path}`) !== undefined)

if (notesPath === undefined) throw new Error(`${notesRef} has no release notes for ${tag}`)

const notes = git("show", `${notesRef}:${notesPath}`)

if (
  !notes.startsWith(`# tumaata ${tag}\n`) &&
  !notes.startsWith(`# tumaata ${finalTagOf(version)}\n`)
) {
  throw new Error(`${notesPath} must start with the title of ${tag} or ${finalTagOf(version)}`)
}

for (const word of ["migration", "upgrade", ...(isPreRelease(version) ? ["pre-release"] : [])]) {
  if (!notes.toLowerCase().includes(word)) throw new Error(`${notesPath} must mention ${word}`)
}

const outputs = {
  tag,
  target,
  exists: String(tagType !== undefined),
  prerelease: String(isPreRelease(version)),
  previous: previousRelease(version, existing)?.tag ?? "",
  notes: notesPath,
}

const outputFile = env("GITHUB_OUTPUT")

if (outputFile !== undefined) {
  await appendFile(
    outputFile,
    Object.entries(outputs)
      .map(([name, value]) => `${name}=${value}\n`)
      .join(""),
  )
}

console.log(`release check passed: ${JSON.stringify(outputs, null, 2)}`)
