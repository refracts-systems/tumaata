import * as Schema from "effect/Schema"

const IsoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

export const InstantString = Schema.String.check(
  Schema.isPattern(IsoTimestamp),
  Schema.makeFilter((value) => !Number.isNaN(new Date(value).getTime()), {
    expected: "an ISO 8601 timestamp with a timezone",
  }),
)

/** A valid ISO 8601 calendar date (`YYYY-MM-DD`) without a time or zone. */
export const CalendarDate = Schema.String.check(
  Schema.makeFilter(
    (value) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
      const date = new Date(`${value}T00:00:00.000Z`)

      return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
    },
    { expected: "a valid ISO calendar date" },
  ),
)

export type CalendarDate = Schema.Schema.Type<typeof CalendarDate>

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export const daysBetween = (from: CalendarDate, to: CalendarDate): number =>
  Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000)

/** The calendar date `days` days after `date`. */
export const addDays = (date: CalendarDate, days: number): CalendarDate =>
  new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10)

const calendarDateFormat = (timeZone: string): Intl.DateTimeFormat | undefined => {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
  } catch {
    return undefined
  }
}

/** Whether `value` names a time zone this runtime knows, such as `Asia/Jakarta` or `UTC`. */
export const isTimeZone = (value: string): boolean => calendarDateFormat(value) !== undefined

/** An IANA time zone name this runtime knows. */
export const TimeZone = Schema.String.check(
  Schema.makeFilter((value) => isTimeZone(value.trim()), { expected: "a known IANA time zone" }),
)

const clockFormats = new Map<string, Intl.DateTimeFormat>()

/** What the clocks of `timeZone` show at `epochMillis`, as if that were UTC. */
const wallClock = (timeZone: string, epochMillis: number): number => {
  const format =
    clockFormats.get(timeZone) ??
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    })

  clockFormats.set(timeZone, format)

  const parts = new Map(
    format.formatToParts(epochMillis).map(({ type, value }) => [type, Number(value)]),
  )

  return Date.UTC(
    parts.get("year")!,
    parts.get("month")! - 1,
    parts.get("day"),
    parts.get("hour"),
    parts.get("minute"),
  )
}

/**
 * The instant, in epoch milliseconds, at which the clocks of a known `timeZone` show `minuteOfDay`
 * minutes after midnight of `date`. A time that a clock change skips gives the instant after it.
 */
export const instantIn = (timeZone: string, date: CalendarDate, minuteOfDay: number): number => {
  const shown = Date.parse(`${date}T00:00:00.000Z`) + minuteOfDay * 60_000
  const near = shown - (wallClock(timeZone, shown) - shown)

  return shown - (wallClock(timeZone, near) - near)
}

/** The calendar date at `epochMillis` in `timeZone`, or `undefined` when the zone is unknown. */
export const calendarDateIn = (timeZone: string, epochMillis: number): CalendarDate | undefined => {
  const parts = calendarDateFormat(timeZone)?.formatToParts(epochMillis)

  if (parts === undefined) return undefined

  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((candidate) => candidate.type === type)?.value

  return `${part("year")}-${part("month")}-${part("day")}`
}
