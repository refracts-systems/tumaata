import {
  formatSignedMinor,
  requireSignedMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import type { KpiTarget, KpiTargetStatus } from "./contract.ts"

/** The version that applies to a month: the latest of those that cover it. */
export const targetFor = (
  versions: ReadonlyArray<KpiTarget>,
  period: string,
): KpiTarget | undefined =>
  versions
    .filter(
      ({ fromPeriod, toPeriod }) =>
        fromPeriod <= period && (toPeriod === null || toPeriod >= period),
    )
    .toSorted((left, right) => right.version - left.version)
    .at(0)

const minor = (value: string) => requireSignedMajorToMinor(value, 2)

/** Whether a figure reached its target, came near it, or missed it (INS-TARGET-1). */
export const compareWithTarget = (
  value: string,
  target: {
    readonly amount: string
    readonly direction: KpiTarget["direction"]
    readonly tolerancePercent: number
  },
): "met" | "near" | "missed" => {
  const goal = minor(target.amount)
  // Turned around for a figure that should stay low, so that more is better in both cases.
  const sign = target.direction === "at_least" ? 1n : -1n
  const ahead = (minor(value) - goal) * sign

  if (ahead >= 0n) return "met"

  return -ahead * 100n <= goal * BigInt(target.tolerancePercent) ? "near" : "missed"
}

/** The target of a month beside its figure; null when nobody set one or it was taken away. */
export const statusOfTarget = (
  target: KpiTarget | undefined,
  figure: { readonly value: string | null; readonly currency: string | null },
  final: boolean,
): KpiTargetStatus | null => {
  if (target === undefined || target.amount === null) return null

  const { amount, currency, direction, tolerancePercent, version } = target
  const comparable = figure.value !== null && figure.currency === currency

  return {
    amount,
    currency,
    direction,
    tolerancePercent,
    version,
    result: comparable ? compareWithTarget(figure.value, { ...target, amount }) : "unknown",
    difference: comparable ? formatSignedMinor(minor(figure.value) - minor(amount), 2) : null,
    final,
  }
}
