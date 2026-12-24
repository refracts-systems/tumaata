import * as Schema from "effect/Schema"

import { NonNegativeQuantity, PositiveQuantity } from "../../../framework/foundation/mod.ts"

/** From how many units a sample applies, how large it is, and how many defects still pass. */
const SamplingTier = Schema.Struct({
  fromQuantity: PositiveQuantity,
  sampleSize: PositiveQuantity,
  acceptUpTo: NonNegativeQuantity,
}).check(
  Schema.makeFilter(({ sampleSize, acceptUpTo }) => BigInt(acceptUpTo) < BigInt(sampleSize), {
    expected: "fewer accepted defects than units in the sample",
  }),
)

type Tier = Schema.Schema.Type<typeof SamplingTier>

const inOrder = (tiers: ReadonlyArray<Tier>) =>
  tiers.every(({ fromQuantity }, index) =>
    index === 0
      ? fromQuantity === "1"
      : BigInt(tiers[index - 1]!.fromQuantity) < BigInt(fromQuantity),
  )

/** A sampling table such as one a company takes from ISO 2859-1 (ADR-0203). */
export const SamplingPlan = Schema.Array(SamplingTier)
  .check(Schema.isMinLength(1), Schema.isMaxLength(30))
  .check(Schema.makeFilter(inOrder, { expected: "tiers from 1 unit on, each larger once" }))

export type SamplingPlan = Schema.Schema.Type<typeof SamplingPlan>

const Count = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }))

/** How the record of a supplier changes what is inspected (ADR-0203). */
export const SupplierLevels = Schema.Struct({
  /** How many arrivals must pass after one that failed, before the normal sample returns. */
  tightenedFor: Count(1, 50),
  /** The sample until then; null checks every unit and accepts no defect. */
  tightenedSampling: Schema.NullOr(SamplingPlan),
  /** After `after` arrivals passed in a row, one in `inspectOneIn` is inspected; null never skips. */
  relaxed: Schema.NullOr(Schema.Struct({ after: Count(1, 100), inspectOneIn: Count(2, 100) })),
}).check(
  Schema.makeFilter(
    ({ tightenedFor, relaxed }) => relaxed === null || relaxed.after >= tightenedFor,
    { expected: "a relaxed level that starts no earlier than the tightened one ends" },
  ),
)

export type SupplierLevels = Schema.Schema.Type<typeof SupplierLevels>

export const InspectionLevel = Schema.Literals(["tightened", "normal", "relaxed"])

export type InspectionLevel = Schema.Schema.Type<typeof InspectionLevel>

/** How many of the newest verdicts decide the level. */
export const historyOf = ({ tightenedFor, relaxed }: SupplierLevels) =>
  relaxed?.after ?? tightenedFor

/** The level that follows from whether each inspection passed, the newest first (QC-LEVEL-1). */
export const levelOf = (
  levels: SupplierLevels,
  passed: ReadonlyArray<boolean>,
): InspectionLevel => {
  const failure = passed.indexOf(false)
  const streak = failure === -1 ? passed.length : failure

  if (failure !== -1 && streak < levels.tightenedFor) return "tightened"

  return levels.relaxed !== null && streak >= levels.relaxed.after ? "relaxed" : "normal"
}

export type Sample = { readonly sampleSize: string; readonly acceptUpTo: string }

/** The sample a plan asks for, never more than there is; undefined without a plan (QC-SAMPLE-1). */
export const sampleFor = (plan: SamplingPlan | null, quantity: string): Sample | undefined => {
  const units = BigInt(quantity)
  const tier = plan?.findLast(({ fromQuantity }) => BigInt(fromQuantity) <= units)

  if (tier === undefined) return undefined

  const { sampleSize, acceptUpTo } = tier

  if (BigInt(sampleSize) <= units) return { sampleSize, acceptUpTo }

  // Too few units to fill the sample: every unit is looked at, and not all of them may be defects.
  return {
    sampleSize: quantity,
    acceptUpTo: BigInt(acceptUpTo) < units ? acceptUpTo : String(units - 1n),
  }
}

/** What a level asks of an arrival: a tightened one without a plan of its own checks every unit. */
export const sampleAt = (
  level: InspectionLevel,
  rule: {
    readonly sampling: SamplingPlan | null
    readonly supplierLevels: SupplierLevels | null
  },
  quantity: string,
): Sample | undefined =>
  level === "tightened"
    ? (sampleFor(rule.supplierLevels?.tightenedSampling ?? null, quantity) ?? {
        sampleSize: quantity,
        acceptUpTo: "0",
      })
    : sampleFor(rule.sampling, quantity)
