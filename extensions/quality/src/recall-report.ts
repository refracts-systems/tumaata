import type { LotTrace } from "../../../erp/modules/documents/mod.ts"
import type { RecallContact, RecallCustomer, RecalledLot, RecallReport } from "./recall-contract.ts"

const DELIVERED = "sales.delivery"
const RETURNED = "sales.customer_return_receipt"

type Lot = Pick<RecalledLot, "itemId" | "lot">

type Answer = RecallContact["answers"][number]

/** Units of one lot with one customer. */
type Share = Lot & {
  readonly partyId: string
  readonly partyName: string
  readonly delivered: bigint
  readonly returned: bigint
}

const add = (values: ReadonlyArray<bigint>) => values.reduce((sum, value) => sum + value, 0n)

const sameLot = (left: Lot) => (right: Lot) =>
  left.itemId === right.itemId && left.lot === right.lot

/** What each customer got of a lot and gave back, from the movements alone. */
const sharesOf = ({ itemId, code, moves }: LotTrace): ReadonlyArray<Share> => {
  const outside = moves.flatMap(({ source, quantity, partyId, partyName }) =>
    partyId !== null &&
    partyName !== null &&
    (source?.type === DELIVERED || source?.type === RETURNED)
      ? [{ partyId, partyName, units: BigInt(quantity) }]
      : [],
  )

  return [...Map.groupBy(outside, ({ partyId }) => partyId)].map(([partyId, theirs]) => ({
    itemId,
    lot: code,
    partyId,
    partyName: theirs[0]!.partyName,
    delivered: -add(theirs.map(({ units }) => (units < 0n ? units : 0n))),
    returned: add(theirs.map(({ units }) => (units > 0n ? units : 0n))),
  }))
}

/** A trace that names not everybody: a customer may be missing from the list (ADR-0210). */
const isIncomplete = ({ unknownParties, everywhere, more, moves }: LotTrace) =>
  unknownParties ||
  !everywhere ||
  more ||
  moves.some(({ source, partyId }) => source?.type === DELIVERED && partyId === null)

/** A customer cannot have more gone than they kept, whatever they said before giving some back. */
const unitsOf = ({ delivered, returned }: Share, answer: Answer | undefined) => {
  const kept = delivered > returned ? delivered - returned : 0n
  const said = BigInt(answer?.gone ?? "0")
  const gone = said < kept ? said : kept

  return { delivered, returned, gone, expected: kept - gone }
}

type Units = ReturnType<typeof unitsOf>

const written = ({ delivered, returned, gone, expected }: Units) => ({
  delivered: String(delivered),
  returned: String(returned),
  gone: String(gone),
  expected: String(expected),
})

const totalOf = (units: ReadonlyArray<Units>): Units => ({
  delivered: add(units.map(({ delivered }) => delivered)),
  returned: add(units.map(({ returned }) => returned)),
  gone: add(units.map(({ gone }) => gone)),
  expected: add(units.map(({ expected }) => expected)),
})

/**
 * How far a recall is. Units come from the movements of its lots, so there is no second list of customers
 * to keep. `contacts` are in the order they happened, and the last answer about a lot counts.
 */
export const reportOf = (
  traces: ReadonlyArray<LotTrace>,
  contacts: ReadonlyArray<RecallContact>,
): RecallReport => {
  const shares = traces.flatMap(sharesOf)

  const counted = shares.map((share) => {
    const answer = contacts
      .filter(({ partyId }) => partyId === share.partyId)
      .flatMap(({ answers }) => answers.filter(sameLot(share)))
      .at(-1)

    return { share, answer, units: unitsOf(share, answer) }
  })

  const lots = traces.map((trace): RecalledLot => {
    const lot = { itemId: trace.itemId, lot: trace.code }
    const mine = counted.filter(({ share }) => sameLot(lot)(share))

    return {
      ...lot,
      sku: trace.sku,
      itemName: trace.itemName,
      unitOfMeasure: trace.unitOfMeasure,
      onHand: String(add(trace.stock.map(({ onHand }) => BigInt(onHand)))),
      onHold: String(
        add(trace.stock.map(({ inspection, blocked }) => BigInt(inspection) + BigInt(blocked))),
      ),
      ...written(totalOf(mine.map(({ units }) => units))),
      incomplete: isIncomplete(trace),
    }
  })

  const customers = [...Map.groupBy(counted, ({ share }) => share.partyId)]
    .map(([partyId, theirs]) => {
      const spoken = contacts.filter((contact) => contact.partyId === partyId)

      const customer: RecallCustomer = {
        partyId,
        partyName: theirs[0]!.share.partyName,
        // Somebody who answered was reached, whoever called first.
        notifiedOn: spoken[0]?.happenedOn ?? null,
        answeredOn: spoken.findLast(({ kind }) => kind === "answered")?.happenedOn ?? null,
        lots: theirs.map(({ share, answer, units }) => ({
          itemId: share.itemId,
          lot: share.lot,
          ...written(units),
          held: answer?.held ?? null,
        })),
      }

      return { customer, expected: totalOf(theirs.map(({ units }) => units)).expected }
    })
    .toSorted(
      (left, right) =>
        Number(right.expected - left.expected) ||
        left.customer.partyName.localeCompare(right.customer.partyName),
    )
    .map(({ customer }) => customer)

  return {
    lots,
    customers,
    counts: {
      customers: customers.length,
      notified: customers.filter(({ notifiedOn }) => notifiedOn !== null).length,
      answered: customers.filter(({ answeredOn }) => answeredOn !== null).length,
    },
    // Units are only gone when a customer said so, so nobody who has some left is untold.
    complete: lots.every(({ expected, incomplete }) => expected === "0" && !incomplete),
  }
}
