import { assert, describe, it } from "@effect/vitest"
import {
  checkTemplate,
  type FormTemplate,
  type TemplateNode,
} from "../../../../../framework/foundation/document-template/mod.ts"
import {
  orderContract,
  orderTemplate,
} from "../../../../../framework/foundation/document-template/tests/fixture.ts"
import { enclosed, restack, sizeAlike } from "./arrange.ts"
import { bindingsOf, sampleOf } from "./bindings.ts"
import { besideOriginal, blocksOf, clipOf, withStylesOf } from "./clip.ts"
import { handlesOf, resized } from "./geometry.ts"
import { banding, dropping, nothing, sizing } from "./gesture.ts"
import { goTo, record, startHistory } from "./history.ts"
import { follow, isUnderlined, lettersOf, restyle, underline } from "./letters.ts"
import { masterOf, masterOn, partsOnMasters } from "./masters.ts"
import {
  copiesOf,
  insertNodes,
  type NodePart,
  partsOf,
  placedAt,
  type Rect,
  replaceNode,
  shiftPart,
  spotAfter,
  withColumn,
} from "./model.ts"
import { stepBetween } from "./steps.ts"

const nodeIn = (template: FormTemplate, id: string): NodePart => {
  const part = partsOf(template).get(id)

  if (part?.kind !== "node") throw new Error(`${id} is no node`)

  return part
}

const stroke = { width: 1, color: "#000000", dash: "solid" } as const

const box = (id: string, x: number, width: number): TemplateNode => ({
  id,
  kind: "ellipse",
  stroke,
  at: { x, y: 0, width, height: 10 },
})

/** Three nodes at a fixed place in one frame. */
const framed = insertNodes(orderTemplate, { container: "main", index: 0 }, [
  {
    id: "frame",
    kind: "group",
    layout: "positioned",
    name: "Kotak",
    high: 40,
    children: [box("a", 0, 10), box("b", 20, 20), box("c", 50, 30)],
  },
])

const rects = new Map<string, Rect>([
  ["a", { x: 0, y: 0, width: 10, height: 10 }],
  ["b", { x: 20, y: 0, width: 20, height: 10 }],
  ["c", { x: 50, y: 0, width: 30, height: 10 }],
])

const orderIn = (template: FormTemplate) => {
  const { value } = nodeIn(template, "frame")

  return value.kind === "group" ? value.children.map(({ id }) => id).join("") : ""
}

describe("arranging several parts", () => {
  it("gives them the size of the first one chosen", () => {
    const alike = sizeAlike(framed, ["b", "a", "c"], "width", rects)

    assert.deepStrictEqual(
      ["a", "b", "c"].map((id) => nodeIn(alike, id).value.at?.width),
      [20, 20, 20],
    )
  })

  it("moves them over and under their neighbours, and never past the ends", () => {
    assert.strictEqual(orderIn(restack(framed, ["a"], "front")), "bca")
    assert.strictEqual(orderIn(restack(framed, ["a"], "forward")), "bac")
    assert.strictEqual(orderIn(restack(framed, ["c"], "backward")), "acb")
    assert.strictEqual(orderIn(restack(framed, ["b", "c"], "back")), "bca")
    assert.strictEqual(orderIn(restack(framed, ["c"], "forward")), "abc")
  })

  it("chooses what lies wholly in the drawn area, and a group instead of its children", () => {
    const boxes = [
      { node: "frame", page: 1, x: 0, y: 0, width: 100, height: 40 },
      ...[...rects].map(([node, rect]) => ({ node, page: 1, ...rect })),
    ]

    const drawn = (width: number, height: number, page = 1) =>
      enclosed(boxes, partsOf(framed), page, { x: 0, y: 0, width, height })

    assert.deepStrictEqual(drawn(45, 12), ["a", "b"])
    assert.deepStrictEqual(drawn(120, 50), ["frame"])
    assert.deepStrictEqual(drawn(120, 50, 2), [])
  })

  it("keeps the two heights of a frame at a place the same", () => {
    const at = { x: 5, y: 5, width: 60, height: 20 }
    const frame = nodeIn(framed, "frame")
    const placed: NodePart = { ...frame, within: "master", value: placedAt(frame.value, at) }
    const smaller = resized(placed, { width: 60, height: 12 }, "bottom")
    assert.deepInclude(smaller, { high: 12, at: { ...at, height: 12 } })
    assert.deepInclude(resized(frame, { width: 1, height: 12 }, "bottom"), { high: 12 })
  })

  it("sizes a placed part from every side, and one that flows only from its far sides", () => {
    assert.strictEqual(handlesOf(nodeIn(framed, "a")).length, 8)
    assert.deepStrictEqual(handlesOf(nodeIn(framed, "frame")), ["bottom"])

    const pulled = sizing(
      {
        kind: "size",
        page: 1,
        start: { x: 20, y: 0 },
        part: nodeIn(framed, "b"),
        handle: "top_left",
        rect: rects.get("b")!,
      },
      { point: { x: 24, y: 3 }, over: { page: 1, point: { x: 24, y: 3 } }, free: false },
    )

    assert.deepStrictEqual(pulled.rect, { x: 24, y: 3, width: 16, height: 7 })
  })

  it("draws an area in any direction, and none for a click", () => {
    const start = { kind: "band", page: 1, start: { x: 50, y: 50 } } as const
    const over = { page: 1, point: { x: 0, y: 0 } }
    const drawn = banding(start, { point: { x: 20, y: 30 }, over, free: false })
    assert.deepStrictEqual(drawn.rect, { x: 20, y: 30, width: 30, height: 20 })

    assert.deepStrictEqual(
      banding(start, { point: { x: 50.4, y: 50 }, over, free: false }),
      nothing(1),
    )
  })
})

describe("copying between forms", () => {
  const heading: TemplateNode = {
    id: "heading",
    kind: "group",
    layout: "flow",
    name: "Judul",
    children: [{ id: "word", kind: "text", style: "title", runs: [{ text: { id: "Pesanan" } }] }],
  }

  const source = insertNodes(orderTemplate, { container: "main", index: 0 }, [heading])
  const bare = { ...orderTemplate, styles: [], sections: [{ ...orderTemplate.sections[0]! }] }

  it("offers the groups a person named, with the styles they follow", () => {
    const block = blocksOf(source).find(({ id }) => id === "heading")
    assert.strictEqual(block?.name, "Judul")
    assert.deepStrictEqual(
      block.clip.styles.map((style) => style.id),
      ["title"],
    )
  })

  it("brings a style the form lacks, and leaves one it has as it is", () => {
    const clip = clipOf(source, [heading])
    assert.deepStrictEqual(withStylesOf(bare, clip).styles, clip.styles)
    const own = { ...bare, styles: [{ id: "title", name: "Milik sendiri", text: { size: 30 } }] }
    assert.strictEqual(withStylesOf(own, clip), own)
  })

  it("makes a copy that the server would accept, a little beside the first", () => {
    const [copy] = copiesOf(source, besideOriginal([heading]))
    const spot = spotAfter(source, partsOf(source), "heading")
    assert.deepStrictEqual(checkTemplate(orderContract, insertNodes(source, spot, [copy!])), [])
    assert.deepInclude(besideOriginal([box("a", 1, 5)])[0]?.at, { x: 5, y: 4 })
  })
})

describe("letters", () => {
  it("reads the form, then the named style, then the part", () => {
    const text = nodeIn(orderTemplate, "issuer").value
    const styled = { ...text, style: "title", text: { size: 11 } }
    assert.deepInclude(lettersOf(orderTemplate, styled), { size: 11, bold: true })
  })

  it("changes the chosen parts, or the form when none is chosen", () => {
    const one = restyle(orderTemplate, ["issuer"], "italic", true)
    assert.isTrue(nodeIn(one, "issuer").value.text?.italic)
    assert.isTrue(restyle(orderTemplate, [], "italic", true).text?.italic)

    const back = restyle(one, ["issuer"], "italic", undefined)
    assert.isUndefined(nodeIn(back, "issuer").value.text?.italic)
    assert.strictEqual(nodeIn(follow(one, ["issuer"], "small"), "issuer").value.style, "small")
  })

  it("underlines every stretch of a text, and nothing that has no stretches", () => {
    const lined = underline(orderTemplate, ["issuer", "lines"], true)
    assert.isTrue(isUnderlined(nodeIn(lined, "issuer").value))
    assert.deepStrictEqual(nodeIn(lined, "lines").value, nodeIn(orderTemplate, "lines").value)
  })
})

describe("master pages", () => {
  const section = orderTemplate.sections[0]!
  const master = (id: string, on: "all" | "first" | "last") => ({ id, name: id, on, children: [] })

  const several = {
    ...section,
    masters: [master("every", "all"), master("start", "first"), master("end", "last")],
  }

  it("finds the one a page shows, counted inside its own section", () => {
    const pages = ["other", "main", "main", "main"]

    const shown = (page: number, preferred?: string) =>
      masterOn(several, pages, page, preferred)?.id

    assert.deepStrictEqual([shown(2), shown(3), shown(4)], ["start", "every", "end"])
    assert.strictEqual(shown(2, "every"), "every")
    assert.strictEqual(shown(3, "start"), "every")
  })

  it("knows which parts stand on one", () => {
    const parts = partsOf(orderTemplate)
    assert.isTrue(partsOnMasters(parts).has("pages"))
    assert.isFalse(partsOnMasters(parts).has("lines"))
    assert.strictEqual(masterOf(parts, "pages"), "footer")
    assert.isUndefined(masterOf(parts, "lines"))
  })

  it("takes what is dropped anywhere on its page", () => {
    const sheet = { x: 0, y: 0, width: 210, height: 297 }

    const drop = dropping(
      {
        boxes: [],
        parts: partsOf(orderTemplate),
        sections: ["main"],
        areaOf: () => undefined,
        masterAt: () => ({ id: "footer", count: 1, sheet }),
      },
      1,
      { x: 12.4, y: 280.6 },
    )

    assert.deepStrictEqual(drop?.spot, { container: "footer", index: 1, point: { x: 12, y: 281 } })
  })
})

describe("reports", () => {
  it("names what each part reads, and the value the sample has there", () => {
    const bindings = bindingsOf(partsOf(orderTemplate))
    const amount = bindings.find(({ part, field }) => part === "lines" && field === "amount")
    assert.deepStrictEqual(amount?.lists, ["lines"])
    assert.isDefined(sampleOf(orderContract, "short", amount!))
    assert.strictEqual(
      sampleOf(orderContract, "short", { field: "supplier.city", lists: ["lines"] }),
      "Bandung",
    )
    assert.isUndefined(sampleOf(orderContract, "short", { field: "nothing", lists: [] }))
  })

  it("says what each step did, and goes back and forward to any of them", () => {
    const table = nodeIn(framed, "a").value
    const changed = replaceNode(framed, { ...table, name: "Lingkaran" })

    const kindOf = (before: FormTemplate, after: FormTemplate) => stepBetween(before, after).kind

    assert.deepStrictEqual(
      [
        kindOf(orderTemplate, framed),
        kindOf(framed, orderTemplate),
        kindOf(framed, changed),
        kindOf(framed, shiftPart(framed, "a", 1)),
        kindOf(framed, { ...framed, language: "en" }),
      ],
      ["added", "removed", "changed", "moved", "form"],
    )
    assert.deepStrictEqual(
      stepBetween(orderTemplate, framed).parts.map(({ id }) => id),
      ["frame"],
    )

    const history = [1, 2, 3].reduce(
      (now, value) => record(now, value, value * 10_000),
      startHistory(0),
    )

    assert.strictEqual(goTo(history, 1).present, 1)
    assert.strictEqual(goTo(goTo(history, 0), 3).present, 3)
  })

  it("adds a column with the first value of the rows, up to the most a table can have", () => {
    const { value } = nodeIn(orderTemplate, "lines")

    if (value.kind !== "table") throw new Error("lines is no table")
    const label = { id: "Nama" }

    const rows = [{ path: "name", label, field: { name: "name", label, type: "text" as const } }]

    const longer = withColumn(orderTemplate, value, rows)
    assert.strictEqual(longer?.columns.length, value.columns.length + 1)
    assert.deepStrictEqual(checkTemplate(orderContract, replaceNode(orderTemplate, longer)), [])
    assert.isUndefined(withColumn(orderTemplate, value, []))
  })
})
