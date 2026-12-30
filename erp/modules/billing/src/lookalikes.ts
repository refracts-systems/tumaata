import * as Schema from "effect/Schema"

/** What two bills of one supplier have in common, the strongest sign of a second bill first (ADR-0261). */
export const LookalikeKind = Schema.Literals([
  "same_number",
  "other_writing",
  "one_character",
  "same_day_total",
])

export type LookalikeKind = Schema.Schema.Type<typeof LookalikeKind>

/** Posted and payable, posted with its payment held, or not posted. The other bill is always named. */
export const LookalikeAction = Schema.Literals(["warn", "hold", "refuse"])

export type LookalikeAction = Schema.Schema.Type<typeof LookalikeAction>
