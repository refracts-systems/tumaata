import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { ErpModules } from "../../erp/runtime/modules.gen.ts"
import {
  checkModules,
  namedExtensionFailures,
  parseRules,
  ruleFailures,
  unknownObjectFailures,
} from "../../tooling/modules.ts"

it.effect("installed module manifests match the repository", () =>
  Effect.gen(function* () {
    const failures = yield* Effect.promise(() => checkModules(ErpModules))
    assert.deepStrictEqual(failures, [])
  }),
)

it("only generated files of the core name what an extension adds", () => {
  const source = 'const needed = "helpdesk.ticket.read"'

  const paths = (path: string) => namedExtensionFailures([{ path, source }], ErpModules)

  assert.lengthOf(paths("erp/modules/sales/src/service.ts"), 1)
  assert.deepStrictEqual(paths("erp/modules/situations/src/extensions.gen.ts"), [])
  assert.deepStrictEqual(paths("extensions/helpdesk/src/tickets.ts"), [])
})

it("a name that no module declares as its object is refused", () => {
  const names = (source: string, path = "erp/modules/sales/src/service.ts") =>
    unknownObjectFailures([{ path, source }], ErpModules)

  assert.deepStrictEqual(names('const found = { subjectType: "sales.order" }'), [])
  assert.deepStrictEqual(names('database.query(read, "sales.order_list")'), [])
  assert.deepStrictEqual(names('const found = { subjectType: "billing.document" }'), [
    "erp/modules/sales/src/service.ts names billing.document, which no module declares as its object",
  ])
  assert.lengthOf(names('export const ORDER_TYPE = "sales.sales_order"'), 1)
  assert.deepStrictEqual(
    names('const found = { type: "test.order" }', "erp/modules/sales/tests/sales.test.ts"),
    [],
  )
})

describe("module rules", () => {
  const rules = parseRules(
    [
      "# Stock Rules",
      "### `STK-1` Reservations never exceed stock",
      "text",
      "### `STK-2` Counts are approved",
      "This rule is unenforced until counts exist.",
      "### Not a rule",
    ].join("\n"),
  )

  const test = (path: string, source: string) => ({ path, source })

  it("reads identifiers and the unenforced mark from rule headings", () => {
    assert.deepStrictEqual(rules, [
      { id: "STK-1", unenforced: false },
      { id: "STK-2", unenforced: true },
    ])
  })

  it("requires a test to name every enforced rule and every named rule to exist", () => {
    const failures = ruleFailures(new Map([["stock", rules]]), [
      test("erp/modules/stock/tests/stock.test.ts", 'it("[STK-9] something")'),
      test("erp/modules/stock/src/service.ts", "// [STK-1] is not a test"),
    ])

    assert.deepStrictEqual(failures, [
      "erp/modules/stock/tests/stock.test.ts names rule STK-9, which no module RULES.md declares",
      "erp/modules/stock/RULES.md: no test names [STK-1]; add one or mark it unenforced",
    ])
  })

  it("counts a cross-module test and rejects one rule declared by two modules", () => {
    const failures = ruleFailures(
      new Map([
        ["stock", rules],
        ["sales", [{ id: "STK-2", unenforced: true }]],
      ]),
      [test("tests/chains/order.postgres.test.ts", "// [STK-1]")],
    )

    assert.deepStrictEqual(failures, [
      "rule STK-2 is declared by more than one module: stock, sales",
    ])
  })

  it("rejects an unenforced mark on a rule a test names", () => {
    const failures = ruleFailures(new Map([["stock", rules]]), [
      test("erp/modules/stock/tests/stock.test.ts", 'it("[STK-1] [STK-2] both")'),
    ])

    assert.deepStrictEqual(failures, [
      "erp/modules/stock/RULES.md: STK-2 is marked unenforced but a test names it",
    ])
  })
})
