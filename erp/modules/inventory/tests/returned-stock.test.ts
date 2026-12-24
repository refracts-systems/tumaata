import { assert, it } from "@effect/vitest"
import * as Schema from "effect/Schema"

import { returnedCost } from "../src/returned-stock.ts"

const parts = Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 })))
const cents = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000 }))

// [INV-RET-1]
it.prop(
  "gives back exactly the cost of the issue, however its return is split",
  { splits: parts, value: cents },
  ({ splits, value }) => {
    const quantity = splits.reduce((sum, part) => sum + part, 0)

    if (quantity === 0) return
    const issued = { quantity: BigInt(quantity), value: BigInt(value) }
    let before = 0n
    let returned = 0n

    for (const part of splits) {
      const cost = returnedCost(issued, before, BigInt(part))
      assert.isTrue(cost >= 0n)
      before += BigInt(part)
      returned += cost
    }

    assert.strictEqual(returned, issued.value)
  },
)
