import { addDays } from "../../../../framework/foundation/mod.ts"

/** One dated price of a product; a null price means the product has none from that date. */
export interface DatedPrice {
  readonly effectiveFrom: string
  readonly unitPrice: string | null
}

const priceOn = (rows: ReadonlyArray<DatedPrice>, date: string) =>
  rows.findLast((row) => row.effectiveFrom <= date)?.unitPrice ?? null

/**
 * The rows that put a price in effect from a date, optionally until a last day (ADR-0181). They
 * replace the stored rows that start in that period. `rows` are the product's stored prices in date
 * order. Undefined when the price on the start date is neither what the caller saw nor already the
 * new one, so a repeated save succeeds and a lost update does not.
 */
export const planPrice = (
  rows: ReadonlyArray<DatedPrice>,
  change: {
    readonly effectiveFrom: string
    readonly effectiveTo: string | undefined
    readonly unitPrice: string | null
    readonly expectedPrice: string | null
  },
): ReadonlyArray<DatedPrice> | undefined => {
  const { effectiveFrom, effectiveTo, unitPrice, expectedPrice } = change
  const stored = priceOn(rows, effectiveFrom)

  if (stored !== expectedPrice && stored !== unitPrice) return undefined
  const start = { effectiveFrom, unitPrice }

  if (effectiveTo === undefined) return [start]
  const after = addDays(effectiveTo, 1)

  return rows.some((row) => row.effectiveFrom === after)
    ? [start]
    : [start, { effectiveFrom: after, unitPrice: priceOn(rows, after) }]
}
