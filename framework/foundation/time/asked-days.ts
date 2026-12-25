import * as Schema from "effect/Schema"

import { CalendarDate, InstantString } from "./mod.ts"

/**
 * The day one side of an order asked for and the day the other side promised (ADR-0221). Sales keeps
 * them for what leaves, Procurement for what arrives; the rules of a changed day are the same.
 */
export const DayKind = Schema.Literals(["requested", "promised"])

export type DayKind = Schema.Schema.Type<typeof DayKind>

export const RecordedDay = Schema.Struct({
  kind: DayKind,
  dueOn: CalendarDate,
  /** Why it is another day than before; null for the first one. */
  reason: Schema.NullOr(Schema.String),
  recordedBy: Schema.String,
  recordedAt: InstantString,
})

export type RecordedDay = Schema.Schema.Type<typeof RecordedDay>

type Dated = { readonly history: ReadonlyArray<RecordedDay> }

/** The day that counts: the last one recorded of its kind. */
export const latestDay = (history: ReadonlyArray<RecordedDay>, kind: DayKind) =>
  history.findLast((day) => day.kind === kind)?.dueOn ?? null

/**
 * The lines that a new day changes, each with the version it gets, and the first line whose earlier day
 * makes a reason necessary. Naming the day a line already has changes nothing.
 */
export const planDays = <Line extends Dated>(
  lines: ReadonlyArray<Line>,
  { kind, dueOn, reason }: Pick<RecordedDay, "kind" | "dueOn"> & { readonly reason?: string },
) => {
  const changed = lines.flatMap((line) =>
    latestDay(line.history, kind) === dueOn
      ? []
      : [{ line, version: line.history.filter((day) => day.kind === kind).length + 1 }],
  )

  return {
    changed,
    unexplained:
      reason === undefined ? changed.find(({ version }) => version > 1)?.line : undefined,
  }
}
