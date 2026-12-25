import { assert, describe, it } from "@effect/vitest"
import * as Result from "effect/Result"

import {
  applyEdits,
  checkDraft,
  draftSchemas,
  type FormDraft,
  type FormEdit,
  isSimple,
  readDraft,
  startingForm,
  templateOfSimple,
} from "../mod.ts"
import { orderContract as contract, orderFrame as frame } from "./fixture.ts"

const simple = startingForm(contract, frame)
const advanced = templateOfSimple({ contract, frame, form: simple })
const released = { contract, frame }

const edited = (draft: FormDraft, ...edits: ReadonlyArray<FormEdit>) =>
  Result.getOrThrow(applyEdits(draft, edits))

const refusal = (draft: FormDraft, ...edits: ReadonlyArray<FormEdit>) => {
  const outcome = applyEdits(draft, edits)
  assert.isTrue(Result.isFailure(outcome))

  return Result.isFailure(outcome) ? outcome.failure : undefined
}

describe("edits of a simple form", () => {
  const field = simple.columns[1]!.field

  it("change settings, items by their field, and their order", () => {
    const next = edited(
      simple,
      { edit: "change", id: "look", values: { style: "band" } },
      { edit: "change", id: "title", values: { id: "TAGIHAN" } },
      { edit: "change", id: "form", values: { words: false } },
      { edit: "change", id: `columns.${field}`, values: { label: { id: "Nama kami" } } },
      { edit: "move", id: `columns.${field}`, place: 1 },
      { edit: "remove", id: "closing.1" },
    )

    assert.isTrue(isSimple(next))

    if (!isSimple(next)) return

    assert.deepStrictEqual(next.look, { ...simple.look, style: "band" })
    // A merge keeps what the patch does not name.
    assert.deepStrictEqual(next.title, { ...simple.title, id: "TAGIHAN" })
    assert.isFalse(next.words)
    assert.deepStrictEqual(next.columns[0], {
      ...simple.columns[1]!,
      label: { id: "Nama kami" },
    })
    assert.strictEqual(next.closing.length, simple.closing.length - 1)
    assert.deepStrictEqual(checkDraft(released, next), [])
  })

  it("take an optional value away with null", () => {
    const labelled = edited(simple, {
      edit: "change",
      id: `columns.${field}`,
      values: { label: { id: "Sementara" } },
    })

    assert.deepStrictEqual(
      edited(labelled, { edit: "change", id: `columns.${field}`, values: { label: null } }),
      simple,
    )
  })

  it("are refused by the part they are about, and then none is applied", () => {
    assert.strictEqual(
      refusal(simple, { edit: "change", id: "columns.nothing", values: {} })?.kind,
      "unknown_part",
    )

    const refused = refusal(
      simple,
      { edit: "change", id: "look", values: { style: "band" } },
      { edit: "change", id: "paper", values: { top: 900 } },
    )

    assert.deepInclude(refused, { kind: "malformed", node: "paper" })
    assert.include(refused?.detail, "top")
    assert.strictEqual(
      refusal(simple, { edit: "change", id: "form", values: { contract: { version: 9 } } })?.kind,
      "fixed",
    )
    assert.strictEqual(
      refusal(simple, { edit: "change", id: `columns.${field}`, values: { field: "x" } })?.kind,
      "fixed",
    )
    // A free part is what an advanced form is for.
    assert.strictEqual(
      refusal(simple, {
        edit: "insert",
        into: "form",
        node: { id: "own", kind: "space", high: 4 },
      })?.kind,
      "placement",
    )
  })
})

describe("edits of an advanced form", () => {
  it("change, insert, move, and remove parts by id", () => {
    const next = edited(
      advanced,
      { edit: "change", id: "title", values: { runs: [{ text: { id: "TAGIHAN" } }] } },
      { edit: "change", id: "column-1", values: { width: { unit: "mm", value: 12 } } },
      { edit: "change", id: "main", values: { paper: { margin: { top: 31 } } } },
      { edit: "insert", into: "main", place: 1, node: { id: "own", kind: "space", high: 4 } },
      { edit: "move", id: "in-words", into: "main", place: 1 },
      { edit: "remove", id: "receiver-label" },
    )

    assert.isFalse(isSimple(next))

    if (isSimple(next)) return

    const [section] = next.sections
    assert.deepStrictEqual(
      section!.children.slice(0, 2).map(({ id }) => id),
      ["in-words", "own"],
    )
    assert.strictEqual(section!.paper.margin.top, 31)
    assert.strictEqual(section!.paper.margin.left, advanced.sections[0]!.paper.margin.left)
    const text = JSON.stringify(next)
    assert.include(text, "TAGIHAN")
    assert.include(text, '"width":{"unit":"mm","value":12}')
    assert.notInclude(text, "receiver-label")
    assert.deepStrictEqual(checkDraft(released, next), [])
  })

  it("moves within one container to the place that was asked for", () => {
    const ids = advanced.sections[0]!.children.map(({ id }) => id)

    for (const [at] of ids.entries()) {
      const next = edited(advanced, { edit: "move", id: ids[1]!, place: at + 1 })

      if (isSimple(next)) return
      assert.strictEqual(next.sections[0]!.children[at]!.id, ids[1])
    }
  })

  it("refuses what no template can hold", () => {
    const node = { id: "own", kind: "space", high: 4 } as const
    assert.strictEqual(refusal(advanced, { edit: "remove", id: "main" })?.kind, "placement")
    assert.strictEqual(
      refusal(advanced, { edit: "insert", into: "main", node: { ...node, id: "title" } })?.kind,
      "duplicate_id",
    )
    assert.strictEqual(
      refusal(advanced, { edit: "insert", into: "nowhere", node })?.kind,
      "unknown_part",
    )
    assert.strictEqual(
      refusal(advanced, { edit: "move", id: "heading", into: "heading-title" })?.kind,
      "placement",
    )
    assert.strictEqual(
      refusal(advanced, { edit: "change", id: "title", values: { kind: "line" } })?.kind,
      "fixed",
    )
  })
})

describe("a form a program writes", () => {
  it("has its shape as JSON Schema, with the fields of its document type", () => {
    const schemas = draftSchemas(released)
    const text = JSON.stringify(schemas.simple)

    for (const { field } of [...frame.facts, ...frame.lines.columns]) {
      assert.include(text, `"${field}"`)
    }

    assert.include(text, contract.type)
    assert.include(JSON.stringify(schemas.advanced), "Millimetres")
    assert.include(JSON.stringify(schemas.edit), "RFC 7386")
  })

  it("is told every mistake in its shape at once, and only those of its own level", () => {
    const read = readDraft({ ...simple, words: "yes", paper: { ...simple.paper, size: "A0" } })
    assert.isTrue(Result.isFailure(read))

    if (!Result.isFailure(read)) return

    assert.strictEqual(read.failure.kind, "malformed")
    assert.include(read.failure.detail, "words")
    assert.include(read.failure.detail, "size")
    assert.notInclude(read.failure.detail, "sections")
    assert.deepStrictEqual(Result.getOrThrow(readDraft({ ...advanced })), advanced)
  })
})
