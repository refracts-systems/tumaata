import { assert, it } from "@effect/vitest"

import { countPunctuality, type DatedLine } from "../../mod.ts"

const line = (changes: Partial<DatedLine>): DatedLine => ({
  cancelled: false,
  onFirstDay: true,
  onLastDay: true,
  complete: true,
  onAskedDay: null,
  ...changes,
})

it("counts what was cancelled apart, and a day nobody asked for not at all", () => {
  assert.deepStrictEqual(
    countPunctuality([
      line({}),
      line({ onFirstDay: false, onAskedDay: false }),
      line({ onFirstDay: false, onLastDay: false, complete: false, onAskedDay: true }),
      line({ cancelled: true, complete: false, onAskedDay: false }),
    ]),
    {
      lines: 3,
      onFirstDay: 1,
      onLastDay: 2,
      incomplete: 1,
      asked: 2,
      onAskedDay: 1,
      cancelled: 1,
    },
  )
})
