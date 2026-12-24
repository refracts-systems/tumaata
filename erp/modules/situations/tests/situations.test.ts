import { assert, describe, it } from "@effect/vitest"

import { workingDaysAfter, workingDaysBefore } from "../src/service-time.ts"
import {
  approvalSeverity,
  firstEscalationDue,
  mismatchSeverity,
  nextEscalation,
  nextStepOf,
  NextSteps,
  receivableSeverity,
} from "../src/rules.ts"
import { defaultHours, SituationsModule } from "../mod.ts"

/** Monday to Friday, each day whole: what counts until a legal entity publishes hours. */
const weekdays = defaultHours([1, 2, 3, 4, 5], [])

// Friday 2026-10-02 at 09:00 UTC.
const friday = new Date("2026-10-02T09:00:00.000Z")

describe("situations module", () => {
  it("declares its owned schema and deny-by-default capabilities", () => {
    assert.strictEqual(SituationsModule.name, "situations")
    assert.deepStrictEqual(SituationsModule.schemas, ["situations"])
    assert.isAbove(Object.keys(SituationsModule.capabilities).length, 0)
  })

  it("counts only working days, across a weekend and a day off", () => {
    const after = (days: number, hours = weekdays) =>
      workingDaysAfter(hours, friday, days).toISOString()

    // One working day after Friday is Monday; two is Tuesday; the time of day is kept.
    assert.strictEqual(after(1), "2026-10-05T09:00:00.000Z")
    assert.strictEqual(after(2), "2026-10-06T09:00:00.000Z")
    assert.strictEqual(
      after(1, defaultHours([1, 2, 3, 4, 5], [{ day: "2026-10-05", name: "Libur" }])),
      "2026-10-06T09:00:00.000Z",
    )
    assert.strictEqual(after(1, defaultHours([1, 2, 3, 4, 5, 6], [])), "2026-10-03T09:00:00.000Z")

    // What starts on a Saturday starts to count on Monday.
    assert.strictEqual(
      workingDaysAfter(weekdays, new Date("2026-10-03T09:00:00.000Z"), 1).toISOString(),
      "2026-10-06T00:00:00.000Z",
    )

    // Hours without a session never hold a day, so the instant is unchanged.
    assert.strictEqual(after(3, defaultHours([], [])), friday.toISOString())
  })

  it("counts published hours the way the promises to customers count", () => {
    const office = {
      ...weekdays,
      timeZone: "Asia/Jakarta",
      weekly: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start: "08:00", end: "16:00" })),
      nominalDayMinutes: 480,
    }

    // Friday 15:00 in Jakarta leaves one hour of the day; the other seven are on Monday.
    const late = new Date("2026-10-02T08:00:00.000Z")
    const due = workingDaysAfter(office, late, 1)
    assert.strictEqual(due.toISOString(), "2026-10-05T08:00:00.000Z")
    assert.strictEqual(workingDaysBefore(office, due, 1).toISOString(), late.toISOString())
  })

  it("subtracts working days as the mirror of adding them", () => {
    const tuesday = new Date("2026-10-06T09:00:00.000Z")

    assert.strictEqual(
      workingDaysBefore(weekdays, tuesday, 2).toISOString(),
      "2026-10-02T09:00:00.000Z",
    )
    assert.strictEqual(
      workingDaysBefore(defaultHours([], []), tuesday, 2).toISOString(),
      tuesday.toISOString(),
    )
  })

  it("grades severity and sets the first escalation by working days", () => {
    assert.strictEqual(receivableSeverity(30), "medium")
    assert.strictEqual(receivableSeverity(31), "high")
    assert.strictEqual(mismatchSeverity(true), "high")
    assert.strictEqual(mismatchSeverity(false), "medium")
    assert.strictEqual(approvalSeverity(true), "high")
    assert.strictEqual(approvalSeverity(false), "medium")

    // Detected on Friday: high escalates after one working day, others after two.
    assert.strictEqual(
      firstEscalationDue("high", friday, weekdays).toISOString(),
      "2026-10-05T09:00:00.000Z",
    )

    assert.strictEqual(
      firstEscalationDue("medium", friday, weekdays).toISOString(),
      "2026-10-06T09:00:00.000Z",
    )
  })

  it("moves from the owner to the supervisor, counting from the due time", () => {
    const due = new Date("2026-10-06T09:00:00.000Z")

    const first = nextEscalation(0, due, weekdays)
    assert.strictEqual(first.level, 1)
    assert.strictEqual(first.due?.toISOString(), "2026-10-08T09:00:00.000Z")

    // After the supervisor there is nothing further to escalate to.
    assert.deepStrictEqual(nextEscalation(1, due, weekdays), { level: 2, due: null })
  })

  it("gives each situation type one fixed next step on the situation's own subject", () => {
    const subjectId = "0199a000-0000-7000-8000-000000000001"

    assert.deepStrictEqual(nextStepOf({ type: "receivable_overdue", subjectId }), {
      targetType: "billing.document",
      readCapability: "billing.document.read",
      messageCode: "situations.next_step.open_overdue_invoice",
      targetId: subjectId,
    })

    const mismatch = nextStepOf({ type: "bill_mismatch", subjectId })
    assert.strictEqual(mismatch?.targetType, "billing.supplier_bill_variance")
    assert.strictEqual(mismatch?.readCapability, "billing.document.read")

    const approval = nextStepOf({ type: "approval_waiting", subjectId })
    assert.strictEqual(approval?.targetType, "approvals.request")
    assert.strictEqual(approval?.readCapability, "approvals.request.read")

    // A type that names no next step gets no suggestion.
    assert.isNull(
      nextStepOf({ type: "bill_mismatch", subjectId }, { ...NextSteps, bill_mismatch: null }),
    )
  })
})
