import { assert, describe, it } from "@effect/vitest"
import * as Schema from "effect/Schema"

import {
  type DeliveredLineFacts,
  obligationOf,
  returnableUnits,
  type ReturnLineFacts,
  unresolvedUnits,
} from "../src/obligations.ts"

const units = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 }))

const Returned = Schema.Struct({
  origin: Schema.Literals(["difference", "customer"]),
  status: Schema.Literals(["requested", "accepted", "closed", "cancelled"]),
  resolution: Schema.Literals(["credit", "replace", "none"]),
  goodsBack: Schema.Boolean,
  quantity: units,
  arrived: units,
})

const Delivered = Schema.Struct({
  delivered: units,
  missing: units,
  proven: Schema.Boolean,
  returns: Schema.Array(Returned),
})

/** Builds a line as the commands would: each return takes only what is left when it is asked. */
const lineOf = (input: Schema.Schema.Type<typeof Delivered>): DeliveredLineFacts => {
  const delivered = BigInt(input.delivered)
  const missing = BigInt(Math.min(input.missing, input.delivered))
  const received = input.proven ? delivered - missing : null
  const returns: ReturnLineFacts[] = []
  const line = { orderLineId: "line", deliveryId: "delivery", delivered, received, returns }

  for (const asked of input.returns) {
    const available = asked.origin === "customer" ? returnableUnits(line) : unresolvedUnits(line)
    const quantity = BigInt(asked.quantity) < available ? BigInt(asked.quantity) : available

    if (quantity <= 0n) continue
    const arrived = BigInt(asked.arrived) < quantity ? BigInt(asked.arrived) : quantity
    const goodsBack = asked.goodsBack && asked.resolution !== "none"

    returns.push({ ...asked, goodsBack, quantity, arrived: goodsBack ? arrived : 0n })
  }

  return line
}

describe("what an order line owes", () => {
  // [SAL-OBL-1]
  it.prop(
    "never charges less than nothing or more than was delivered, on either basis",
    { lines: Schema.Array(Delivered) },
    ({ lines: generated }) => {
      const lines = generated.map(lineOf)
      const onDelivery = obligationOf("delivery", lines)

      assert.isTrue(onDelivery.chargeable >= 0n)
      assert.isTrue(onDelivery.chargeable <= onDelivery.delivered)
      assert.strictEqual(
        onDelivery.chargeable + onDelivery.reopened + onDelivery.released,
        onDelivery.delivered,
      )

      // A return needs a proof on this basis, so an unproven line has none.
      const proven = lines.map((line) => (line.received === null ? { ...line, returns: [] } : line))
      const onProof = obligationOf("proof", proven)

      assert.isTrue(onProof.chargeable >= 0n)
      assert.isTrue(onProof.chargeable <= onProof.proven)
      assert.isTrue(onProof.proven <= onProof.delivered)
    },
  )

  // [SAL-RET-1]
  it.prop(
    "never lets more units be decided about than there are",
    { line: Delivered },
    ({ line: generated }) => {
      const line = lineOf(generated)

      assert.isTrue(returnableUnits(line) >= 0n)
      assert.isTrue(unresolvedUnits(line) >= 0n)
    },
  )

  it("charges the same on both bases once everything missing is decided", () => {
    const line = lineOf({
      delivered: 10,
      missing: 2,
      proven: true,
      returns: [
        {
          origin: "difference",
          status: "accepted",
          resolution: "credit",
          goodsBack: false,
          quantity: 2,
          arrived: 0,
        },
      ],
    })

    assert.strictEqual(obligationOf("delivery", [line]).chargeable, 8n)
    assert.strictEqual(obligationOf("proof", [line]).chargeable, 8n)
  })
})
