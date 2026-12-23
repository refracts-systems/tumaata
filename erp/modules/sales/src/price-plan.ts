import { addDays } from "../../../../framework/foundation/mod.ts"
import { normalizeMoney } from "./quotation.ts"

/**
 * One dated price of a product (ADR-0181). A price with a last day is temporary; a null `unitPrice`
 * means the product has none in that time.
 */
export interface DatedPrice {
  readonly effectiveFrom: string
  readonly effectiveTo: string | null
  readonly unitPrice: string | null
}

/**
 * The price in effect on `date`: a temporary one that covers it, else the regular price that
 * started last. Temporary prices of a product do not overlap.
 */
export const priceOn = <Price extends DatedPrice>(
  rows: ReadonlyArray<Price>,
  date: string,
): Price | undefined => {
  const started = rows.filter((row) => row.effectiveFrom <= date)

  return (
    started.find((row) => row.effectiveTo !== null && row.effectiveTo >= date) ??
    started
      .filter((row) => row.effectiveTo === null)
      .toSorted((left, right) => left.effectiveFrom.localeCompare(right.effectiveFrom))
      .at(-1)
  )
}

/** The price of each day after `today` on which a price starts or a temporary one has ended. */
export const upcomingPrices = (rows: ReadonlyArray<DatedPrice>, today: string) => {
  const days = rows.flatMap((row) =>
    row.effectiveTo === null
      ? [row.effectiveFrom]
      : [row.effectiveFrom, addDays(row.effectiveTo, 1)],
  )

  return [...new Set(days)]
    .filter((day) => day > today)
    .toSorted()
    .map((day) => ({ effectiveFrom: day, unitPrice: priceOn(rows, day)?.unitPrice ?? null }))
}

/** The price of each product on `date`; a product without one is left out. */
export const pricesInEffect = (
  rows: ReadonlyArray<{
    readonly productId: string | null
    readonly effectiveFrom: string | null
    readonly effectiveTo: string | null
    readonly unitPrice: string | null
  }>,
  date: string,
): ReadonlyMap<string, string> => {
  const products = new Map<string, DatedPrice[]>()

  for (const { productId, effectiveFrom, effectiveTo, unitPrice } of rows) {
    // A list without a price for the products joins as an empty row.
    if (productId === null || effectiveFrom === null) continue
    const row = { effectiveFrom, effectiveTo, unitPrice }
    products.set(productId, [...(products.get(productId) ?? []), row])
  }

  return new Map(
    [...products].flatMap(([productId, prices]) => {
      const unitPrice = priceOn(prices, date)?.unitPrice ?? null

      return unitPrice === null ? [] : [[productId, normalizeMoney(unitPrice)] as const]
    }),
  )
}
