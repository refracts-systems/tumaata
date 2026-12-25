import { assert, describe, it } from "@effect/vitest"
import * as Schema from "effect/Schema"

import {
  checkSimple,
  checkTemplate,
  FormDraft,
  isSimple,
  missingRoom,
  type SimpleForm,
  startingForm,
  templateOfSimple,
  type TemplateNode,
} from "../mod.ts"
import { orderContract, orderFrame as frame } from "./fixture.ts"

const start = startingForm(orderContract, frame)

const build = (change: Partial<SimpleForm> = {}, ghosts = false) => ({
  contract: orderContract,
  frame,
  form: { ...start, ...change },
  ghosts,
})

const everyNode = (nodes: ReadonlyArray<TemplateNode>): ReadonlyArray<TemplateNode> =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? everyNode(node.children) : [])])

const nodesOf = (change: Partial<SimpleForm>, ghosts = false) =>
  everyNode(templateOfSimple(build(change, ghosts)).sections.flatMap((section) => section.children))

const idsOf = (change: Partial<SimpleForm>, ghosts = false) =>
  nodesOf(change, ghosts).map((node) => node.id)

const columnsOf = (change: Partial<SimpleForm>) =>
  nodesOf(change).flatMap((node) =>
    node.kind === "table" ? node.columns.map(({ runs, width }) => [runs[0], width]) : [],
  )

describe("simple form", () => {
  it("starts as its owner's frame, and is told apart from a template when it is read back", () => {
    assert.deepStrictEqual(checkSimple(build()), [])
    const read = Schema.decodeUnknownSync(FormDraft)
    assert.deepStrictEqual(read(JSON.parse(JSON.stringify(start))), start)
    assert.isTrue(isSimple(read(JSON.parse(JSON.stringify(start)))))
    assert.isFalse(isSimple(read(JSON.parse(JSON.stringify(templateOfSimple(build()))))))
  })

  it("keeps the order of facts and columns, and prints only those that are shown", () => {
    const facts = [
      { field: "currency", shown: true, label: { id: "Valuta" } },
      { field: "date", shown: false },
    ]

    assert.includeMembers(idsOf({ facts }), ["fact-1"])
    assert.notInclude(idsOf({ facts }), "fact-2")

    assert.deepStrictEqual(
      columnsOf({
        columns: [
          { field: "amount", shown: true, width: 32 },
          { field: "price", shown: false },
          { field: "name", shown: true },
        ],
      }).map(([run, width]) => [
        run !== undefined && "field" in run ? run.field : undefined,
        width,
      ]),
      [
        ["amount", { unit: "mm", value: 32 }],
        ["name", { unit: "share", value: 1 }],
      ],
    )
  })

  it("shows what does not print to its editor alone, and that page is a template too", () => {
    const quiet = ["logo", "head", "note", "fact-2"]
    assert.includeMembers(idsOf({}, true), quiet)
    assert.isEmpty(idsOf({}).filter((id) => quiet.includes(id)))
    assert.deepStrictEqual(checkTemplate(orderContract, templateOfSimple(build({}, true))), [])
  })

  it("refuses columns the paper has no room for and fields that are not released", () => {
    const columns = frame.lines.columns.map(({ field }) => ({ field, shown: true }))
    const paper = { ...start.paper, size: "A5" } as const
    assert.strictEqual(missingRoom(build({ columns })), 0)
    assert.strictEqual(missingRoom(build({ columns, paper })), 0)
    const wide = columns.map((column) => ({ ...column, width: 40 }))
    assert.strictEqual(missingRoom(build({ columns: wide, paper })), 62)

    assert.deepStrictEqual(
      checkSimple(build({ columns: [...wide, { field: "secret", shown: true }], paper })).map(
        ({ kind, node, detail }) => [kind, node, detail],
      ),
      [
        ["unknown_field", "columns.secret", "secret"],
        ["too_narrow", "lines", "62"],
      ],
    )
  })
})
