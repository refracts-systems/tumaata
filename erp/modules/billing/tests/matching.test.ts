import { assert, describe, it } from "@effect/vitest"
import * as Schema from "effect/Schema"

import { creditShare, matchBill, toleranceOf } from "../src/matching.ts"
import {
  lookalikeKind,
  looseKey,
  oneCharacterApart,
  referenceKey,
} from "../src/supplier-references.ts"

const lineId = "01900000-0000-7000-8000-000000000001"
const count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 200 }))
const positive = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))
const cents = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))

const cash = (minor: bigint) => `${minor / 100n}.${(minor % 100n).toString().padStart(2, "0")}`

/** One order line with the given receipt history, matched against one requested bill line. */
const matchOne = (input: {
  readonly received: number
  readonly returned: number
  readonly billed: number
  readonly credited: number
  readonly requested: number
  readonly orderPrice: number
  readonly billPrice: number
}) => {
  const match = matchBill(
    [
      {
        purchaseOrderLineId: lineId,
        quantity: String(input.requested),
        unitPrice: cash(BigInt(input.billPrice)),
      },
    ],
    [
      {
        purchaseOrderLineId: lineId,
        productId: lineId,
        ordered: String(input.received),
        received: String(input.received),
        closed: "0",
        returned: String(input.returned),
        unitPrice: cash(BigInt(input.orderPrice)),
        taxCodeId: null,
        description: null,
      },
    ],
    new Map([[lineId, BigInt(input.billed)]]),
    new Map([[lineId, BigInt(input.credited)]]),
  )

  if ("unknownLineId" in match) throw new Error("the line is on the order")

  const price = BigInt(input.billPrice)
  const missing = match.quantity / price

  return {
    arrived: BigInt(input.requested) - missing,
    matchedValue: match.matched[0]!.matchedValue,
    quantity: match.quantity,
    price: match.price,
  }
}

/** A receipt history where returns never exceed receipts and credits never exceed bills. */
const history = {
  received: count,
  returned: count,
  billed: count,
  credited: count,
  requested: positive,
  orderPrice: cents,
  billPrice: cents,
}

const consistent = <
  A extends { received: number; returned: number; billed: number; credited: number },
>(
  input: A,
): A => ({
  ...input,
  returned: Math.min(input.returned, input.received),
  credited: Math.min(input.credited, input.billed),
})

describe("three-way match", () => {
  // [BIL-BILL-1]
  it.prop(
    "clears every billed unit at the order's price, and differs by the units that are not here",
    history,
    (generated) => {
      const input = consistent(generated)
      const billable = input.received - input.returned - (input.billed - input.credited)
      const { arrived, matchedValue, quantity, price } = matchOne(input)
      const increase = Math.max(0, input.billPrice - input.orderPrice)

      assert.strictEqual(matchedValue, BigInt(input.requested) * BigInt(input.orderPrice))
      assert.strictEqual(arrived, BigInt(Math.min(input.requested, Math.max(billable, 0))))
      assert.strictEqual(quantity, (BigInt(input.requested) - arrived) * BigInt(input.billPrice))
      assert.strictEqual(price, arrived * BigInt(increase))
    },
  )

  // [BIL-BILL-1]
  it.prop(
    "crediting k more billed units lets at most k more units count as here, never fewer",
    { ...history, k: count },
    (generated) => {
      const input = consistent(generated)
      const k = Math.min(generated.k, input.billed - input.credited)
      const before = matchOne(input).arrived
      const after = matchOne({ ...input, credited: input.credited + k }).arrived

      assert.isTrue(after >= before && after <= before + BigInt(k))
    },
  )

  // [BIL-BILL-1]
  it("counts a unit once when a bill names one order line twice", () => {
    const line = {
      purchaseOrderLineId: lineId,
      productId: lineId,
      ordered: "10",
      received: "10",
      closed: "0",
      returned: "0",
      unitPrice: "1.00",
      taxCodeId: null,
      description: null,
    }

    const half = { purchaseOrderLineId: lineId, quantity: "6", unitPrice: "1.00" }
    const match = matchBill([half, half], [line], new Map(), new Map())

    assert.deepInclude(match, { quantity: 200n, price: 0n, orderValue: 1200n })
  })
})

describe("what a bill may differ by", () => {
  // [BIL-BILL-2]
  it("is the smaller of the percentage, rounded down, and the amount", () => {
    const allowed = { percent: "2.00", amount: "500000.00" }

    assert.strictEqual(toleranceOf(100_00n, allowed), 2_00n)
    assert.strictEqual(toleranceOf(99n, allowed), 1n)
    assert.strictEqual(toleranceOf(100_000_000_00n, allowed), 500_000_00n)
    assert.strictEqual(toleranceOf(0n, allowed), 0n)
  })
})

describe("supplier invoice numbers that look alike", () => {
  // [BIL-BILL-2]
  it("ignores punctuation and leading zeros", () => {
    assert.strictEqual(looseKey("INV-001/2026"), looseKey("inv 1 2026"))
    assert.strictEqual(looseKey("INV/0010"), looseKey("INV10"))
    assert.notStrictEqual(looseKey("INV-10"), looseKey("INV-1"))
    assert.strictEqual(looseKey("---"), referenceKey("---"))
  })

  // [BIL-BILL-2]
  it("are one character apart when it is another one, is missing, or is too many", () => {
    for (const other of ["INV-125", "INV-12", "INV-1234", "XNV-123", "NV-123", "INV-1123"]) {
      assert.isTrue(oneCharacterApart("INV-123", other), other)
      assert.isTrue(oneCharacterApart(other, "INV-123"), other)
    }

    for (const other of ["INV-123", "INV-132", "INV-1", "INV-12345", "ABC"]) {
      assert.isFalse(oneCharacterApart("INV-123", other), other)
    }
  })

  // [BIL-BILL-5]
  it("say most by the number, and only then by date and total", () => {
    assert.strictEqual(lookalikeKind("inv 118", "INV118", false), "same_number")
    assert.strictEqual(lookalikeKind("INV-0118", "INV118", false), "other_writing")
    assert.strictEqual(lookalikeKind("INV-118", "INV-113", true), "one_character")
    assert.strictEqual(lookalikeKind("INV-118", "KW/77", true), "same_day_total")
    assert.isNull(lookalikeKind("INV-118", "INV-113", false))
  })
})

describe("credit note share of a bill line's matched value", () => {
  const lineOf = (quantity: number, matchedValue: bigint) => ({
    id: lineId,
    productId: null,
    description: "line",
    quantity: String(quantity),
    unitPrice: "0.00",
    netAmount: "0.00",
    taxCodeId: null,
    taxAmount: "0.00",
    sourceLineId: null,
    matchedValue: cash(matchedValue),
  })

  const returnedBySplit = (quantity: number, matched: bigint, splits: ReadonlyArray<number>) => {
    const line = lineOf(quantity, matched)
    const shares: Array<bigint> = []
    let credited = 0n
    let returned = 0n

    for (const split of [...splits.map(BigInt), BigInt(quantity)]) {
      const left = BigInt(quantity) - credited
      const units = split < left ? split : left

      if (units === 0n) break

      const share = creditShare(
        line,
        units,
        new Map([[lineId, credited]]),
        new Map([[lineId, returned]]),
      )

      shares.push(share)
      credited += units
      returned += share
    }

    return { shares, credited, returned }
  }

  const splitsOf = Schema.Array(positive).check(Schema.isMinLength(1), Schema.isMaxLength(30))

  // [BIL-CREDIT-1]
  it.prop(
    "credits that use up a line in any split return exactly its matched value, none negative",
    {
      quantity: positive,
      matched: Schema.BigInt.check(Schema.isBetweenBigInt({ minimum: 0n, maximum: 10_000_000n })),
      splits: splitsOf,
    },
    ({ quantity, matched, splits }) => {
      const { shares, credited, returned } = returnedBySplit(quantity, matched, splits)

      assert.isTrue(shares.every((share) => share >= 0n))
      assert.strictEqual(credited, BigInt(quantity))
      assert.strictEqual(returned, matched)
    },
  )

  // [BIL-CREDIT-1]
  it.prop(
    "the same holds for a few cents over a few units credited in small steps, where rounding matters most",
    {
      quantity: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
      matchedCents: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
      splits: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }))).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(12),
      ),
    },
    ({ quantity, matchedCents, splits }) => {
      const { shares, returned } = returnedBySplit(quantity, BigInt(matchedCents), splits)

      assert.isTrue(shares.every((share) => share >= 0n))
      assert.strictEqual(returned, BigInt(matchedCents))
    },
  )

  // [BIL-CREDIT-1]
  it("credits 0.02 over four units one at a time as 0.01, 0.00, 0.01, 0.00, never negative", () => {
    assert.deepStrictEqual(returnedBySplit(4, 2n, [1, 1, 1, 1]).shares, [1n, 0n, 1n, 0n])
  })
})
