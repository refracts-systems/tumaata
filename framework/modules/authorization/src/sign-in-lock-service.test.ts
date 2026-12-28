import { assert, it } from "@effect/vitest"

import { lockOpensAt, pausesFor } from "./sign-in-lock-service.ts"

// ADR-0244.
it("makes each pause longer, up to the lock", () => {
  const limits = { pauseAfter: 10, lockAfter: 35 }
  const at = new Date("2026-12-27T00:00:00Z")

  const minutesAfter = (failures: number) => {
    const opensAt = lockOpensAt(limits, failures, pausesFor(limits, failures), at)

    return opensAt === null ? null : (opensAt.getTime() - at.getTime()) / 60_000
  }

  assert.strictEqual(pausesFor(limits, 9), 0)
  assert.deepStrictEqual([10, 14, 15, 20, 25, 30, 34, 35, 40].map(minutesAfter), [
    1,
    1,
    5,
    15,
    30,
    60,
    60,
    null,
    null,
  ])
  // The lock is one step more than the last pause, so it comes even right after one.
  assert.isAbove(pausesFor(limits, 35), pausesFor(limits, 34))
  assert.strictEqual(pausesFor({ pauseAfter: 5, lockAfter: 5 }, 5), 2)
})
