import { assert, describe, it } from "@effect/vitest"
import * as Schema from "effect/Schema"

import { dropAt, handlesOf, nodeAt, resized, snap } from "./geometry.ts"
import { heldParts, moving, nothing, sizing } from "./gesture.ts"
import { record, redo, startHistory, undo } from "./history.ts"
import { makeMaster, makeObject, makeSection, nodeForField, objectShelves } from "./library.ts"
import {
  alignNodes,
  arrangeGroup,
  choicesOf,
  copiesOf,
  groupNodes,
  insertNodes,
  moveNode,
  type NodePart,
  type Part,
  partsOf,
  type Rect,
  removeParts,
  scopeOf,
  shiftPart,
  spotAfter,
  ungroup,
} from "./model.ts"
import {
  orderContract,
  orderTemplate,
} from "../../../../../framework/foundation/document-template/tests/fixture.ts"
import {
  checkTemplate,
  FormTemplate,
  type TemplateNode,
} from "../../../../../framework/foundation/document-template/mod.ts"

const parts = partsOf(orderTemplate)
const everyPart = [...parts.values()]

const nodesOnly = (all: ReadonlyArray<Part>) =>
  all.filter((part): part is NodePart => part.kind === "node")

/** What the server would refuse, by its own rules. */
const refusals = (template: FormTemplate) =>
  Schema.is(FormTemplate)(template) ? checkTemplate(orderContract, template) : ["shape"]

const square = (x: number, y: number, side = 10): Rect => ({ x, y, width: side, height: side })

const boxFor = (node: string, rect: Rect) => ({ node, page: 1, ...rect })

/** A page with three placed nodes in a frame. */
const placed = insertNodes(
  { ...orderTemplate, sections: [{ ...orderTemplate.sections[0]!, masters: [], children: [] }] },
  { container: orderTemplate.sections[0]!.id, index: 0 },
  [
    {
      id: "frame",
      kind: "group",
      layout: "positioned",
      high: 60,
      children: ["a", "b", "c"].map((id, index): TemplateNode => ({
        id,
        kind: "ellipse",
        stroke: { width: 1, color: "#000000", dash: "solid" },
        at: { x: index * 20, y: index * 5, width: 10, height: 10 },
      })),
    },
  ],
)

const placedRects = new Map([
  ["a", square(0, 0)],
  ["b", square(20, 5)],
  ["c", square(50, 10)],
])

const placeOf = (template: FormTemplate, id: string) => {
  const part = partsOf(template).get(id)

  return part?.kind === "node" ? [part.value.at?.x, part.value.at?.y] : undefined
}

describe("the designer's edits", () => {
  it("adds every kind of object into every part, and the server would accept each", () => {
    for (const part of everyPart) {
      for (const kind of objectShelves.flatMap(({ objects }) => [...objects])) {
        const spot = spotAfter(orderTemplate, parts, part.id)
        const lists = parts.get(spot.container)?.lists ?? []
        const made = makeObject(kind, { contract: orderContract, template: orderTemplate, lists })
        assert.isDefined(made)
        assert.deepStrictEqual(
          refusals(insertNodes(orderTemplate, spot, [made!])),
          [],
          `${kind} at ${part.id}`,
        )
      }
    }
  })

  it("makes a node of every released field", () => {
    for (const { path } of choicesOf(scopeOf(orderContract, []))) {
      const node = nodeForField(
        { contract: orderContract, template: orderTemplate, lists: [] },
        path,
      )

      const spot = spotAfter(orderTemplate, parts, undefined)
      assert.deepStrictEqual(refusals(insertNodes(orderTemplate, spot, [node!])), [], path)
    }
  })

  it("keeps the template valid when any part is copied, moved, shifted, or removed", () => {
    for (const part of everyPart) {
      assert.deepStrictEqual(refusals(removeParts(orderTemplate, new Set([part.id]))), [], part.id)

      for (const by of [-1, 1] as const) {
        assert.deepStrictEqual(refusals(shiftPart(orderTemplate, part.id, by)), [], part.id)
      }
    }

    for (const part of nodesOnly(everyPart)) {
      const copy = copiesOf(orderTemplate, [part.value])
      const beside = { container: part.parent!, index: part.index + 1 }
      const copied = insertNodes(orderTemplate, beside, copy)
      assert.deepStrictEqual(refusals(copied), [], part.id)
      assert.isAbove(partsOf(copied).size, parts.size)
    }
  })

  it("moves a node before and after its siblings without losing one", () => {
    const [first, second, third] = nodesOnly(everyPart).filter(
      (part) => part.parent === orderTemplate.sections[0]!.id,
    )

    const order = (template: FormTemplate) =>
      template.sections[0]!.children.slice(0, 3).map((node) => node.id)

    const container = first!.parent!
    assert.deepStrictEqual(order(moveNode(orderTemplate, first!.id, { container, index: 2 })), [
      second!.id,
      first!.id,
      third!.id,
    ])
    assert.deepStrictEqual(order(moveNode(orderTemplate, third!.id, { container, index: 0 })), [
      third!.id,
      first!.id,
      second!.id,
    ])
  })

  it("never puts a group into itself, nor a page break where a page cannot break", () => {
    const into = { container: "frame", index: 0 }
    assert.strictEqual(moveNode(placed, "frame", into), placed)
    const refused = insertNodes(placed, into, [{ id: "break-1", kind: "page_break" }])
    assert.strictEqual(partsOf(refused).size, partsOf(placed).size)
  })

  it("keeps one section, so a form always has a page", () => {
    const only = orderTemplate.sections[0]!.id
    assert.strictEqual(removeParts(orderTemplate, new Set([only])).sections.length, 1)

    const two = {
      ...orderTemplate,
      sections: [...orderTemplate.sections, makeSection(orderTemplate, "Lampiran")],
    }

    assert.deepStrictEqual(refusals(two), [])
    assert.strictEqual(removeParts(two, new Set([only])).sections.length, 1)
    assert.isUndefined(partsOf(orderTemplate).get(makeMaster(orderTemplate, "Kaki").id))
  })

  it("groups placed nodes where they stand, and ungrouping puts them back", () => {
    const grouped = groupNodes(placed, ["b", "c"], placedRects)!
    assert.deepStrictEqual(refusals(grouped.template), [])
    assert.deepStrictEqual(placeOf(grouped.template, "b"), [0, 0])
    assert.deepStrictEqual(placeOf(grouped.template, grouped.group), [20, 5])
    const freed = ungroup(grouped.template, grouped.group)
    assert.deepStrictEqual(placeOf(freed, "b"), [20, 5])
    assert.deepStrictEqual(placeOf(freed, "c"), [40, 10])
  })

  it("changes how a group arranges its children and back, and stays valid", () => {
    const flowed = nodesOnly(everyPart).filter((part) => part.value.kind === "group")

    for (const { id } of flowed) {
      for (const layout of ["positioned", "columns", "row", "flow"] as const) {
        assert.deepStrictEqual(
          refusals(arrangeGroup(orderTemplate, id, layout, new Map())),
          [],
          `${id} as ${layout}`,
        )
      }
    }
  })

  it("aligns to the outermost edge and spreads the space evenly", () => {
    const ids = ["a", "b", "c"]
    const right = alignNodes(placed, ids, "right", placedRects)
    assert.deepStrictEqual(
      ids.map((id) => placeOf(right, id)?.[0]),
      // Each moved by the distance of its box to the right edge of all three.
      [50, 50, 40],
    )
    const spread = alignNodes(placed, ids, "spread_x", placedRects)
    assert.deepStrictEqual(
      ids.map((id) => placeOf(spread, id)?.[0]),
      [0, 25, 40],
    )
    assert.strictEqual(alignNodes(placed, ["a"], "left", placedRects), placed)
  })
})

describe("the pointer on a page", () => {
  const boxes = [
    boxFor("frame", { x: 0, y: 0, width: 100, height: 60 }),
    ...[...placedRects].map(([id, rect]) => boxFor(id, rect)),
  ]

  const placedParts = partsOf(placed)

  it("finds the innermost node, and nothing on another page", () => {
    assert.strictEqual(nodeAt(boxes, placedParts, 1, { x: 5, y: 5 }), "a")
    assert.strictEqual(nodeAt(boxes, placedParts, 1, { x: 90, y: 50 }), "frame")
    assert.isUndefined(nodeAt(boxes, placedParts, 2, { x: 5, y: 5 }))
  })

  it("snaps to the edge of a neighbour first, and to the grid when none is near", () => {
    const near = snap(square(19.4, 33.3), [square(20, 5)], { reach: 1, grid: 1 })
    assert.approximately(near.x, 0.6, 0.001)
    assert.approximately(near.y, -0.3, 0.001)
    assert.deepStrictEqual(near.guides, [{ axis: "x", at: 20 }])
  })

  it("drops into a frame at the point, and between two nodes that flow", () => {
    const base = { page: 1, section: orderTemplate.sections[0]!.id, area: undefined }
    const inFrame = dropAt({ ...base, boxes, parts: placedParts, point: { x: 70, y: 30 } })
    assert.deepStrictEqual(inFrame?.spot, { container: "frame", index: 3, point: { x: 70, y: 30 } })

    const [first, second] = orderTemplate.sections[0]!.children

    const flowing = [
      boxFor(first!.id, { x: 0, y: 0, width: 100, height: 10 }),
      boxFor(second!.id, { x: 0, y: 20, width: 100, height: 10 }),
    ]

    // A section keeps its nodes in order, whatever is inside them.
    const flat = {
      ...orderTemplate,
      sections: [
        {
          ...orderTemplate.sections[0]!,
          children: [first!, second!].map(({ id }): TemplateNode => ({
            id,
            kind: "space",
            high: 5,
          })),
        },
      ],
    }

    const between = dropAt({
      ...base,
      boxes: flowing,
      parts: partsOf(flat),
      point: { x: 50, y: 15 },
    })

    assert.strictEqual(between?.spot.index, 1)
  })

  it("resizes only what has a size, never below one millimetre", () => {
    const part = placedParts.get("a")
    assert.strictEqual(part?.kind, "node")

    if (part?.kind !== "node") return
    assert.deepStrictEqual(resized(part, { width: -5, height: 30 }, "corner")?.at, {
      x: 0,
      y: 0,
      width: 1,
      height: 30,
    })

    const text: NodePart = {
      ...part,
      within: "section",
      value: { id: "t", kind: "text", runs: [{ text: { id: "Teks" } }] },
    }

    assert.deepStrictEqual(handlesOf(text), [])
  })
})

describe("a drag", () => {
  const scene = {
    boxes: [...placedRects].map(([id, rect]) => boxFor(id, rect)),
    parts: partsOf(placed),
    sections: [orderTemplate.sections[0]!.id],
    areaOf: () => undefined,
  }

  const parts = heldParts(scene.parts, [], "a")
  const held = { kind: "move", page: 1, start: { x: 5, y: 5 }, under: "a", parts } as const

  const pull = (x: number, y: number, free = false) => ({
    point: { x, y },
    over: { page: 1, point: { x, y } },
    free,
  })

  it("takes along what was chosen only when it starts on a chosen node", () => {
    const ids = (selection: ReadonlyArray<string>) =>
      heldParts(scene.parts, selection, "a").map((part) => part.id)

    assert.deepStrictEqual(ids(["a", "b"]), ["a", "b"])
    assert.deepStrictEqual(ids(["b"]), ["a"])
  })

  it("stays a click until the pointer moves a millimetre", () => {
    assert.deepStrictEqual(moving(scene, held, pull(5.5, 5.5)), nothing(1))
  })

  it("lines up with a neighbour, unless the person asks for a free move", () => {
    assert.deepStrictEqual(moving(scene, held, pull(24.2, 5)).by, { x: 20, y: 0 })
    assert.approximately(moving(scene, held, pull(24.2, 5, true)).by.x, 19.2, 0.001)
  })

  it("looks for a place in the flow for one node, and for none when there are more", () => {
    const flows = [...partsOf(orderTemplate).values()].flatMap((part) =>
      part.kind === "node" && part.within === "section" ? [part] : [],
    )

    const boxes = flows.map((part, index) =>
      boxFor(part.id, { x: 0, y: index * 20, width: 100, height: 10 }),
    )

    const flowing = { ...scene, boxes, parts: partsOf(orderTemplate) }
    const one = { ...held, parts: flows.slice(0, 1) }
    const drop = moving(flowing, one, pull(50, 400)).drop
    assert.isDefined(drop)
    assert.isUndefined(moving(flowing, { ...one, parts: flows.slice(0, 2) }, pull(50, 400)).drop)
  })

  it("sizes in whole millimetres, one side at a time", () => {
    const size = { ...held, part: parts[0]!, rect: square(0, 0) }
    assert.deepInclude(sizing({ ...size, kind: "size", handle: "right" }, pull(8.4, 50)).rect, {
      width: 13,
      height: 10,
    })
    assert.strictEqual(
      sizing({ ...size, kind: "size", handle: "bottom" }, pull(0, -90)).rect?.height,
      1,
    )
  })
})

describe("undo", () => {
  it("counts typing within a moment as one step, and forgets what was undone", () => {
    const typed = ["a", "ab", "abc"].reduce(
      (history, value, index) => record(history, value, index * 100, "name"),
      startHistory(""),
    )

    assert.strictEqual(undo(typed).present, "")
    assert.strictEqual(redo(undo(typed)).present, "abc")
    const later = record(typed, "abcd", 5000, "name")
    assert.strictEqual(undo(later).present, "abc")
    assert.strictEqual(redo(record(undo(later), "x", 6000)).present, "x")
    assert.strictEqual(undo(startHistory("only")).present, "only")
  })
})
