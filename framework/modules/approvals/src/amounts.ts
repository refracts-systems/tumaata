import { formatSignedMinor, requireExactMajorToMinor } from "../../../foundation/mod.ts"

export const minor = (value: string) => requireExactMajorToMinor(value, 2)
export const normalize = (value: string) => formatSignedMinor(minor(value), 2)

/** Whether an amount is above a step's lower bound and not above its upper bound. */
export const covers = (
  step: { readonly above: string; readonly upTo: string | null },
  amount: string,
) => minor(amount) > minor(step.above) && (step.upTo === null || minor(amount) <= minor(step.upTo))
