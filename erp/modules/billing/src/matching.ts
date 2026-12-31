// Pure supplier bill arithmetic (BIL-BILL-1, BIL-BILL-2, BIL-CREDIT-1): the three-way match of a bill against
// received, returned, and billed quantity, and the matched value a credit note returns.
import { requireExactMajorToMinor } from "../../../../framework/foundation/mod.ts"
import type { PurchaseMatchingType } from "../../procurement/mod.ts"
import type { BillingDocument } from "./contract.ts"

const minor = (value: string) => requireExactMajorToMinor(value, 2)

export type MatchingLine = PurchaseMatchingType["lines"][number]

export type RequestedBillLine = {
  readonly purchaseOrderLineId: string
  readonly quantity: string
  readonly unitPrice: string
}

/** Why the payment of a bill may have to wait: what is not here yet, and what costs more than agreed. */
export type BillDifference = {
  readonly quantity: bigint
  readonly price: bigint
}

export type BillMatch = BillDifference & {
  readonly matched: ReadonlyArray<{
    readonly line: MatchingLine
    readonly requested: RequestedBillLine
    /** What the line takes off goods received not invoiced: every unit, at the purchase price. */
    readonly matchedValue: bigint
  }>
  /** What the billed units cost on the order. */
  readonly orderValue: bigint
}

/** Hands out the units of each order line that are here; a line gives no more than it has. */
export const makeArrived = (here: ReadonlyMap<string, bigint>) => {
  const left = new Map(here)

  return (lineId: string, wanted: bigint) => {
    const available = left.get(lineId) ?? 0n
    const taken = available <= 0n ? 0n : available < wanted ? available : wanted
    left.set(lineId, available - taken)

    return taken
  }
}

/** The difference of `billed` units of which `arrived` are here (BIL-BILL-2). A lower price is none. */
export const differenceOf = (line: {
  readonly billed: bigint
  readonly arrived: bigint
  readonly billPrice: string
  readonly orderPrice: string
}): BillDifference => {
  const increase = minor(line.billPrice) - minor(line.orderPrice)

  return {
    quantity: (line.billed - line.arrived) * minor(line.billPrice),
    price: increase > 0n ? line.arrived * increase : 0n,
  }
}

/**
 * Three-way match: every billed unit clears at the purchase price, and what was received, net of
 * returns, minus what was billed net of supplier credits, says how much of the bill is not here yet.
 * Returns the unknown line id when a line is not on the order.
 */
export const matchBill = (
  requestedLines: ReadonlyArray<RequestedBillLine>,
  orderLines: ReadonlyArray<MatchingLine>,
  billed: ReadonlyMap<string, bigint>,
  credited: ReadonlyMap<string, bigint>,
): BillMatch | { readonly unknownLineId: string } => {
  const byLine = new Map(orderLines.map((line) => [line.purchaseOrderLineId, line]))

  const take = makeArrived(
    new Map(
      orderLines.map(({ purchaseOrderLineId: id, received, returned }) => [
        id,
        BigInt(received) - BigInt(returned) - (billed.get(id) ?? 0n) + (credited.get(id) ?? 0n),
      ]),
    ),
  )

  const match = { matched: new Array<BillMatch["matched"][number]>(), quantity: 0n, price: 0n }

  for (const requested of requestedLines) {
    const line = byLine.get(requested.purchaseOrderLineId)

    if (line === undefined) return { unknownLineId: requested.purchaseOrderLineId }

    const quantity = BigInt(requested.quantity)

    const difference = differenceOf({
      billed: quantity,
      arrived: take(line.purchaseOrderLineId, quantity),
      billPrice: requested.unitPrice,
      orderPrice: line.unitPrice,
    })

    match.quantity += difference.quantity
    match.price += difference.price
    match.matched.push({ line, requested, matchedValue: quantity * minor(line.unitPrice) })
  }

  return { ...match, orderValue: match.matched.reduce((sum, line) => sum + line.matchedValue, 0n) }
}

/** One match over every order of a bill, so the tolerance counts once for what the supplier asks once. */
export const joinMatches = (matches: ReadonlyArray<BillMatch>): BillMatch =>
  matches.reduce((sum, match) => ({
    matched: [...sum.matched, ...match.matched],
    quantity: sum.quantity + match.quantity,
    price: sum.price + match.price,
    orderValue: sum.orderValue + match.orderValue,
  }))

/** The smaller of a percentage of the order value, rounded down to the cent, and an amount. */
export const toleranceOf = (
  orderValue: bigint,
  { percent, amount }: { readonly percent: string; readonly amount: string },
) => {
  const share = (orderValue * minor(percent)) / 10_000n
  const most = minor(amount)

  return share < most ? share : most
}

/** The matched value of `units` of a line's `total` units, rounded half up to the cent. */
const cumulativeShare = (matched: bigint, units: bigint, total: bigint) =>
  (matched * units * 2n + total) / (total * 2n)

/**
 * The part of a bill line's matched value a credit of `quantity` units returns. The value returned
 * after k credited units is the line's matched value for those k units rounded once, so the shares
 * of any split sum to the value of the units credited, none is negative, and the last units take
 * what is left. Rounding each share on its own could make the last one negative.
 */
export const creditShare = (
  line: BillingDocument["lines"][number],
  quantity: bigint,
  credited: ReadonlyMap<string, bigint>,
  creditedMatched: ReadonlyMap<string, bigint>,
) => {
  const matched = minor(line.matchedValue)
  const total = BigInt(line.quantity)
  const done = credited.get(line.id) ?? 0n
  const returned = creditedMatched.get(line.id) ?? 0n

  if (done + quantity === total) return matched - returned

  // A line credited before this rule may already have returned more than the cumulative value.
  const share = cumulativeShare(matched, done + quantity, total) - returned

  return share > 0n ? share : 0n
}
