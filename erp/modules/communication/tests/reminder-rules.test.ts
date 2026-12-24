import { assert, describe, it } from "@effect/vitest"

import { assessCustomer, defaultReminderPolicy } from "../src/reminder-rules.ts"

type Facts = Parameters<typeof assessCustomer>[0]

const invoice = (invoiceId: string, daysOverdue: number, openAmount = "100.00") => ({
  invoiceId,
  partyId: "customer",
  number: invoiceId,
  openAmount,
  dueDate: "2026-03-01",
  daysOverdue,
})

const assess = (facts: Partial<Facts>, policy = defaultReminderPolicy) =>
  assessCustomer(
    {
      overdue: [invoice("late", 40)],
      held: new Set(),
      remindedAt: new Map(),
      unappliedCredit: "0.00",
      inProgress: false,
      lastReminded: null,
      today: "2026-04-10",
      ...facts,
    },
    policy,
  )

describe("reminder rules", () => {
  it("raises an invoice one level at a time, up to what its days allow", () => {
    const levelAfter = (reminded: number, daysOverdue: number) =>
      assess({
        overdue: [invoice("late", daysOverdue)],
        remindedAt: new Map([["late", reminded]]),
      }).level

    assert.deepStrictEqual(
      [
        [0, 40],
        [1, 40],
        [2, 40],
        [3, 40],
        [1, 14],
        [1, 15],
      ].map(([reminded, days]) => levelAfter(reminded!, days!)),
      [1, 2, 3, 3, 1, 2],
    )
  })

  it("leaves out what is held or too early, and sums the rest", () => {
    const overdue = [invoice("late", 40), invoice("held", 40, "7.00"), invoice("early", 2)]

    const customer = assess(
      { overdue, held: new Set(["held"]) },
      { levelFromDays: [5], intervalDays: 7 },
    )

    assert.deepStrictEqual(
      customer.items.map((item) => item.leftOut),
      [null, "held", "too-early"],
    )
    assert.deepStrictEqual([customer.amount, customer.leftOut], ["100.00", null])
    assert.strictEqual(assess({ overdue, held: new Set([null]) }).leftOut, "nothing-left")
  })

  it("does not write to a customer whose credit covers it, or who was just written to", () => {
    const reasons = [
      { unappliedCredit: "-99.99" },
      { unappliedCredit: "-100.00" },
      { inProgress: true },
      { lastReminded: "2026-04-04" },
      { lastReminded: "2026-04-03" },
    ].map((facts) => assess(facts).leftOut)

    assert.deepStrictEqual(reasons, [
      null,
      "covered-by-credit",
      "in-progress",
      "recently-reminded",
      null,
    ])
  })
})
