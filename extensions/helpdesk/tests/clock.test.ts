import { assert, describe, it } from "@effect/vitest"

import type { ServiceHours } from "../../../erp/modules/situations/mod.ts"
import {
  type Clock,
  dueOf,
  finished,
  measure,
  paused,
  resumed,
  retargeted,
  started,
} from "../src/clock.ts"

const hours: ServiceHours = {
  version: 1,
  timeZone: "Asia/Jakarta",
  weekly: [1, 2, 3, 4, 5].flatMap((weekday) => [
    { weekday, start: "08:00", end: "12:00" },
    { weekday, start: "13:00", end: "17:00" },
  ]),
  exceptions: [{ day: "2026-12-07", name: "Libur", sessions: [] }],
  nominalDayMinutes: 480,
}

/** A time in Jakarta in December 2026. */
const at = (local: string) => new Date(`2026-12-${local}:00+07:00`)
const messageId = "01920000-0000-7000-8000-000000000001"

const opened = (targetMinutes: number | null = 960): Clock => ({
  targetMinutes,
  targetSince: at("04T16:30"),
  hours,
  finishedAt: null,
  breachedAt: null,
  segments: started("ani", at("04T16:30")),
})

const ask = (clock: Clock, from: string, review: string) =>
  paused(clock, { actor: "budi", note: "Menunggu foto", messageId, reviewAt: at(review) }, at(from))

const shown = (clock: Clock, now: string) => {
  const { state, usedMinutes, usedPercent, breachedAt } = measure(clock, at(now))

  return [state, usedMinutes, usedPercent, breachedAt !== null]
}

// [HD-SLA-1] The worked example of docs/proposals/scope-sla-and-work.md, section 3.
describe("a clock of a ticket", () => {
  it("counts the service time of its running segments", () => {
    const before = opened()
    assert.deepStrictEqual(dueOf(before), at("09T16:30"))
    assert.deepStrictEqual(shown(before, "04T17:00"), ["running", 30, 3, false])

    const clock = ask(before, "08T08:00", "09T08:00")

    assert.deepStrictEqual(
      ["08T11:00", "09T10:00", "09T16:30", "10T11:30", "10T16:30", "10T16:31"].map((now) =>
        shown(clock, now),
      ),
      [
        ["paused", 30, 3, false],
        ["running", 150, 15, false],
        ["running", 480, 50, false],
        ["running", 720, 75, false],
        ["running", 960, 100, false],
        ["running", 961, 100, true],
      ],
    )
    assert.deepStrictEqual(measure(clock, at("10T11:30")).thresholds, [
      { percent: 50, at: at("09T16:30").toISOString(), reached: true },
      { percent: 75, at: at("10T11:30").toISOString(), reached: true },
      { percent: 100, at: at("10T16:30").toISOString(), reached: false },
    ])
  })

  // [HD-ASK-1]
  it("goes on at the answer or at the time to look again, whichever comes first, and once", () => {
    const clock = ask(opened(), "08T08:00", "09T10:00")
    const answer = { cause: "answered", actor: "ani" } as const
    const causes = (of: Clock) => of.segments.map(({ mode, cause }) => `${mode} ${cause}`)

    const early = resumed(clock, answer, at("08T13:00"))
    assert.deepStrictEqual(causes(early), ["running started", "paused asked", "running answered"])
    assert.deepStrictEqual(shown(early, "08T14:00"), ["running", 90, 9, false])

    // The answer comes after the review time already let the clock go on.
    const late = resumed(clock, answer, at("09T11:00"))
    assert.deepStrictEqual(causes(late), ["running started", "paused asked", "running review_due"])
    assert.deepStrictEqual(shown(late, "09T11:00"), ["running", 90, 9, false])
    assert.deepStrictEqual(resumed(late, answer, at("09T11:30")).segments, late.segments)

    // Asking again after the review time keeps the stretch that ran in between.
    assert.deepStrictEqual(causes(ask(clock, "09T11:00", "10T08:00")), [
      "running started",
      "paused asked",
      "running review_due",
      "paused asked",
    ])
  })

  it("keeps the time used and a breach when the target changes", () => {
    const shorter = retargeted(opened(), 240, "budi", at("08T10:30"))
    assert.deepStrictEqual(shown(shorter, "08T10:30"), ["running", 180, 75, false])
    assert.deepStrictEqual(dueOf(shorter), at("08T11:30"))

    // Already past the new target: late from when it was given, not from before.
    const tight = retargeted(opened(), 60, "budi", at("08T10:30"))
    assert.deepStrictEqual(dueOf(tight), at("08T10:30"))

    const longer = retargeted(shorter, 2000, "budi", at("08T14:00"))
    assert.deepStrictEqual(shown(longer, "08T14:00"), ["running", 330, 16, true])
    assert.strictEqual(measure(longer, at("08T14:00")).breachedAt, at("08T11:30").toISOString())
  })

  it("stands still when it is finished, and measures without a promise", () => {
    const done = finished(ask(opened(), "08T08:00", "09T08:00"), at("08T09:00"))
    assert.deepStrictEqual(shown(done, "20T09:00"), ["finished", 30, 3, false])
    assert.strictEqual(measure(done, at("20T09:00")).dueAt, at("10T08:30").toISOString())

    const open = measure(opened(null), at("08T09:00"))
    assert.deepStrictEqual(
      [open.usedMinutes, open.usedPercent, open.dueAt, open.thresholds],
      [90, null, null, []],
    )
  })
})
