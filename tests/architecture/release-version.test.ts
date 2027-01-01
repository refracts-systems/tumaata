import { assert, describe, it } from "@effect/vitest"

import {
  compareReleaseVersions,
  isPreRelease,
  lastCandidate,
  lineProblem,
  parseReleaseVersion,
  previousRelease,
  releaseOrderProblem,
} from "../../tooling/release-version.ts"

const version = (text: string) => {
  const parsed = parseReleaseVersion(text)
  assert.isDefined(parsed, text)

  return parsed!
}

describe("product versions", () => {
  it("reads the four kinds of version, with or without the v", () => {
    assert.strictEqual(version("v0.5.0").channel, "final")
    assert.strictEqual(version("0.5.0-alpha.1").tag, "v0.5.0-alpha.1")
    assert.strictEqual(version("v0.5.0-beta.12").iteration, 12)
    assert.strictEqual(version("v1.2.3-rc.2").channel, "rc")
  })

  it("refuses everything else", () => {
    for (const text of [
      "v0.5",
      "v00.5.0",
      "v0.5.0-alpha",
      "v0.5.0-alpha.0",
      "v0.5.0-alpha1",
      "v0.5.0-dev.1",
      "v0.5.0+build",
      "v0.5.0\nx=1",
      "main",
    ]) {
      assert.isUndefined(parseReleaseVersion(text), text)
    }
  })

  it("puts alpha before beta before rc before the final version", () => {
    const ordered = [
      "v0.4.0",
      "v0.5.0-alpha.2",
      "v0.5.0-alpha.10",
      "v0.5.0-beta.1",
      "v0.5.0-rc.1",
      "v0.5.0",
      "v0.5.1-alpha.1",
      "v0.10.0",
    ]

    assert.deepStrictEqual(
      ordered
        .toReversed()
        .map(version)
        .toSorted(compareReleaseVersions)
        .map(({ tag }) => tag),
      ordered,
    )
  })

  it("keeps everything before 1.0.0 a pre-release", () => {
    assert.isTrue(isPreRelease(version("v0.9.0")))
    assert.isTrue(isPreRelease(version("v1.0.0-rc.1")))
    assert.isFalse(isPreRelease(version("v1.0.0")))
  })

  it("does not step back within a line, but lets an older line have a patch", () => {
    const existing = ["v0.5.0", "v0.6.0-beta.1"].map(version)

    assert.isDefined(releaseOrderProblem(version("v0.6.0-alpha.2"), existing))
    assert.isDefined(releaseOrderProblem(version("v0.5.0-rc.3"), existing))
    assert.isUndefined(releaseOrderProblem(version("v0.5.1"), existing))
    assert.isUndefined(releaseOrderProblem(version("v0.6.0-rc.1"), existing))
  })

  it("finds the last candidate of a final version and the version before", () => {
    const existing = ["v0.4.0", "v0.5.0-rc.2", "v0.5.0-rc.1", "v0.6.0-rc.1"].map(version)

    assert.strictEqual(lastCandidate(version("v0.5.0"), existing)?.tag, "v0.5.0-rc.2")
    assert.isUndefined(lastCandidate(version("v0.5.0-rc.3"), existing))
    assert.isUndefined(lastCandidate(version("v0.5.1"), existing))
    assert.strictEqual(previousRelease(version("v0.5.0-alpha.1"), existing)?.tag, "v0.4.0")
  })

  it("gives an older line patches of its own only", () => {
    const branch = "refs/remotes/origin/release/0.5"

    assert.isUndefined(lineProblem(version("v0.5.1"), branch))
    assert.isUndefined(lineProblem(version("v0.5.2-rc.1"), branch))
    assert.isDefined(lineProblem(version("v0.5.0"), branch))
    assert.isDefined(lineProblem(version("v0.6.1"), branch))
    assert.isUndefined(lineProblem(version("v0.6.0"), "refs/remotes/origin/main"))
  })
})
