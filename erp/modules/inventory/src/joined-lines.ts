import { omitUndefined } from "../../../../framework/foundation/mod.ts"
import type { StockIdentity } from "./stock-identity.ts"

type Lot = NonNullable<StockIdentity["lots"]>[number]

type Fact = "expiry" | "producedOn" | "retestOn" | "supplierLot"

const FACTS: ReadonlyArray<Fact> = ["expiry", "producedOn", "retestOn", "supplierLot"]

const agree = (left: Lot, right: Lot) =>
  FACTS.every(
    (fact) => left[fact] === undefined || right[fact] === undefined || left[fact] === right[fact],
  )

/** One lot that two lines name; two that say different things stay two, and are refused as a repeat. */
const joinLots = (lots: ReadonlyArray<Lot>) => {
  const joined: Array<Lot> = []

  for (const lot of lots) {
    const at = joined.findIndex((one) => one.code === lot.code && agree(one, lot))

    if (at === -1) {
      joined.push(lot)
      continue
    }

    const known = joined[at]!
    const quantity = String(BigInt(known.quantity) + BigInt(lot.quantity))
    joined[at] = { ...known, ...lot, quantity }
  }

  return joined
}

const joinIdentities = (identities: ReadonlyArray<StockIdentity>): StockIdentity | undefined => {
  const lots = joinLots(identities.flatMap((identity) => identity.lots ?? []))
  const serials = identities.flatMap((identity) => identity.serials ?? [])

  return identities.length === 0
    ? undefined
    : omitUndefined({
        lots: lots.length === 0 ? undefined : lots,
        serials: serials.length === 0 ? undefined : serials,
      })
}

type Line = {
  readonly itemId: string
  readonly quantity: string
  readonly identity?: StockIdentity | undefined
}

/**
 * One change per item of a document (INV-VAL-4). Two orders on one truck can ask for the same item, each at
 * its own price: the units and lots add up, and `lines` keeps what each line said, for its value.
 */
export const joinLines = <L extends Line>(lines: ReadonlyArray<L>) =>
  [...Map.groupBy(lines, (line) => line.itemId)].map(([itemId, own]) => ({
    itemId,
    quantity: own.reduce((sum, line) => sum + BigInt(line.quantity), 0n),
    identity: joinIdentities(
      own.flatMap(({ identity }) => (identity === undefined ? [] : [identity])),
    ),
    lines: own,
  }))
