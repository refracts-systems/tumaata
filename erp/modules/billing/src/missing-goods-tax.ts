import { requireExactMajorToMinor } from "../../../../framework/foundation/mod.ts"
import type { UndeliveredTax } from "../../tax/mod.ts"
import type { InputTaxOutcome, MissingGoodsOutcome } from "./contract.ts"

const least = (left: bigint, right: bigint) => (left < right ? left : right)

/**
 * What happens to the input tax of units that never came (ADR-0265). The tax code says whether the right to
 * deduct it falls away; the outcome says who bears it then.
 */
export const inputTaxOutcome = (
  undelivered: UndeliveredTax,
  outcome: MissingGoodsOutcome,
): InputTaxOutcome => {
  if (undelivered !== "falls_away") return undelivered

  return outcome === "claim" ? "awaits_document" : "lost"
}

type BilledUnits = { readonly invoiceLineId: string; readonly missing: bigint }

/** Says from which bills `units` are, the oldest first, past those that were decided before. */
export const unitsOfBills = <Bill extends BilledUnits>(
  bills: ReadonlyArray<Bill>,
  decided: ReadonlyMap<string, bigint>,
  units: bigint,
) => {
  let rest = units

  return bills.flatMap((bill) => {
    const open = bill.missing - (decided.get(bill.invoiceLineId) ?? 0n)
    const quantity = least(open, rest)

    if (quantity <= 0n) return []

    rest -= quantity

    return [{ bill, quantity }]
  })
}

/** Units of one bill in a clearing, with those that are not put back yet. */
export type ClearedBill = {
  readonly invoiceLineId: string
  readonly quantity: string
  readonly inputTax: string
  readonly left: string
}

/** The input tax of `units` of a cleared bill, so that all its parts add up to the whole. */
const taxOfUnits = (bill: ClearedBill, units: bigint) =>
  (requireExactMajorToMinor(bill.inputTax, 2) * units) / BigInt(bill.quantity)

/** The bills that `units` go back to: first those with more units cleared than are missing, then the oldest. */
export const putBack = <Bill extends ClearedBill>(
  bills: ReadonlyArray<Bill>,
  missing: ReadonlyMap<string, bigint>,
  units: bigint,
) => {
  let rest = units

  const back = new Map(
    bills.map((bill) => {
      const over = BigInt(bill.left) - (missing.get(bill.invoiceLineId) ?? 0n)
      const quantity = over > 0n ? least(over, rest) : 0n
      rest -= quantity

      return [bill.invoiceLineId, quantity]
    }),
  )

  return bills.flatMap((bill) => {
    const first = back.get(bill.invoiceLineId) ?? 0n
    const more = least(BigInt(bill.left) - first, rest)
    rest -= more
    const quantity = first + more
    const left = BigInt(bill.left)

    return quantity === 0n
      ? []
      : [{ bill, quantity, inputTax: taxOfUnits(bill, left) - taxOfUnits(bill, left - quantity) }]
  })
}
