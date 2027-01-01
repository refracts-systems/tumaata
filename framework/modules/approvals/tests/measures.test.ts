import { assert, it } from "@effect/vitest"

import { covers, normalizeMeasures, standsFor, testProblem } from "../src/measures.ts"

const discount = { measure: "discount_percent", above: "10", upTo: null }
const step = { above: null, upTo: null, tests: [discount] }

const facts = (percent: string) => ({
  amount: "100.00",
  currency: null,
  measures: { discount_percent: percent },
})

it("covers a value above the limit and not the limit itself", () => {
  assert.deepStrictEqual(
    ["0", "10.00", "10.01", "100"].map((percent) => covers(step, facts(percent))),
    [false, false, true, true],
  )
})

it("covers every request without conditions, also one of zero", () => {
  const always = { above: null, upTo: null, tests: [] }

  assert.isTrue(covers(always, { amount: "0.00", measures: {} }))
})

it("needs the amount range and every test to hold", () => {
  const both = {
    above: "50.00",
    upTo: "200.00",
    tests: [discount, { measure: "outcome", oneOf: ["refund", "replace"] }],
  }

  const request = (amount: string, percent: string, outcome: string) => ({
    amount,
    measures: { discount_percent: percent, outcome },
  })

  assert.deepStrictEqual(
    [
      request("100.00", "20", "refund"),
      request("50.00", "20", "refund"),
      request("100.00", "5", "refund"),
      request("100.00", "20", "refuse"),
    ].map((candidate) => covers(both, candidate)),
    [true, false, false, false],
  )
})

it("asks for an approval when the request does not state the measure", () => {
  assert.isTrue(covers(step, { amount: "100.00", measures: {} }))
})

it("stands for exactly the approved amount and measures", () => {
  const approved = {
    ...facts("12"),
    converted: null,
    measures: normalizeMeasures({ discount_percent: "12" }),
  }

  assert.deepStrictEqual(
    [
      facts("12.00"),
      facts("12"),
      facts("13"),
      facts("11"),
      { ...facts("12"), amount: "101.00" },
      { ...facts("12"), measures: {} },
    ].map((candidate) => standsFor(approved, candidate)),
    [true, true, false, false, false, false],
  )
})

// ADR-0302
it("stands for what the document says and not for what it was worth in the currency of the limits", () => {
  const approved = {
    amount: "6400000000.00",
    currency: "IDR",
    converted: { amount: "400000.00", currency: "USD" },
    measures: {},
  }

  const states = (amount: string, currency: string | null) =>
    standsFor(approved, { amount, currency, measures: {} })

  assert.deepStrictEqual(
    [
      states("400000.00", "USD"),
      states("400000.00", "EUR"),
      states("6400000000.00", "IDR"),
      states("400000.01", "USD"),
    ],
    [true, false, false, false],
  )
})

it("refuses a test the released measures do not allow", () => {
  const measures = [
    { name: "discount_percent", kind: "percent" as const, choices: [] },
    { name: "outcome", kind: "choice" as const, choices: ["refund"] },
  ]

  assert.deepStrictEqual(
    [
      discount,
      { measure: "outcome", oneOf: ["refund"] },
      { measure: "margin", above: "10", upTo: null },
      { measure: "outcome", above: "10", upTo: null },
      { measure: "discount_percent", oneOf: ["refund"] },
      { measure: "outcome", oneOf: ["replace"] },
      { measure: "discount_percent", above: "10", upTo: "10" },
    ].map((test) => testProblem(test, measures) === undefined),
    [true, true, false, false, false, false, false],
  )
})
