import * as Schema from "effect/Schema"

import { minor, normalize } from "./amounts.ts"

const MeasureName = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]*$/))

/** A plain number with at most two decimals, such as a percent or a quantity. */
const Decimal = Schema.String.check(Schema.isPattern(/^\d{1,18}(\.\d{1,2})?$/))
const Choice = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,99}$/))

/**
 * Something the owner of a subject type says about each of its requests, beside the amount (ADR-0195).
 * Approvals compares it and knows no business meaning of it. `choices` is the closed list of a choice
 * measure and empty for the others.
 */
export const ApprovalMeasure = Schema.Struct({
  name: MeasureName,
  kind: Schema.Literals(["money", "percent", "quantity", "choice"]),
  choices: Schema.Array(Choice),
})

export type ApprovalMeasure = Schema.Schema.Type<typeof ApprovalMeasure>

/** The values of a request by measure name. */
export const MeasureValues = Schema.Record(MeasureName, Schema.String)

export type MeasureValues = Schema.Schema.Type<typeof MeasureValues>

const RangeTest = Schema.Struct({
  measure: MeasureName,
  above: Decimal,
  upTo: Schema.NullOr(Decimal),
})

const ChoiceTest = Schema.Struct({
  measure: MeasureName,
  oneOf: Schema.Array(Choice).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
})

/** One condition on a measure: a range above and up to a number, or one of some choices. */
export const MeasureTest = Schema.Union([RangeTest, ChoiceTest])

export type MeasureTest = Schema.Schema.Type<typeof MeasureTest>

/** What a step asks of a request; without an amount range and tests it covers every request. */
export type StepCondition = {
  readonly above: string | null
  readonly upTo: string | null
  readonly tests: ReadonlyArray<MeasureTest>
}

/** What a request says about its document. */
export type Facts = { readonly amount: string; readonly measures: MeasureValues }

const inRange = (value: string, above: string, upTo: string | null) =>
  minor(value) > minor(above) && (upTo === null || minor(value) <= minor(upTo))

/** A measure the request does not state counts as met, so that a gap asks for an approval. */
const holds = (test: MeasureTest, measures: MeasureValues) => {
  const value = measures[test.measure]

  if (value === undefined) return true

  return "oneOf" in test ? test.oneOf.includes(value) : inRange(value, test.above, test.upTo)
}

/** Whether every test of a step holds, whatever the amount. */
export const meetsTests = (step: StepCondition, measures: MeasureValues) =>
  step.tests.every((test) => holds(test, measures))

/**
 * Whether a step covers a request: its amount range and every one of its tests hold. The amount is in the
 * currency of the step.
 */
export const covers = (step: StepCondition, { amount, measures }: Facts) =>
  (step.above === null || inRange(amount, step.above, step.upTo)) && meetsTests(step, measures)

/** Why a test cannot be part of a policy for these measures, if it cannot. */
export const testProblem = (
  test: MeasureTest,
  measures: ReadonlyArray<ApprovalMeasure> | undefined,
) => {
  const isRange = !("oneOf" in test)

  if (isRange && test.upTo !== null && minor(test.upTo) <= minor(test.above)) {
    return "a range must end above where it starts"
  }

  // Without the released subjects, as in a test of this module alone, any measure is accepted.
  if (measures === undefined) return undefined

  const measure = measures.find(({ name }) => name === test.measure)

  if (measure === undefined) return `unknown measure ${test.measure}`

  if (isRange === (measure.kind === "choice")) return `the wrong kind of test for ${measure.name}`

  return isRange || test.oneOf.every((choice) => measure.choices.includes(choice))
    ? undefined
    : `unknown choice of ${measure.name}`
}

/** The values in the form they are stored and compared in; numbers have two decimals. */
export const normalizeMeasures = (measures: MeasureValues): MeasureValues =>
  Object.fromEntries(
    Object.entries(measures).map(([name, value]) => [
      name,
      Schema.is(Decimal)(value) ? normalize(value) : value,
    ]),
  )

/** What a document says in its own currency; null is the base currency of its legal entity. */
type StatedFacts = Facts & { readonly currency: string | null }

/** A request as it keeps them: `converted` is what the document said when its limits were in another currency. */
type KeptFacts = StatedFacts & {
  readonly converted: { readonly amount: string; readonly currency: string } | null
}

/** What the document said when it was submitted, before any conversion. */
export const statedAmount = ({
  amount,
  currency,
  converted,
}: Omit<KeptFacts, "measures">): { readonly amount: string; readonly currency: string | null } =>
  converted ?? { amount, currency }

/**
 * Whether an approval stands for exactly these facts, as ADR-0125 asks of the amount. It looks at what the
 * document says and never at the rate, so a rate of a later day takes no approval away (ADR-0302).
 */
export const standsFor = (approved: KeptFacts, facts: StatedFacts) => {
  const stated = statedAmount(approved)
  const names = new Set([...Object.keys(approved.measures), ...Object.keys(facts.measures)])
  const measures = normalizeMeasures(facts.measures)

  return (
    minor(stated.amount) === minor(facts.amount) &&
    (stated.currency === null || facts.currency === null || stated.currency === facts.currency) &&
    [...names].every((name) => approved.measures[name] === measures[name])
  )
}
