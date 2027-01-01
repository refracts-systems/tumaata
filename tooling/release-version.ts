/** The product versions of tumaata and the order in which they may follow each other (ADR-0307). */

export const channels = ["alpha", "beta", "rc"] as const

export type Channel = (typeof channels)[number] | "final"

export type ReleaseVersion = {
  readonly tag: string
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly channel: Channel
  /** The number behind the channel: 2 in `-beta.2`, and 0 for a final version. */
  readonly iteration: number
}

const number = String.raw`(0|[1-9]\d*)`

const pattern = new RegExp(
  String.raw`^v${number}\.${number}\.${number}(?:-(alpha|beta|rc)\.([1-9]\d*))?$`,
  "u",
)

/** Reads `v0.5.0-alpha.1` or `0.5.0-alpha.1`; anything else is no product version. */
export const parseReleaseVersion = (text: string): ReleaseVersion | undefined => {
  const tag = text.startsWith("v") ? text : `v${text}`
  const match = pattern.exec(tag)

  if (match === null) return undefined

  const [, major, minor, patch, channel, iteration] = match

  return {
    tag,
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    channel: channels.find((name) => name === channel) ?? "final",
    iteration: Number(iteration ?? 0),
  }
}

const rank = ({ channel }: ReleaseVersion) =>
  channel === "final" ? channels.length : channels.indexOf(channel)

export const compareReleaseVersions = (left: ReleaseVersion, right: ReleaseVersion): number =>
  left.major - right.major ||
  left.minor - right.minor ||
  left.patch - right.patch ||
  rank(left) - rank(right) ||
  left.iteration - right.iteration

/** The version that an alpha, beta, or release candidate prepares: `v0.5.0`. */
export const finalTagOf = ({ major, minor, patch }: ReleaseVersion): string =>
  `v${major}.${minor}.${patch}`

/** Everything before 1.0.0 is a pre-release too: nothing of it is supported in production. */
export const isPreRelease = ({ channel, major }: ReleaseVersion): boolean =>
  channel !== "final" || major === 0

/** The newest version before this one, which a reader compares it with. */
export const previousRelease = (
  version: ReleaseVersion,
  existing: ReadonlyArray<ReleaseVersion>,
): ReleaseVersion | undefined =>
  existing
    .filter((other) => compareReleaseVersions(other, version) < 0)
    .toSorted(compareReleaseVersions)
    .at(-1)

/** The release candidate that a final version must repeat, commit for commit. */
export const lastCandidate = (
  version: ReleaseVersion,
  existing: ReadonlyArray<ReleaseVersion>,
): ReleaseVersion | undefined =>
  version.channel === "final"
    ? existing
        .filter((other) => other.channel === "rc" && finalTagOf(other) === version.tag)
        .toSorted(compareReleaseVersions)
        .at(-1)
    : undefined

/** Why a new version may not follow the existing ones, or nothing when it may. */
export const releaseOrderProblem = (
  version: ReleaseVersion,
  existing: ReadonlyArray<ReleaseVersion>,
): string | undefined => {
  // A patch of an older line may come out after the first alpha of the next one.
  const newer = existing.find(
    (other) =>
      other.major === version.major &&
      other.minor === version.minor &&
      compareReleaseVersions(other, version) > 0,
  )

  return newer === undefined
    ? undefined
    : `${version.tag} would come after ${newer.tag}, which is higher`
}

/** The line that a branch keeps alive: `0.5` for `release/0.5`, and nothing for `main`. */
const lineOf = (branch: string) => /(?:^|\/)release\/(\d+\.\d+)$/u.exec(branch)?.[1]

/** An older line gets fixes only, and only its own. */
export const lineProblem = (version: ReleaseVersion, branch: string): string | undefined => {
  const line = lineOf(branch)

  return line === undefined || (line === `${version.major}.${version.minor}` && version.patch > 0)
    ? undefined
    : `${branch} publishes patches of ${line} only, such as v${line}.1`
}
