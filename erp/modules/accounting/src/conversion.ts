const RATE_SCALE = 10_000_000_000n

/** Splits a decimal text with at most `places` decimals into scaled digits, keeping the sign. */
export const scaled = (value: string, places: number) => {
  const negative = value.startsWith("-")
  const [whole = "0", fraction = ""] = value.replace(/^-/, "").split(".")
  const digits = BigInt(whole + fraction.padEnd(places, "0"))

  return negative ? -digits : digits
}

/**
 * An amount in another currency: the amount times the rate, rounded half away from zero to the cent
 * (ADR-0130). Exact integer arithmetic, never floats.
 */
export const translateAmount = (amount: string, rate: string) => {
  const product = scaled(amount, 2) * scaled(rate, 10)
  const half = RATE_SCALE / 2n
  const rounded = (product < 0n ? product - half : product + half) / RATE_SCALE
  const negative = rounded < 0n
  const digits = (negative ? -rounded : rounded).toString().padStart(3, "0")

  return `${negative ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`
}
