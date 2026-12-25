import { assert, describe, it } from "@effect/vitest"
import * as Schema from "effect/Schema"

import {
  amountInWords,
  checkTemplate,
  FormTemplate,
  formatValue,
  resolveTemplate,
  sumDecimals,
  type TemplateNode,
} from "../mod.ts"
import { orderContract, orderOf, orderTemplate } from "./fixture.ts"

const withNode = (node: TemplateNode): FormTemplate => ({
  ...orderTemplate,
  sections: [{ ...orderTemplate.sections[0]!, masters: [], children: [node] }],
})

const problemsOf = (node: TemplateNode) =>
  checkTemplate(orderContract, withNode(node)).map(({ kind, node: id, detail }) => [
    kind,
    id,
    detail,
  ])

const Runs = Schema.Array(Schema.Struct({ text: Schema.String }))

/** The parts of a resolved section that these tests read. */
const ResolvedNodes = Schema.Struct({
  children: Schema.Array(
    Schema.Struct({
      runs: Schema.optionalKey(Runs),
      children: Schema.optionalKey(Schema.Array(Schema.Struct({ runs: Runs }))),
    }),
  ),
})

const only = (node: TemplateNode, data = orderOf(2)) =>
  Schema.decodeUnknownSync(ResolvedNodes)(
    resolveTemplate(orderContract, withNode(node), data).sections[0],
  ).children

const idr = { language: "id", currency: "IDR" } as const

const usd = { language: "en", currency: "USD" } as const

describe("form template", () => {
  it("accepts a template that names released fields, and keeps it when it is read back", () => {
    assert.deepStrictEqual(checkTemplate(orderContract, orderTemplate), [])

    assert.deepStrictEqual(
      Schema.decodeUnknownSync(FormTemplate)(JSON.parse(JSON.stringify(orderTemplate))),
      orderTemplate,
    )
  })

  it("refuses a field that is not released, a list used as a value, and a wrong format", () => {
    assert.deepStrictEqual(
      problemsOf({
        id: "t",
        kind: "text",
        runs: [
          { field: "supplier.password" },
          { field: "lines" },
          { field: "lines.amount" },
          { field: "number", format: { kind: "words" } },
        ],
      }),
      [
        ["unknown_field", "t", "supplier.password"],
        ["not_a_value", "t", "lines"],
        ["unknown_field", "t", "lines.amount"],
        ["format", "t", "number"],
      ],
    )
  })

  it("refuses repeated names, unknown styles, and a place outside a positioned group", () => {
    assert.deepStrictEqual(
      problemsOf({
        id: "g",
        kind: "group",
        layout: "flow",
        children: [
          { id: "g", kind: "text", style: "missing", at: { x: 1, y: 1, width: 5 }, runs: [] },
        ],
      }),
      [
        ["duplicate_id", "g", "g"],
        ["unknown_style", "g", "missing"],
        ["placement", "g", "at"],
      ],
    )
  })

  it("reads the item of a repeated group first, and the document for what the item lacks", () => {
    const groups = only({
      id: "each",
      kind: "group",
      layout: "flow",
      repeat: "lines",
      children: [
        { id: "line", kind: "text", runs: [{ field: "name" }, { field: "supplier.city" }] },
      ],
    })

    assert.deepStrictEqual(
      groups.map((group) => group.children?.[0]?.runs),
      [
        [{ text: "Barang 1" }, { text: "Bandung" }],
        [{ text: "Barang 2" }, { text: "Bandung" }],
      ],
    )
  })

  it("prints a node only when its condition holds", () => {
    const shown = (test: { is: "above" | "below" | "equals" | "present"; value?: string }) =>
      only({
        id: "t",
        kind: "text",
        when: { match: "all", tests: [{ field: "total", ...test }] },
        runs: [],
      }).length

    // The total is 3751.50: compared as an exact number, not as text.
    assert.deepStrictEqual(
      [
        shown({ is: "above", value: "900" }),
        shown({ is: "below", value: "900" }),
        shown({ is: "equals", value: "3751.5" }),
        shown({ is: "present" }),
      ],
      [1, 0, 1, 1],
    )
  })

  it("never prints a node that is kept back, nor what stands in it", () => {
    const inner = { id: "t", kind: "text" as const, runs: [{ text: { id: "Isi" } }] }
    const group = { id: "g", kind: "group" as const, layout: "flow" as const, children: [inner] }
    assert.deepStrictEqual(only({ ...inner, hidden: true }), [])
    assert.deepStrictEqual(only({ ...group, hidden: true }), [])
    assert.strictEqual(only({ ...group, hidden: false }).length, 1)
  })

  it("prints the names of its fields when asked to, and the words as they are", () => {
    const node: TemplateNode = {
      id: "t",
      kind: "text",
      runs: [{ text: { id: "Nomor " } }, { field: "number" }],
    }

    const named = resolveTemplate(orderContract, withNode(node), orderOf(1), { names: true })

    assert.deepStrictEqual(Schema.decodeUnknownSync(ResolvedNodes)(named.sections[0]).children, [
      { runs: [{ text: "Nomor " }, { text: "{Teks}" }] },
    ])
  })

  it("keeps the text of a tenant as text", () => {
    const attack = '#panic("x") $ \\ [*b*] <l> {number}'
    const [node] = only({ id: "t", kind: "text", runs: [{ text: { id: attack } }] })
    assert.deepStrictEqual(node!.runs, [{ text: attack }])
  })

  it("follows the language of the other party only when the template asks for it", () => {
    const language = (choice: FormTemplate["language"]) =>
      resolveTemplate(orderContract, { ...orderTemplate, language: choice }, orderOf(1)).language

    assert.deepStrictEqual([language("id"), language("party")], ["id", "en"])
  })
})

describe("document formats", () => {
  it("groups amounts by language and never drops cents", () => {
    const money = { kind: "money", currency: "symbol", decimals: 0 } as const
    assert.strictEqual(formatValue("1234567.00", money, idr), "Rp 1.234.567")
    assert.strictEqual(formatValue("1234567.50", money, idr), "Rp 1.234.567,50")
    assert.strictEqual(formatValue("-1234.5", { ...money, decimals: 2 }, usd), "US$ -1,234.50")
    assert.strictEqual(formatValue("2.500", { kind: "number" }, idr), "2,5")
    assert.strictEqual(
      formatValue("999999999999999999.99", money, usd),
      "US$ 999,999,999,999,999,999.99",
    )
  })

  it("writes amounts in words in both languages", () => {
    const id = (value: string) => amountInWords(value, "IDR", "id")
    assert.strictEqual(id("0"), "Nol rupiah")
    assert.strictEqual(id("11"), "Sebelas rupiah")
    assert.strictEqual(id("1000"), "Seribu rupiah")
    assert.strictEqual(id("1001100"), "Satu juta seribu seratus rupiah")
    assert.strictEqual(id("2017000000"), "Dua miliar tujuh belas juta rupiah")
    assert.strictEqual(id("150.05"), "Seratus lima puluh rupiah lima sen")
    assert.strictEqual(
      amountInWords("1000121.75", "USD", "en"),
      "One million one hundred twenty-one US dollars and seventy-five cents",
    )
  })

  it("writes dates without reading a clock or a time zone", () => {
    const date = (style: "short" | "medium" | "long", context: typeof idr | typeof usd) =>
      formatValue("2026-08-05T23:30:00.000Z", { kind: "date", style }, context)

    assert.deepStrictEqual(
      [date("short", idr), date("medium", idr), date("long", idr), date("long", usd)],
      ["05/08/2026", "5 Agu 2026", "5 Agustus 2026", "5 August 2026"],
    )
  })

  it("adds amounts exactly", () => {
    assert.strictEqual(sumDecimals(["0.1", "0.2", "-1"]), "-0.7")
    assert.strictEqual(sumDecimals(["999999999999999999.99", "0.01"]), "1000000000000000000.00")
    assert.strictEqual(sumDecimals([]), "0")
  })
})
