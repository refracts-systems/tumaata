import { assert, describe, it } from "@effect/vitest"

import {
  checkDraft,
  checkLegibility,
  type FormTemplate,
  isReadableAccent,
  accents,
  resolveTemplate,
  startingForm,
  type TemplateNode,
  templateOfSimple,
} from "../mod.ts"
import { orderContract, orderFrame as frame, orderOf, orderTemplate } from "./fixture.ts"

const form = (...children: ReadonlyArray<TemplateNode>): FormTemplate => ({
  ...orderTemplate,
  sections: [{ ...orderTemplate.sections[0]!, masters: [], children }],
})

const problemsOf = (...children: ReadonlyArray<TemplateNode>) =>
  checkLegibility(orderContract, form(...children)).map(({ kind, node }) => [kind, node])

const words = (id: string, color: string): TemplateNode => ({
  id,
  kind: "text",
  runs: [{ text: { id: "Terima kasih" }, color }],
})

const total = (color: string): TemplateNode => ({
  id: "total",
  kind: "field",
  label: { id: "Total" },
  labelAt: "start",
  field: "total",
  text: { color },
  labelText: { color: "#111111" },
})

const placed = (id: string, x: number, fill?: string): TemplateNode => ({
  id,
  kind: "text",
  at: { x, y: 10, width: 40, height: 10 },
  text: { color: "#ffffff" },
  runs: fill === undefined ? [{ text: { id: "Faktur" } }] : [],
  ...(fill === undefined ? undefined : { box: { fill } }),
})

const onPage = (...children: ReadonlyArray<TemplateNode>): TemplateNode => ({
  id: "page",
  kind: "group",
  layout: "positioned",
  high: 50,
  children,
})

// [ADR-0271]
describe("the colors of a printed document", () => {
  it("refuses words that do not stand out from what is behind them", () => {
    assert.deepStrictEqual(problemsOf(words("dark", "#1f4e8c"), words("pale", "#dddddd")), [
      ["too_pale", "pale"],
    ])

    const band: TemplateNode = {
      id: "band",
      kind: "group",
      layout: "flow",
      box: { fill: "#2f5d50" },
      children: [words("on-band", "#ffffff"), words("lost", "#1d1d1b")],
    }

    assert.deepStrictEqual(problemsOf(band), [["too_pale", "lost"]])
  })

  it("prints a value that must be read exactly in black, also in a color that is easy to read", () => {
    assert.deepStrictEqual(problemsOf(total("#1d1d1b")), [])

    assert.deepStrictEqual(problemsOf(total("#1f4e8c")), [["not_black", "total"]])
    assert.deepStrictEqual(problemsOf(total("#ffffff")), [["not_black", "total"]])
    assert.deepStrictEqual(problemsOf(total("accent")), [["not_black", "total"]])

    const tax: TemplateNode = {
      id: "words",
      kind: "text",
      text: { color: "#8c2f39" },
      runs: [{ field: "total", format: { kind: "words" } }],
    }

    assert.deepStrictEqual(problemsOf(tax), [["not_black", "words"]])
  })

  it("checks the header, the cells, and the totals of a table", () => {
    const table = (change: Partial<Extract<TemplateNode, { kind: "table" }>>): TemplateNode => ({
      id: "lines",
      kind: "table",
      list: "lines",
      columns: [
        {
          id: "name",
          header: { id: "Barang" },
          width: { unit: "share", value: 1 },
          runs: [{ field: "name" }],
        },
        {
          id: "price",
          header: { id: "Harga" },
          width: { unit: "mm", value: 30 },
          runs: [{ field: "price" }],
        },
      ],
      lines: { kind: "none", stroke: { width: 1, color: "#000000", dash: "solid" } },
      padding: { x: 1, y: 1 },
      totals: [{ label: { id: "Total" }, field: "total" }],
      ...change,
    })

    assert.deepStrictEqual(problemsOf(table({})), [])

    assert.deepStrictEqual(problemsOf(table({ text: { color: "#2e5a87" } })), [
      ["not_black", "price"],
      ["not_black", "lines"],
    ])

    const dark = { repeat: true, box: { fill: "#1f4e8c" } }
    assert.deepStrictEqual(problemsOf(table({ header: dark })), [
      ["too_pale", "name"],
      ["too_pale", "price"],
    ])

    assert.deepStrictEqual(
      problemsOf(table({ header: { ...dark, text: { color: "#ffffff" } } })),
      [],
    )
  })

  it("sees a filled part below a placed one", () => {
    const plate = placed("plate", 10, "#1f4e8c")

    assert.deepStrictEqual(problemsOf(onPage(plate, placed("inside", 10))), [])
    assert.deepStrictEqual(problemsOf(onPage(plate, placed("across", 30))), [
      ["too_pale", "across"],
    ])
    assert.deepStrictEqual(problemsOf(onPage(placed("bare", 100))), [["too_pale", "bare"]])
  })

  it("skips what never prints", () => {
    assert.deepStrictEqual(problemsOf({ ...words("kept", "#ffffff"), hidden: true }), [])
  })

  it("accepts every look of a simple form, whatever color the company has", () => {
    const start = startingForm(orderContract, frame)

    for (const style of ["clean", "band", "ruled"] as const) {
      const draft = { ...start, look: { ...start.look, style } }

      assert.deepStrictEqual(checkDraft({ contract: orderContract, frame }, draft), [], style)
    }

    for (const accent of accents) assert.isTrue(isReadableAccent(accent), accent)
    assert.isFalse(isReadableAccent("#ffd400"))
  })

  it("prints the color of the company in place of the color of the form", () => {
    const start = startingForm(orderContract, frame)
    const look = { ...start.look, style: "band", accent: "#7a2e3d" } as const
    const template = templateOfSimple({ contract: orderContract, frame, form: { ...start, look } })

    const printed = (accent?: string) =>
      JSON.stringify(
        resolveTemplate(
          orderContract,
          template,
          orderOf(1),
          accent === undefined ? {} : { accent },
        ),
      )

    assert.include(printed(), '"fill":"#7a2e3d"')
    assert.include(printed("#2f5d50"), '"fill":"#2f5d50"')
    assert.notInclude(printed("#2f5d50"), "#7a2e3d")
    assert.notInclude(printed("#2f5d50"), '"accent"')
  })
})
