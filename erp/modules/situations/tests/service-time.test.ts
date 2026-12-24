import { assert, describe, it } from "@effect/vitest"
import * as Schema from "effect/Schema"

import {
  defaultHours,
  PublishedHours,
  serviceMillis,
  serviceUntil,
  type ServiceHours,
} from "../mod.ts"

const minute = 60_000

const week = (...days: ReadonlyArray<number>) =>
  days.flatMap((weekday) => [
    { weekday, start: "08:00", end: "12:00" },
    { weekday, start: "13:00", end: "17:00" },
  ])

const office: ServiceHours = {
  version: 1,
  timeZone: "Asia/Jakarta",
  weekly: week(1, 2, 3, 4, 5),
  exceptions: [
    { day: "2026-12-07", name: "Libur", sessions: [] },
    { day: "2026-12-12", name: "Lembur", sessions: [{ start: "09:00", end: "10:00" }] },
  ],
  nominalDayMinutes: 480,
}

const at = (local: string) => Date.parse(`2026-12-${local}:00+07:00`)
const worked = (from: string, to: string) => serviceMillis(office, at(from), at(to)) / minute

describe("service time", () => {
  it("counts sessions and leaves out breaks, nights, weekends, and days off", () => {
    assert.deepStrictEqual(
      [
        worked("04T16:30", "04T17:00"),
        worked("04T16:30", "08T08:00"),
        worked("08T11:30", "08T13:30"),
        worked("08T12:10", "08T12:50"),
        worked("08T00:00", "09T00:00"),
        worked("11T17:00", "14T08:00"),
        worked("08T10:00", "08T10:00"),
      ],
      [30, 30, 60, 0, 480, 60, 0],
    )
  })

  it("finds when so much time has passed, and gives the same time back", () => {
    for (const minutes of [1, 30, 31, 270, 480, 960, 5000]) {
      const until = serviceUntil(office, at("04T16:30"), minutes * minute)!
      assert.strictEqual(serviceMillis(office, at("04T16:30"), until), minutes * minute)
    }

    assert.strictEqual(serviceUntil(office, at("04T16:30"), 30 * minute), at("04T17:00"))
    assert.strictEqual(serviceUntil(office, at("04T16:30"), 31 * minute), at("08T08:01"))
  })

  it("counts a working day of the calendar whole until hours are published", () => {
    const hours = defaultHours([1, 2, 3, 4, 5], [{ day: "2026-12-07", name: "Libur" }])
    const friday = Date.parse("2026-12-04T10:00:00.000Z")

    assert.strictEqual(
      serviceUntil(hours, friday, hours.nominalDayMinutes * minute),
      Date.parse("2026-12-08T10:00:00.000Z"),
    )
  })

  it("refuses hours that cannot be worked", () => {
    const accepted = (change: Partial<typeof PublishedHours.Encoded>) =>
      Schema.is(PublishedHours)({ ...office, ...change })

    assert.isTrue(accepted({}))
    assert.isTrue(accepted({ weekly: [{ weekday: 7, start: "00:00", end: "24:00" }] }))

    for (const change of [
      { weekly: [] },
      { weekly: [{ weekday: 1, start: "17:00", end: "08:00" }] },
      { weekly: [...week(1), { weekday: 1, start: "11:00", end: "14:00" }] },
      { weekly: [{ weekday: 1, start: "8:00", end: "17:00" }] },
      { timeZone: "Asia/Nowhere" },
      { nominalDayMinutes: 0 },
      { exceptions: [office.exceptions[0]!, office.exceptions[0]!] },
    ]) {
      assert.isFalse(accepted(change))
    }
  })
})
