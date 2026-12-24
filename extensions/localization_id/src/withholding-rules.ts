import { requireExactMajorToMinor } from "../../../framework/foundation/mod.ts"

/** One percent of one rupiah, in units of a cent with a rate of four decimals. */
const wholeRupiah = 100n * 100n * 10_000n

const rateOf = (units: bigint) => `${units / 10_000n}.${String(units % 10_000n).padStart(4, "0")}`

/**
 * The tax on a base in cents: whole rupiah, rounded down, so that nobody is charged more than the
 * rate. Somebody without a tax number pays twice the rate where the tax object says so.
 */
export const withheldAmount = (input: {
  readonly base: bigint
  readonly rate: string
  readonly doubled: boolean
}) => {
  const rate = requireExactMajorToMinor(input.rate, 4) * (input.doubled ? 2n : 1n)

  return { rate: rateOf(rate), amount: ((input.base * rate) / wholeRupiah) * 100n }
}
