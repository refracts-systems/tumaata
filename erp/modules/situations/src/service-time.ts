import * as Schema from "effect/Schema"

import {
  addDays,
  CalendarDate,
  calendarDateIn,
  instantIn,
  TimeZone,
  TrimmedText,
} from "../../../../framework/foundation/mod.ts"

const minuteOf = (time: string) => {
  const [hour, minute] = time.split(":").map(Number)

  return hour! * 60 + minute!
}

/** A time of day; `24:00` ends a session at midnight. */
const TimeOfDay = Schema.String.check(
  Schema.isPattern(/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/, {
    expected: "a time from 00:00 to 24:00",
  }),
)

const Session = { start: TimeOfDay, end: TimeOfDay }

type SessionTimes = { readonly start: string; readonly end: string }

/** Every session ends after it starts, and the next one starts no earlier than that. */
const inOrder = (sessions: ReadonlyArray<SessionTimes>) =>
  sessions
    .toSorted((left, right) => left.start.localeCompare(right.start))
    .every(
      ({ start, end }, index, sorted) =>
        start < end && (index === 0 || sorted[index - 1]!.end <= start),
    )

const Weekday = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 7 }))

const weekdays = [1, 2, 3, 4, 5, 6, 7]

/**
 * The hours a legal entity promises service in, which count toward its targets. They say nothing
 * about when a person works: shifts and leave are not here. A session past midnight is written as
 * one on each of the two days.
 */
export const PublishedHours = Schema.Struct({
  timeZone: TimeZone,
  /** Sessions by weekday, 1 Monday to 7 Sunday. The time between two sessions is a break. */
  weekly: Schema.Array(Schema.Struct({ weekday: Weekday, ...Session })).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(70),
    Schema.makeFilter(
      (sessions) =>
        weekdays.every((day) => inOrder(sessions.filter(({ weekday }) => weekday === day))),
      { expected: "sessions that end after they start and do not overlap" },
    ),
  ),
  /** Dates with hours of their own; without a session, a day off. */
  exceptions: Schema.Array(
    Schema.Struct({
      day: CalendarDate,
      name: TrimmedText(120),
      sessions: Schema.Array(Schema.Struct(Session)).check(
        Schema.isMaxLength(10),
        Schema.makeFilter(inOrder, {
          expected: "sessions that end after they start and do not overlap",
        }),
      ),
    }),
  ).check(
    Schema.isMaxLength(1000),
    Schema.makeFilter((days) => new Set(days.map(({ day }) => day)).size === days.length, {
      expected: "each date at most once",
    }),
  ),
  /** What one working day of a promise counts for: 480 when two working days are 960 minutes. */
  nominalDayMinutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })),
})

export type PublishedHours = Schema.Schema.Type<typeof PublishedHours>

/** The hours as a clock keeps them: complete, so a later version does not change it (ADR-0198). */
export const ServiceHours = Schema.Struct({
  /** Null until the legal entity publishes hours. */
  version: Schema.NullOr(Schema.Int),
  ...PublishedHours.fields,
})

export type ServiceHours = Schema.Schema.Type<typeof ServiceHours>

type DayOff = { readonly day: string; readonly name: string }

const daysOff = (days: ReadonlyArray<DayOff>) => days.map((entry) => ({ ...entry, sessions: [] }))

/** A working day of the calendar counts whole, from midnight to midnight UTC. */
export const defaultHours = (
  days: ReadonlyArray<number>,
  nonWorkingDays: ReadonlyArray<DayOff>,
): ServiceHours => ({
  version: null,
  timeZone: "UTC",
  weekly: days.map((weekday) => ({ weekday, start: "00:00", end: "24:00" })),
  exceptions: daysOff(nonWorkingDays),
  nominalDayMinutes: 1440,
})

/** Published hours with the calendar's days off; a date the hours name themselves keeps its own. */
export const withDaysOff = (
  published: ServiceHours,
  nonWorkingDays: ReadonlyArray<DayOff>,
): ServiceHours => {
  const named = new Set(published.exceptions.map(({ day }) => day))

  return {
    ...published,
    exceptions: [
      ...published.exceptions,
      ...daysOff(nonWorkingDays.filter(({ day }) => !named.has(day))),
    ],
  }
}

const isoWeekday = (date: string) => ((new Date(`${date}T00:00:00.000Z`).getUTCDay() + 6) % 7) + 1

/** The sessions of a date as instants, in order. */
const sessionsOn = (hours: ServiceHours, date: string) =>
  (
    hours.exceptions.find(({ day }) => day === date)?.sessions ??
    hours.weekly.filter(({ weekday }) => weekday === isoWeekday(date))
  )
    .map(({ start, end }) => ({
      from: instantIn(hours.timeZone, date, minuteOf(start)),
      to: instantIn(hours.timeZone, date, minuteOf(end)),
    }))
    .toSorted((left, right) => left.from - right.from)

/** The service time between two instants, in milliseconds. */
export const serviceMillis = (hours: ServiceHours, from: number, to: number) => {
  let worked = 0

  for (
    let date = calendarDateIn(hours.timeZone, from)!;
    instantIn(hours.timeZone, date, 0) < to;
    date = addDays(date, 1)
  ) {
    for (const session of sessionsOn(hours, date)) {
      worked += Math.max(0, Math.min(session.to, to) - Math.max(session.from, from))
    }
  }

  return worked
}

const searchedDays = 3660

const dayMillis = ({ nominalDayMinutes }: ServiceHours, days: number) =>
  days * nominalDayMinutes * 60_000

/**
 * The instant at which `millis` of service time have passed since `from`; undefined when ten years
 * of these hours do not hold that much.
 */
export const serviceUntil = (hours: ServiceHours, from: number, millis: number) => {
  let left = millis
  let date = calendarDateIn(hours.timeZone, from)!

  for (let searched = 0; searched < searchedDays; searched += 1) {
    for (const session of sessionsOn(hours, date)) {
      const start = Math.max(session.from, from)
      const length = Math.max(0, session.to - start)

      if (length > 0 && left <= length) return start + left
      left -= length
    }

    date = addDays(date, 1)
  }

  return undefined
}

/** The instant `days` working days after `from`; `from` itself when these hours never hold that much. */
export const workingDaysAfter = (hours: ServiceHours, from: Date, days: number) =>
  new Date(serviceUntil(hours, from.getTime(), dayMillis(hours, days)) ?? from)

/** The latest instant from which `days` working days have passed at `to`, the mirror of `workingDaysAfter`. */
export const workingDaysBefore = (hours: ServiceHours, to: Date, days: number) => {
  let left = dayMillis(hours, days)
  let date = calendarDateIn(hours.timeZone, to.getTime())!

  for (let searched = 0; searched < searchedDays; searched += 1) {
    for (const session of sessionsOn(hours, date).toReversed()) {
      const end = Math.min(session.to, to.getTime())
      const length = Math.max(0, end - session.from)

      if (length > 0 && left <= length) return new Date(end - left)
      left -= length
    }

    date = addDays(date, -1)
  }

  return to
}
