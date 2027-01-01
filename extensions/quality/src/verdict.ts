import type * as Schema from "effect/Schema"

import { evaluate, type InspectionResult } from "./characteristics.ts"
import type { DecideInspectionInput, Inspection, InspectionDecision } from "./contract.ts"
import { partitionProblem } from "./partition.ts"

export type Decide = Schema.Schema.Type<typeof DecideInspectionInput>

const failed = (results: ReadonlyArray<InspectionResult>) => results.some(({ passed }) => !passed)

export const accepted = (parts: Decide["parts"]) =>
  parts.reduce(
    (total, { outcome, quantity }) => (outcome === "accept" ? total + BigInt(quantity) : total),
    0n,
  )

const refused = (parts: Decide["parts"]) =>
  parts.reduce(
    (total, { outcome, quantity }) => (outcome === "accept" ? total : total + BigInt(quantity)),
    0n,
  )

/** Whether more defects were found than the sample allows. */
const exceeds = ({ acceptUpTo }: Inspection, { defectiveQuantity = "0" }: Decide) =>
  acceptUpTo !== null && BigInt(defectiveQuantity) > BigInt(acceptUpTo)

/** What is wrong with the number of units that were checked, if anything (QC-SAMPLE-1). */
const sampleProblem = (
  { quantity, sampleSize }: Inspection,
  { checkedQuantity, defectiveQuantity }: Decide,
) => {
  const checked = BigInt(checkedQuantity)

  if (checked > BigInt(quantity)) return "more units were checked than there are"

  if (BigInt(defectiveQuantity ?? "0") > checked) return "more units are defective than checked"

  if (sampleSize === null) return undefined

  if (checked < BigInt(sampleSize)) return `the sample is ${sampleSize} units`

  return defectiveQuantity === undefined ? "the defective units are not counted" : undefined
}

/**
 * Whether nothing was refused but the defects that a sample allows. Refusing more than was found
 * defective says that the goods were wrong in another way.
 */
const spotless = ({ acceptUpTo }: Inspection, { parts, defectiveQuantity = "0" }: Decide) => {
  const defective = BigInt(defectiveQuantity)

  return refused(parts) <= defective && (acceptUpTo !== null || defective === 0n)
}

/** The lots with units that were accepted, each once and in order. */
export const acceptedLots = (parts: InspectionDecision["parts"] | Decide["parts"]) => [
  ...new Set(
    parts
      .flatMap(({ outcome, identity }) => (outcome === "accept" ? (identity?.lots ?? []) : []))
      .map(({ code }) => code)
      .toSorted(),
  ),
]

/** What was found, or why the decision does not fit the inspection (QC-DEC-1). */
export const judge = (inspection: Inspection, decision: Decide) => {
  const { quantity, identity, characteristics } = inspection
  const { parts, note, retestOn } = decision

  const problem =
    sampleProblem(inspection, decision) ??
    partitionProblem({ quantity, identity: identity ?? undefined }, parts)

  if (problem !== undefined) return { problem }

  if (retestOn !== undefined && acceptedLots(parts).length === 0) {
    return { problem: "a retest date is for lots that are accepted" }
  }

  const evaluated = evaluate(characteristics, decision.findings)

  if ("problem" in evaluated) return evaluated

  const { results } = evaluated
  const failure = failed(results) || exceeds(inspection, decision)

  if (failure && accepted(parts) > 0n && note === undefined) {
    return { problem: "a note says why goods are accepted although the inspection failed" }
  }

  return { results, failure, passed: !failure && spotless(inspection, decision) }
}

export type Judged = Exclude<ReturnType<typeof judge>, { readonly problem: string }>

/** What the second function decides about; its approval stands for exactly this. */
export const factsOf = (inspection: Inspection, { failure }: Judged, parts: Decide["parts"]) => ({
  legalEntityId: inspection.legalEntityId,
  amount: "0.00",
  currency: null,
  measures: {
    second_release: inspection.secondRelease ? "yes" : "no",
    failed_results: failure ? "yes" : "no",
    accepted_quantity: String(accepted(parts)),
  },
})
