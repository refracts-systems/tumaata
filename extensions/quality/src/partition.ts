import type { StockIdentity } from "../../../erp/modules/inventory/mod.ts"

type Identity = typeof StockIdentity.Type

type Units = { readonly quantity: string; readonly identity?: Identity | undefined }

/** Units by name: each lot with its quantity, and each serial once. */
const namesOf = (units: ReadonlyArray<Units>) => {
  const names = new Map<string, bigint>()

  const add = (name: string, quantity: bigint) =>
    names.set(name, (names.get(name) ?? 0n) + quantity)

  for (const { identity } of units) {
    for (const { code, quantity } of identity?.lots ?? []) add(`lot:${code}`, BigInt(quantity))

    for (const serial of identity?.serials ?? []) add(`serial:${serial}`, 1n)
  }

  return names
}

const sum = (values: Iterable<bigint>) => [...values].reduce((total, value) => total + value, 0n)

/** What is wrong with parts that should be exactly the whole, if anything (QC-DEC-1). */
export const partitionProblem = (whole: Units, parts: ReadonlyArray<Units>) => {
  const total = sum(parts.map(({ quantity }) => BigInt(quantity)))

  if (total !== BigInt(whole.quantity)) return `the parts are ${total} of ${whole.quantity} units`

  const expected = namesOf([whole])
  const named = namesOf(parts)

  const differs =
    named.size !== expected.size ||
    [...named].some(([name, quantity]) => expected.get(name) !== quantity)

  if (differs) return "the parts do not name the lots or serials of the inspection"

  const tracked = whole.identity !== undefined

  return parts.some((part) => tracked && sum(namesOf([part]).values()) !== BigInt(part.quantity))
    ? "a part names other units than its quantity"
    : undefined
}
