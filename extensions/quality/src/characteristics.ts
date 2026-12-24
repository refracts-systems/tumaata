import * as Schema from "effect/Schema"

import { TrimmedText } from "../../../framework/foundation/mod.ts"

const digits = 6

const Measured = Schema.String.check(
  Schema.isPattern(/^-?\d{1,12}(\.\d{1,6})?$/, { expected: "a number with at most six decimals" }),
)

const Code = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]{0,39}$/, { expected: "a code such as moisture" }),
)

/** A decimal as whole millionths, so that a limit is compared exactly. */
const millionths = (value: string) => {
  const [whole = "0", fraction = ""] = value.replace("-", "").split(".")
  const size = BigInt(whole + fraction.padEnd(digits, "0"))

  return value.startsWith("-") ? -size : size
}

/** One thing that is checked: a measurement within limits, or a question that must be answered yes. */
export const Characteristic = Schema.Union([
  Schema.Struct({
    code: Code,
    label: TrimmedText(120),
    kind: Schema.Literal("range"),
    /** The lowest and highest value that pass; one of them can be open. */
    min: Schema.NullOr(Measured),
    max: Schema.NullOr(Measured),
    unit: Schema.NullOr(TrimmedText(20)),
  }).check(
    Schema.makeFilter(
      ({ min, max }) =>
        (min !== null || max !== null) &&
        (min === null || max === null || millionths(min) <= millionths(max)),
      { expected: "a range with at least one limit, the lowest first" },
    ),
  ),
  Schema.Struct({ code: Code, label: TrimmedText(120), kind: Schema.Literal("yes_no") }),
])

export type Characteristic = Schema.Schema.Type<typeof Characteristic>

export const Characteristics = Schema.Array(Characteristic)
  .check(Schema.isMaxLength(50))
  .check(
    Schema.makeFilter(
      (characteristics) =>
        new Set(characteristics.map(({ code }) => code)).size === characteristics.length,
      { expected: "each characteristic once" },
    ),
  )

export const Finding = Schema.Struct({ code: Code, value: Schema.String })

export type Finding = Schema.Schema.Type<typeof Finding>

export const InspectionResult = Schema.Struct({ ...Finding.fields, passed: Schema.Boolean })

export type InspectionResult = Schema.Schema.Type<typeof InspectionResult>

const isMeasured = Schema.is(Measured)

/** Whether a value passes, or undefined when it does not answer the characteristic. */
const passes = (characteristic: Characteristic, value: string) => {
  if (characteristic.kind === "yes_no") {
    return value === "yes" || value === "no" ? value === "yes" : undefined
  }

  if (!isMeasured(value)) return undefined

  const { min, max } = characteristic
  const measured = millionths(value)

  return (
    (min === null || measured >= millionths(min)) && (max === null || measured <= millionths(max))
  )
}

/** The results of every characteristic, or what is wrong with the findings (QC-DEC-1). */
export const evaluate = (
  characteristics: ReadonlyArray<Characteristic>,
  findings: ReadonlyArray<Finding>,
): { readonly results: ReadonlyArray<InspectionResult> } | { readonly problem: string } => {
  const values = new Map(findings.map(({ code, value }) => [code, value]))
  const known = new Set(characteristics.map(({ code }) => code))
  const unknown = findings.find(({ code }) => !known.has(code))

  if (unknown !== undefined) return { problem: `${unknown.code} is not checked here` }

  if (values.size !== findings.length) return { problem: "a characteristic has two results" }

  const results: InspectionResult[] = []

  for (const characteristic of characteristics) {
    const value = values.get(characteristic.code)
    const passed = value === undefined ? undefined : passes(characteristic, value)

    if (value === undefined || passed === undefined) {
      return { problem: `${characteristic.code} has no usable result` }
    }

    results.push({ code: characteristic.code, value, passed })
  }

  return { results }
}
