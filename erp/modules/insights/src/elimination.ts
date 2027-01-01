import {
  formatSignedMinor,
  requireSignedMajorToMinor,
} from "../../../../framework/foundation/mod.ts"
import { translateAmount } from "../../accounting/mod.ts"

const minor = (value: string) => requireSignedMajorToMinor(value, 2)
const major = (value: bigint) => formatSignedMinor(value, 2)

/** What one legal entity recorded with the others of a unit, in its own currency. */
export type RecordedSide = {
  readonly legalEntityId: string
  /** The rate to the group currency, null when none was entered. */
  readonly rate: string | null
  /** Amounts by the other legal entity; null when the owner did not give them. */
  readonly amounts: ReadonlyMap<string, string> | null
}

export type EliminationLine = {
  readonly sellerId: string
  readonly buyerId: string
  readonly sellerAmount: string | null
  readonly buyerAmount: string | null
  readonly eliminated: string
  readonly difference: string | null
}

/** The amount both sides agree on: the one nearer zero, and nothing when the signs differ. */
const agreed = (seller: bigint, buyer: bigint) => {
  if (seller > 0n && buyer > 0n) return seller < buyer ? seller : buyer

  if (seller < 0n && buyer < 0n) return seller > buyer ? seller : buyer

  return 0n
}

/** The amount a side recorded with another entity in the group currency; null when it is unknown. */
const recorded = (side: RecordedSide, otherId: string) =>
  side.amounts === null || side.rate === null
    ? null
    : minor(translateAmount(side.amounts.get(otherId) ?? "0.00", side.rate))

const majorOrNull = (value: bigint | null) => (value === null ? null : major(value))

/** One pair of entities: what is eliminated and what is left over. An unknown side eliminates nothing. */
const compare = (sold: bigint | null, bought: bigint | null) =>
  sold === null || bought === null
    ? { eliminated: "0.00", difference: null }
    : { eliminated: major(agreed(sold, bought)), difference: major(sold - bought) }

/**
 * Compares what each seller and each buyer of a unit recorded with the other, in the group currency,
 * and eliminates the smaller of the two (ADR-0139 decision 4). A pair neither side recorded anything
 * for has no line. `complete` is false when any entity's side is unknown, because then a pair may be
 * missed.
 */
export const eliminate = (
  sellers: ReadonlyArray<RecordedSide>,
  buyers: ReadonlyArray<RecordedSide>,
) => {
  const lines = sellers.flatMap((seller) =>
    buyers.flatMap((buyer): ReadonlyArray<EliminationLine> => {
      const sold = recorded(seller, buyer.legalEntityId)
      const bought = recorded(buyer, seller.legalEntityId)

      // Null and zero both mean there is no amount to show on that side.
      if (!sold && !bought) return []

      return [
        {
          sellerId: seller.legalEntityId,
          buyerId: buyer.legalEntityId,
          sellerAmount: majorOrNull(sold),
          buyerAmount: majorOrNull(bought),
          ...compare(sold, bought),
        },
      ]
    }),
  )

  return {
    lines,
    eliminated: major(lines.reduce((sum, line) => sum + minor(line.eliminated), 0n)),
    complete: [...sellers, ...buyers].every((side) => side.amounts !== null && side.rate !== null),
  }
}

/** A total less what was eliminated from it. */
export const less = (total: string, eliminated: string) => major(minor(total) - minor(eliminated))
