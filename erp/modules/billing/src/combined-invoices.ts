import type { DeliveredWork } from "../../sales/mod.ts"

/** Units on invoices per order line and delivery, less what returns credited. */
export type InvoicedUnits = {
  readonly orderLineId: string
  /** Null on an invoice of one order, which does not say which delivery it charges. */
  readonly deliveryId: string | null
  readonly units: bigint
}

export type DueLine = { readonly work: DeliveredWork; readonly units: bigint }

export type LeftOutReason = "after_cutoff" | "not_proven" | "excluded"

const least = (left: bigint, right: bigint) => (left < right ? left : right)

const sum = (values: ReadonlyArray<bigint>) => values.reduce((total, value) => total + value, 0n)

/**
 * What is still to be invoiced per delivery of one order line, the oldest delivery first. The line as
 * a whole decides how much that is, so a credit taken from another delivery's invoice line never
 * makes units due again.
 */
const dueOfLine = (
  works: ReadonlyArray<DeliveredWork>,
  invoiced: ReadonlyArray<InvoicedUnits>,
): ReadonlyArray<DueLine> => {
  let left =
    sum(works.map((work) => BigInt(work.chargeable))) - sum(invoiced.map((row) => row.units))

  let unnamed = sum(invoiced.flatMap((row) => (row.deliveryId === null ? [row.units] : [])))

  return works.flatMap((work) => {
    const named = sum(
      invoiced.flatMap((row) => (row.deliveryId === work.deliveryId ? [row.units] : [])),
    )

    const open = BigInt(work.chargeable) - named

    if (open <= 0n) return []

    // Invoices of the whole order charged the oldest deliveries first.
    const covered = least(open, unnamed > 0n ? unnamed : 0n)
    unnamed -= covered
    const units = least(open - covered, left)

    if (units <= 0n) return []
    left -= units

    return [{ work, units }]
  })
}

/** Splits delivered work into what a combined invoice takes and what it leaves out, with the reason. */
export const selectDue = (
  work: ReadonlyArray<DeliveredWork>,
  invoiced: ReadonlyArray<InvoicedUnits>,
  options: { readonly through: string; readonly excluded: ReadonlySet<string> },
) => {
  const invoicedByLine = Map.groupBy(invoiced, (row) => row.orderLineId)

  const due = [...Map.groupBy(work, (row) => row.orderLineId)].flatMap(([orderLineId, works]) =>
    dueOfLine(works, invoicedByLine.get(orderLineId) ?? []),
  )

  const reasonFor = ({ work: { chargeableFrom, deliveryId } }: DueLine) => {
    if (chargeableFrom !== null && chargeableFrom > options.through) return "after_cutoff" as const

    return options.excluded.has(deliveryId) ? ("excluded" as const) : undefined
  }

  const unproven = work.flatMap((row) =>
    row.chargeableFrom === null
      ? [{ work: row, units: BigInt(row.delivered), reason: "not_proven" as const }]
      : [],
  )

  const leftOut = due.flatMap((line) => {
    const reason = reasonFor(line)

    return reason === undefined ? [] : [{ ...line, reason }]
  })

  return {
    taken: due.filter((line) => reasonFor(line) === undefined),
    leftOut: [...unproven, ...leftOut] satisfies ReadonlyArray<
      DueLine & { readonly reason: LeftOutReason }
    >,
  }
}
