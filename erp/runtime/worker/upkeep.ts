import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { ExternalProviderUnavailable } from "../../../framework/modules/auth/mod.ts"
import { type UpkeepFinding, UpkeepRecorder } from "../../../framework/modules/authorization/mod.ts"

const dayMs = 86_400_000

/** Every secret is replaced once a year, and its owner hears of it a month before. */
const secretDays = { lasts: 365, notice: 30 } as const

/** Where ZITADEL tells of its flaws. The request carries nothing about this deployment. */
const advisoriesUrl =
  "https://api.github.com/repos/zitadel/zitadel/security-advisories?state=published&sort=published&direction=desc&per_page=100"

const Advisories = Schema.Array(
  Schema.Struct({
    html_url: Schema.String.check(Schema.isStartingWith("https://github.com/")),
    severity: Schema.NullOr(Schema.String),
    published_at: Schema.NullOr(Schema.String),
    vulnerabilities: Schema.NullOr(
      Schema.Array(Schema.Struct({ patched_versions: Schema.NullOr(Schema.String) })),
    ),
  }),
)

export type Advisory = Schema.Schema.Type<typeof Advisories>[number]

type Version = readonly [number, number, number]

const versionsIn = (text: string): ReadonlyArray<Version> =>
  Array.from(text.matchAll(/(\d+)\.(\d+)\.(\d+)/g), ([, major, minor, patch]) => [
    Number(major),
    Number(minor),
    Number(patch),
  ])

const compare = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

const urgent = new Set(["high", "critical"])

/**
 * What the notices say about the version that runs. A notice counts while the version that ends it, of
 * the same major version if there is one, is newer. Older versions than the affected ones count too:
 * the text about them has no fixed form, and a needless update does less harm than a missed one.
 * A high or critical notice counts at once. The others wait for the first day of the next month, so that
 * people hear of them together and once.
 */
export const providerFinding = (
  running: Version,
  advisories: ReadonlyArray<Advisory>,
  at: Date,
): UpkeepFinding => {
  const month = at.toISOString().slice(0, 7)

  const open = advisories.flatMap(
    ({ html_url: reference, severity, published_at: publishedAt, vulnerabilities }) => {
      const patched = (vulnerabilities ?? []).flatMap((each) =>
        versionsIn(each.patched_versions ?? ""),
      )

      const sameMajor = patched.filter(([major]) => major === running[0])

      const wanted = (sameMajor.length > 0 ? sameMajor : patched)
        .filter((version) => compare(version, running) > 0)
        .toSorted(compare)[0]

      // One notice can name a fix for each minor version that is still looked after.
      const isFixed = patched.some(
        (version) =>
          version[0] === running[0] && version[1] === running[1] && compare(version, running) <= 0,
      )

      return wanted === undefined || isFixed
        ? []
        : [
            {
              reference,
              wanted,
              isUrgent: severity !== null && urgent.has(severity),
              isTold: publishedAt === null || publishedAt.slice(0, 7) < month,
            },
          ]
    },
  )

  // The version that ends all of them, and the most urgent notice to read.
  const newest = open.toSorted((a, b) => compare(b.wanted, a.wanted))[0]
  const first = open.find(({ isUrgent }) => isUrgent) ?? open[0]

  return {
    subject: "identity_provider",
    state: first?.isUrgent === true ? "now" : open.some(({ isTold }) => isTold) ? "soon" : "fine",
    current: running.join("."),
    wanted: newest?.wanted.join(".") ?? null,
    reference: first?.reference ?? null,
  }
}

/** The version in the name of an image, such as `ghcr.io/zitadel/zitadel:v4.23.2`. */
export const imageVersion = (image: string) => versionsIn(image.split(":").at(-1) ?? "")[0]

const readAdvisories = Effect.tryPromise(async () => {
  const response = await fetch(advisoriesUrl, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "tumaata" },
    signal: AbortSignal.timeout(20_000),
  })

  if (!response.ok) throw new Error(`GitHub answered ${response.status}`)

  return Schema.decodeUnknownSync(Advisories)(await response.json())
}).pipe(
  Effect.tapError(({ cause }) => Effect.logError("the notices of ZITADEL were not read", cause)),
  Effect.mapError(() => new ExternalProviderUnavailable({})),
)

const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10)

/** Reads `name=2026-12-27 other=2026-11-02`, the days on which secrets were made. */
export const parseSecretDates = (text: string) =>
  new Map(
    text
      .split(/\s+/)
      .filter((entry) => entry !== "")
      .map((entry) => {
        const [name = "", day = ""] = entry.split("=")

        return [name, Number.isNaN(Date.parse(day)) ? undefined : day] as const
      }),
  )

export const secretFinding = (name: string, day: string | undefined, at: Date): UpkeepFinding => {
  const subject = `secret:${name}`

  // Nobody knows how old it is, so nobody replaces it either.
  if (day === undefined) {
    return { subject, state: "soon", current: null, wanted: null, reference: null }
  }

  const due = Date.parse(day) + secretDays.lasts * dayMs
  const left = due - at.getTime()
  const state = left <= 0 ? "now" : left <= secretDays.notice * dayMs ? "soon" : "fine"

  return { subject, state, current: day, wanted: dayOf(due), reference: null }
}

export type UpkeepSettings = {
  /** Undefined when the customer runs their own provider, or the deployment may not reach GitHub. */
  readonly zitadelVersion: Version | undefined
  readonly secretDates: ReadonlyMap<string, string | undefined>
}

/** Checks once. The secrets are recorded also when the notices cannot be read. */
export const checkUpkeepOnce = Effect.fn("Upkeep.checkOnce")(function* (
  { zitadelVersion, secretDates }: UpkeepSettings,
  at: Date,
) {
  const recorder = yield* UpkeepRecorder

  const record = Effect.fnUntraced(function* (
    prefix: string,
    findings: ReadonlyArray<UpkeepFinding>,
  ) {
    yield* recorder.replace(prefix, findings)

    // The operator of a deployment with several tenants has only this.
    for (const { subject, state, current, wanted, reference } of findings) {
      if (state !== "fine") {
        yield* Effect.logWarning("upkeep is due", { subject, state, current, wanted, reference })
      }
    }
  })

  yield* record(
    "secret:",
    Array.from(secretDates, ([name, day]) => secretFinding(name, day, at)),
  )

  if (zitadelVersion === undefined) return yield* record("identity_provider", [])

  const advisories = yield* readAdvisories.pipe(
    // A deployment that never reached GitHub must not look as if all were well.
    Effect.tapError(() =>
      recorder.recordFirst({
        subject: "identity_provider",
        state: "soon",
        current: zitadelVersion.join("."),
        wanted: null,
        reference: null,
      }),
    ),
  )

  yield* record("identity_provider", [providerFinding(zitadelVersion, advisories, at)])
})
