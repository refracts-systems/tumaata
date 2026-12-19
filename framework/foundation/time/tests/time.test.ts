import { assert, describe, it } from "@effect/vitest"
import * as Schema from "effect/Schema"

import { TimeZone, calendarDateIn, isTimeZone } from "../mod.ts"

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
