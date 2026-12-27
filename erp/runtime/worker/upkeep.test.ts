import { readFile } from "node:fs/promises"

import { assert, it } from "@effect/vitest"

import {
  type Advisory,
  imageVersion,
  parseSecretDates,
  providerFinding,
  secretFinding,
} from "./upkeep.ts"
import { readUpkeepSettings } from "./upkeep-main.ts"

const notice = (
  name: string,
  severity: string,
  ...patched: ReadonlyArray<string | null>
): Advisory => ({
  html_url: `https://github.com/zitadel/zitadel/security/advisories/${name}`,
  severity,
  published_at: "2026-11-20T10:00:00Z",
  vulnerabilities: patched.map((patched_versions) => ({ patched_versions })),
})

// The forms in which ZITADEL wrote its notices in 2026.
const notices = [
  notice("later", "high", "4.23.2"),
  notice("medium", "medium", "4.23.1"),
  notice("both", "critical", "4.17.3", "3.4.16"),
  notice("two-minors", "high", "4.19.5, 4.18.9"),
  notice("no-fix-yet", "high", null),
]

const december = new Date("2026-12-27T00:00:00Z")

// ADR-0243.
it("knows from the notices whether the version that runs has a flaw", () => {
  const found = (image: string) => {
    const { state, wanted, reference } = providerFinding(imageVersion(image)!, notices, december)

    return [state, wanted, reference?.split("/").at(-1)]
  }

  assert.deepStrictEqual(found("ghcr.io/zitadel/zitadel:v4.23.2"), ["fine", null, undefined])
  assert.deepStrictEqual(found("ghcr.io/zitadel/zitadel:v5.0.0"), ["fine", null, undefined])
  assert.deepStrictEqual(found("mirror.example.test:5000/zitadel:4.23.1"), [
    "now",
    "4.23.2",
    "later",
  ])
  assert.deepStrictEqual(found("zitadel:v3.4.15")[0], "now")
  assert.strictEqual(providerFinding([4, 23, 0], notices.slice(1), december).state, "soon")

  // A fix for another minor version is not one for this.
  const minors = notices.slice(3, 4)
  assert.strictEqual(providerFinding([4, 19, 0], minors, december).wanted, "4.19.5")
  assert.strictEqual(providerFinding([4, 18, 9], minors, december).state, "fine")
})

// ADR-0244.
it("tells of an ordinary flaw with the others of its month, and of a serious one at once", () => {
  const stateOf = (severity: string, at: string) =>
    providerFinding([4, 23, 0], [notice("one", severity, "4.23.1")], new Date(at))

  assert.strictEqual(stateOf("medium", "2026-11-30T23:00:00Z").state, "fine")
  assert.strictEqual(stateOf("medium", "2026-11-30T23:00:00Z").wanted, "4.23.1")
  assert.strictEqual(stateOf("medium", "2026-12-01T00:00:00Z").state, "soon")
  assert.strictEqual(stateOf("high", "2026-11-20T11:00:00Z").state, "now")
})

it("asks for a new secret a month before it is a year old, and when nobody wrote down its age", () => {
  const at = new Date("2027-12-01T00:00:00Z")
  const stateOf = (day: string | undefined) => secretFinding("database", day, at).state

  assert.deepStrictEqual(["2027-06-01", "2026-12-27", "2026-11-30", undefined].map(stateOf), [
    "fine",
    "soon",
    "now",
    "soon",
  ])
  assert.strictEqual(secretFinding("database", "2026-12-27", at).wanted, "2027-12-27")
  assert.deepStrictEqual(
    [...parseSecretDates(" smtp=2026-12-27  database=yesterday ")],
    [
      ["smtp", "2026-12-27"],
      ["database", undefined],
    ],
  )
})

it("looks at the secrets a deployment has, and at ZITADEL only when it runs one", () => {
  const read = (values: Record<string, string>) =>
    readUpkeepSettings({ get: (name) => values[name] })

  const image = "ghcr.io/zitadel/zitadel:v4.23.2"

  const settings = read({
    TUMAATA_ZITADEL_IMAGE: image,
    TUMAATA_EMAIL_SENDING: "true",
    TUMAATA_IDENTITY_SECRET_DATES: "operator=2026-12-27",
    TUMAATA_SECRET_DATES: "database=2026-12-20",
  })

  assert.deepStrictEqual(settings.zitadelVersion, [4, 23, 2])
  assert.deepStrictEqual(Object.fromEntries(settings.secretDates), {
    database: "2026-12-20",
    smtp: undefined,
    operator: "2026-12-27",
  })
  assert.isUndefined(read({}).zitadelVersion)
  assert.isUndefined(
    read({ TUMAATA_ZITADEL_IMAGE: image, TUMAATA_ZITADEL_ADVISORIES: "off" }).zitadelVersion,
  )
})

it("checks the version that the entry profile runs", async () => {
  const compose = await readFile("deploy/entry/compose.yaml", "utf8")

  const versions = new Set(
    Array.from(compose.matchAll(/ghcr\.io\/zitadel\/zitadel(?:-login)?:(\S+)/g), ([, tag]) => tag),
  )

  assert.strictEqual(versions.size, 1)
  assert.match(compose, /TUMAATA_ZITADEL_IMAGE: ghcr\.io\/zitadel\/zitadel:v/)
})
