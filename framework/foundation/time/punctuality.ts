import * as Schema from "effect/Schema"

import { CalendarDate } from "./mod.ts"

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/**
 * How many order lines kept their day (ADR-0224). Counts and not percentages, so that figures can be
 * added up and nobody reads a percentage of two lines as a trend.
 */
export const PunctualityCounts = Schema.Struct({
  /** The lines whose first day fell in the period. The next three are parts of it. */
  lines: Count,
  /** Complete by the first day that was promised. */
  onFirstDay: Count,
  /** Complete by the last day that was promised, so also after a day that was moved. */
  onLastDay: Count,
  /** Not complete to this day, whatever was promised. */
  incomplete: Count,
  /** The lines of these for which a day was asked, and how many were complete by it. */
  asked: Count,
  onAskedDay: Count,
  /** Lines of orders that were cancelled after they were confirmed. They are not in `lines`. */
  cancelled: Count,
})

export type PunctualityCounts = Schema.Schema.Type<typeof PunctualityCounts>

/** The longest period of one question. */
const maximumDays = 366

type Period = { readonly from: string; readonly to: string }

/** A period in order and of at most a year. */
export const punctualityPeriod = <T extends Period>() =>
  Schema.makeFilter<T>(
    ({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) < maximumDays * 86_400_000,
    { expected: `a period of at most ${maximumDays} days` },
  )

export const PunctualityPeriod = { from: CalendarDate, to: CalendarDate }

/** The days of one line and whether it was complete by each. */
export type DatedLine = {
  readonly cancelled: boolean
  readonly onFirstDay: boolean
  readonly onLastDay: boolean
  readonly complete: boolean
  /** Null when nobody asked for a day. */
  readonly onAskedDay: boolean | null
}

export const countPunctuality = (dated: ReadonlyArray<DatedLine>): PunctualityCounts => {
  const lines = dated.filter(({ cancelled }) => !cancelled)
  const count = (is: (line: DatedLine) => boolean) => lines.filter(is).length

  return {
    lines: lines.length,
    onFirstDay: count(({ onFirstDay }) => onFirstDay),
    onLastDay: count(({ onLastDay }) => onLastDay),
    incomplete: count(({ complete }) => !complete),
    asked: count(({ onAskedDay }) => onAskedDay !== null),
    onAskedDay: count(({ onAskedDay }) => onAskedDay === true),
    cancelled: dated.length - lines.length,
  }
}
