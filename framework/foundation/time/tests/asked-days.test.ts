import { assert, describe, it } from "@effect/vitest"

import { latestDay, planDays, type RecordedDay } from "../../mod.ts"

const day = (kind: RecordedDay["kind"], dueOn: string): RecordedDay => ({
  kind,
  dueOn,
  reason: null,
  recordedBy: "someone",
  recordedAt: "2026-12-24T00:00:00.000Z",
})

describe("the days that were asked for and promised", () => {
  const fresh = { history: [day("requested", "2026-12-10")] }

  const dated = {
    history: [day("promised", "2026-12-12"), day("promised", "2026-12-15")],
  }

  it("counts the last day of a kind", () => {
    assert.strictEqual(latestDay(dated.history, "promised"), "2026-12-15")
    assert.isNull(latestDay(fresh.history, "promised"))
  })

  it("asks for a reason only where another day stood", () => {
    const asked = { kind: "promised", dueOn: "2026-12-20" } as const
    const plan = planDays([fresh, dated], asked)
    assert.deepStrictEqual(
      plan.changed.map(({ version }) => version),
      [1, 3],
    )
    assert.strictEqual(plan.unexplained, dated)
    assert.isUndefined(planDays([fresh], asked).unexplained)
    assert.isUndefined(planDays([dated], { ...asked, reason: "Hujan" }).unexplained)
    assert.isEmpty(planDays([dated], { ...asked, dueOn: "2026-12-15" }).changed)
  })
})
