import { assert, describe, it } from "@effect/vitest"
import * as Schema from "effect/Schema"

import { TimeZone, calendarDateIn, instantIn, isTimeZone } from "../mod.ts"

const evening = Date.parse("2027-01-10T18:00:00.000Z")

describe("calendarDateIn", () => {
  it("gives the date in the named time zone, not in UTC", () => {
    assert.strictEqual(calendarDateIn("UTC", evening), "2027-01-10")
    assert.strictEqual(calendarDateIn("Asia/Jakarta", evening), "2027-01-11")
    assert.strictEqual(calendarDateIn("America/Los_Angeles", evening), "2027-01-10")
  })

  it("gives no date for an unknown time zone", () => {
    assert.isUndefined(calendarDateIn("Mars/Olympus_Mons", evening))
  })
})

describe("TimeZone", () => {
  it("accepts known zones and refuses unknown ones", () => {
    assert.isTrue(isTimeZone("UTC"))
    assert.isTrue(Schema.is(TimeZone)("Asia/Jakarta"))
    assert.isFalse(Schema.is(TimeZone)("Mars/Olympus_Mons"))
    assert.isFalse(Schema.is(TimeZone)(" "))
  })
})

describe("instantIn", () => {
  it("finds when the clocks of a zone show a time, also around a clock change", () => {
    const at = (zone: string, date: string, minute: number) =>
      new Date(instantIn(zone, date, minute)).toISOString()

    assert.strictEqual(at("Asia/Jakarta", "2026-12-04", 990), "2026-12-04T09:30:00.000Z")
    assert.strictEqual(at("Asia/Jayapura", "2026-12-04", 0), "2026-12-03T15:00:00.000Z")
    assert.strictEqual(at("UTC", "2026-12-04", 1440), "2026-12-05T00:00:00.000Z")
    // New York goes from -5 to -4 at 02:00 on 14 March 2027, and back on 7 November.
    assert.strictEqual(at("America/New_York", "2027-03-14", 60), "2027-03-14T06:00:00.000Z")
    assert.strictEqual(at("America/New_York", "2027-03-14", 240), "2027-03-14T08:00:00.000Z")
    assert.strictEqual(at("America/New_York", "2027-11-07", 240), "2027-11-07T09:00:00.000Z")
  })
})
