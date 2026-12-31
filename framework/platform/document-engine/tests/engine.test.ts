import { createHash } from "node:crypto"
import { gunzipSync } from "node:zlib"

import { assert, beforeAll, describe, it } from "@effect/vitest"

import {
  committedModule,
  engineRecord,
  engineSourceHash,
} from "../../../../tooling/document-engine.ts"
import {
  type DocumentData,
  type FormTemplate,
  type LocalizedText,
  resolveTemplate,
  type Section,
  type TemplateNode,
} from "../../../foundation/document-template/mod.ts"
import {
  orderContract,
  orderOf,
  orderTemplate,
} from "../../../foundation/document-template/tests/fixture.ts"
import { type DocumentEngine, RenderRefused } from "../mod.ts"
import { startTestEngine } from "./host.ts"
import { pdfPages } from "../../../../tests/support/pdf-text.ts"

let engine: DocumentEngine

beforeAll(async () => {
  engine = await startTestEngine()
})

const request = (template: FormTemplate, data: DocumentData, mark?: LocalizedText) => ({
  document: resolveTemplate(orderContract, template, data, mark === undefined ? {} : { mark }),
  identity: "order-1",
  issuedAt: "2026-12-25T03:00:00.000Z",
})

const withNodes = (...children: ReadonlyArray<TemplateNode>): FormTemplate => ({
  ...orderTemplate,
  sections: [{ ...orderTemplate.sections[0]!, masters: [], children }],
})

const placed = (child: TemplateNode): TemplateNode => ({
  id: "canvas",
  kind: "group",
  layout: "positioned",
  high: 40,
  children: [child],
})

/** The printed text, page by page. */
const textOf = async (pdf: Uint8Array) =>
  (await pdfPages(pdf)).map((page) => page.replace(/\s+/g, " "))

const refusal = (run: () => void) => {
  try {
    run()
  } catch (error) {
    if (error instanceof RenderRefused) {
      return error.problems.map(({ kind, node }) => [kind, node])
    }

    throw error
  }

  return []
}

describe("document engine", () => {
  it("is built from the source beside it and imports nothing", async () => {
    const module = gunzipSync(committedModule())

    assert.deepStrictEqual(engineRecord(), {
      source: engineSourceHash(),
      module: createHash("sha256").update(module).digest("hex"),
    })

    assert.deepStrictEqual(WebAssembly.Module.imports(await WebAssembly.compile(module)), [])
  })

  it("gives the same PDF for the same request, also from another engine", async () => {
    const other = await startTestEngine()
    const asked = request(orderTemplate, orderOf(12))
    const first = Buffer.from(engine.pdf(asked))
    assert.isTrue(first.equals(engine.pdf(asked)))
    assert.isTrue(first.equals(other.pdf(asked)))
    assert.include(first.toString("latin1"), "pdfaid:part")
  })

  it("prints every line of a long order once, with its header and carried sums", async () => {
    const pages = await textOf(engine.pdf(request(orderTemplate, orderOf(200))))
    assert.isAbove(pages.length, 4)
    let sum = 0
    let next = 1

    for (const [index, text] of pages.entries()) {
      const last = index === pages.length - 1
      const lines = [...text.matchAll(/Barang (\d+)/g)].map((match) => Number(match[1]))
      const shown = (sum * 1250.5).toLocaleString("id-ID", { minimumFractionDigits: 2 })
      assert.include(text, `Halaman ${index + 1} dari ${pages.length}`)

      if (index > 0 && lines.length > 0) assert.include(text, `Pindahan ${shown}`)

      for (const line of lines) {
        assert.strictEqual(line, next)
        sum += line
        next += 1
      }

      if (!last) assert.include(text, "Dipindahkan")
    }

    assert.strictEqual(next, 201)
    assert.include(pages.join(" "), "Rp 25.135.050,00")
  })

  it("prints text that looks like code as text", async () => {
    const attack = '#panic("x") $x$ [*b*] <l> #read("/etc/passwd")'
    const node: TemplateNode = { id: "t", kind: "text", runs: [{ text: { id: attack } }] }
    const pages = await textOf(engine.pdf(request(withNodes(node), orderOf(1))))
    assert.include(pages.join(), attack)
  })

  it("refuses content taller than its frame, off the page, or without a glyph", () => {
    const long = { id: "kata ".repeat(80) }

    const at = (place: { x: number; height?: number }, id = long): FormTemplate =>
      withNodes(
        placed({
          id: "t",
          kind: "text",
          at: { y: 0, width: 40, ...place },
          runs: [{ text: id }],
        }),
      )

    assert.deepStrictEqual(engine.preview(request(at({ x: 0 }), orderOf(1))).problems, [])

    for (const [template, kind] of [
      [at({ x: 0, height: 10 }), "overflow"],
      [at({ x: 190 }), "outside_page"],
      [at({ x: 0 }, { id: "漢" }), "missing_glyph"],
    ] as const) {
      const asked = request(template, orderOf(1))
      assert.deepStrictEqual(
        refusal(() => engine.pdf(asked)),
        [[kind, "t"]],
      )
      // The designer still shows the page, so that the problem can be seen.
      assert.strictEqual(engine.preview(asked).pages.length, 1)
    }
  })

  it("draws each barcode kind, and names a value it cannot encode", () => {
    const code = (symbology: "qr" | "datamatrix" | "code128" | "code39" | "ean13", field: string) =>
      request(withNodes({ id: symbology, kind: "barcode", symbology, field, wide: 40, high: 20 }), {
        ...orderOf(1),
        number: "PO-2026-1",
        currency: "4006381333931",
      })

    for (const kind of ["qr", "datamatrix", "code128", "code39"] as const) {
      assert.strictEqual(engine.preview(code(kind, "number")).boxes.length, 1)
    }

    assert.strictEqual(engine.preview(code("ean13", "currency")).boxes.length, 1)
    assert.deepStrictEqual(
      refusal(() => engine.preview(code("ean13", "number"))),
      [["barcode", "ean13"]],
    )
  })

  it("places a logo and a barcode beside other nodes of a row", () => {
    const code: TemplateNode = {
      id: "code",
      kind: "barcode",
      symbology: "qr",
      field: "number",
      wide: 20,
      high: 20,
      width: { unit: "mm", value: 30 },
    }

    const image = `${"0".repeat(64)}.png`

    engine.addImage(
      image,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
        "base64",
      ),
    )

    const logo: TemplateNode = {
      id: "logo",
      image,
      kind: "image",
      wide: 24,
      high: 12,
      fit: "contain",
      alt: { id: "Logo" },
      width: { unit: "mm", value: 24 },
    }

    const name: TemplateNode = { id: "name", kind: "text", runs: [{ field: "number" }] }

    const row: TemplateNode = {
      id: "row",
      kind: "group",
      layout: "row",
      children: [logo, code, name],
    }

    const { boxes, problems } = engine.preview(request(withNodes(row), orderOf(1)))
    assert.deepStrictEqual(problems, [])
    const [left] = boxes.filter((box) => box.node === "name")
    assert.closeTo(left!.x, orderTemplate.sections[0]!.paper.margin.left + 54, 1)
  })

  it("says where a node landed, on each page it covers", () => {
    const { boxes, pages } = engine.preview(request(orderTemplate, orderOf(60)))
    const issuer = boxes.filter((box) => box.node === "issuer")
    assert.deepStrictEqual(
      issuer.map((box) => box.page),
      [1],
    )
    assert.closeTo(issuer[0]!.x, 15, 1)

    assert.deepStrictEqual(
      boxes.filter((box) => box.node === "lines").map((box) => box.page),
      pages.map((_, index) => index + 1),
    )
  })

  it("starts each section on a page of its own size, and grows a receipt with its lines", () => {
    const main = orderTemplate.sections[0]!
    const margin = { top: 5, right: 5, bottom: 5, left: 5 }

    const papers: ReadonlyArray<Section["paper"]> = [
      main.paper,
      { size: "A5", landscape: true, margin },
      { size: "Roll80", margin },
    ]

    const sections = papers.map((paper, index): Section => ({
      ...main,
      id: `section-${index}`,
      masters: [],
      paper,
      children: [{ id: `t${index}`, kind: "text", runs: [{ field: "number" }] }],
    }))

    const { pages } = engine.preview(request({ ...orderTemplate, sections }, orderOf(1)))

    assert.deepStrictEqual(
      pages.map((page) => [Math.round(page.width), Math.round(page.height)]),
      [
        [210, 297],
        [210, 148],
        [80, 15],
      ],
    )
  })

  it("prints the status mark of the owner on every page", async () => {
    const pages = await textOf(engine.pdf(request(orderTemplate, orderOf(60), { id: "DRAF" })))
    assert.isTrue(pages.every((page) => page.includes("DRAF")))
  })
})
