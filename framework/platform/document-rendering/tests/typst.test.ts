import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"

import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { pdfPages } from "../../../../tests/support/pdf-text.ts"
import {
  type FormTemplate,
  resolveTemplate,
  type TemplateNode,
} from "../../../foundation/document-template/mod.ts"
import {
  orderContract,
  orderOf,
  orderTemplate,
} from "../../../foundation/document-template/tests/fixture.ts"
import {
  countLayoutParts,
  createDocumentAst,
  createDocumentRenderRequest,
  createDocumentSnapshot,
  documentContextFromSnapshot,
  type DocumentRenderPolicy,
} from "../../../foundation/mod.ts"
import { fontFiles, scriptFontFiles } from "../../document-engine/mod.ts"
import { makeTypstDocumentRenderer, typstRendererVersion } from "../mod.ts"

const id = (last: number) => `018f0000-0000-7000-8000-${String(last).padStart(12, "0")}`

const pixel = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64",
  ),
)

const pixelHash = createHash("sha256").update(pixel).digest("hex")
const pixelName = `${pixelHash}.png`

const withNodes = (...children: ReadonlyArray<TemplateNode>): FormTemplate => ({
  ...orderTemplate,
  sections: [{ ...orderTemplate.sections[0]!, masters: [], children }],
})

const saying = (text: string) =>
  withNodes({ id: "t", kind: "text", runs: [{ text: { id: text } }] })

const inputOf = (template: FormTemplate, lines = 3, images: ReadonlyArray<string> = []) =>
  Effect.gen(function* () {
    const snapshot = yield* createDocumentSnapshot({
      snapshotId: id(1),
      tenantId: id(2),
      source: { owner: "procurement", type: "purchase_order", id: id(3) },
      capturedAt: "2026-12-31T00:00:00.000Z",
      schemaVersion: 1,
      payload: {},
    })

    const ast = yield* createDocumentAst({
      astId: id(4),
      snapshotId: snapshot.snapshotId,
      documentType: "procurement.purchase_order",
      astVersion: 1,
      layout: {
        document: JSON.parse(
          JSON.stringify(resolveTemplate(orderContract, template, orderOf(lines))),
        ),
        identity: id(3),
        issuedAt: snapshot.capturedAt,
        fonts: ["sans"],
        images,
      },
    })

    const request = yield* createDocumentRenderRequest({
      fingerprintVersion: 2,
      tenantId: snapshot.tenantId,
      snapshotId: snapshot.snapshotId,
      snapshotChecksum: snapshot.checksum,
      astId: ast.astId,
      astChecksum: ast.checksum,
      templateId: "order",
      templateVersion: 1,
      documentSchemaVersion: 1,
      rendererFamily: "native-transactional",
      rendererVersion: typstRendererVersion,
      assetVersions: images.map((assetId) => ({
        assetId,
        version: "1",
        contentHash: assetId.slice(0, 64),
      })),
      capabilities: [],
      astNodeCount: countLayoutParts(ast.layout.document),
      pageCount: 0,
      assetBytes: 0,
      correlationId: "renderer-test",
    })

    return { context: documentContextFromSnapshot(snapshot), ast, request, assets: [] }
  })

const policy: DocumentRenderPolicy = {
  rendererFamily: "native-transactional",
  capabilities: [],
  allowJavaScript: false,
  allowNetwork: false,
  maxAstNodes: 1_000,
  maxPages: 100,
  maxAssetBytes: 1_000,
  maxOutputBytes: 10_000_000,
}

const renderer = makeTypstDocumentRenderer()

describe("Typst document renderer", () => {
  it.effect("gives the same bytes for the same request, whatever was drawn before", () =>
    Effect.gen(function* () {
      const input = yield* inputOf(orderTemplate, 60)
      const first = yield* renderer.render(input)
      yield* renderer.render(yield* inputOf(saying("東京の会社")))
      const again = yield* renderer.render(input)

      assert.deepStrictEqual(again.bytes, first.bytes)
      assert.strictEqual(again.metadata.contentHash, first.metadata.contentHash)
      const pages = yield* Effect.promise(() => pdfPages(first.bytes))
      assert.strictEqual(first.metadata.pageCount, pages.length)
      assert.isAbove(pages.length, 1)
    }),
  )

  it.effect("prints Arabic, Japanese, Korean, and Chinese", () =>
    Effect.gen(function* () {
      const words = ["株式会社サンプル、", "구매 상사", "红星贸易有限公司"]
      const { bytes } = yield* renderer.render(yield* inputOf(saying(["شركة", ...words].join(" "))))
      const text = (yield* Effect.promise(() => pdfPages(bytes))).join().replace(/\s+/g, " ")

      for (const word of words) assert.include(text, word)

      // PDF.js gives the letters of a joined word in the order it finds them on the page.
      for (const letter of "شركة") assert.include(text, letter)
    }),
  )

  it("asks for the fonts of the scripts a text uses, and has every file", () => {
    const families = (text: string) => [
      ...new Set(scriptFontFiles(text).map((file) => file.split("/")[0])),
    ]

    assert.deepStrictEqual(families("PT Contoh, Rp 1.000 «é» Ελλάδα Москва"), [])
    assert.deepStrictEqual(families("شركة"), ["noto-sans-arabic"])
    // The kana say that the text is Japanese, so its Chinese characters take the Japanese shapes.
    assert.deepStrictEqual(families("東京のカフェ"), ["noto-sans-jp", "noto-sans-sc"])
    assert.deepStrictEqual(families("구매"), ["noto-sans-kr"])
    assert.deepStrictEqual(families("红星"), ["noto-sans-sc"])

    const require = createRequire(import.meta.url)

    for (const file of [...Object.values(fontFiles).flat(), ...scriptFontFiles("شの구红")]) {
      assert.isAbove(readFileSync(require.resolve(`@expo-google-fonts/${file}`)).length, 0)
    }
  })

  it.effect("refuses a page that hides something, and says where without its words", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(renderer.render(yield* inputOf(saying("rahasia ᚠ"))))

      assert.strictEqual(error._tag, "DocumentRendererFailure")
      assert.propertyVal(error, "operation", "layout")
      assert.propertyVal(error, "reason", "missing_glyph t page 1")
    }),
  )

  it.effect("draws an image only from the bytes its request names", () =>
    Effect.gen(function* () {
      const logo = withNodes({
        id: "logo",
        kind: "image",
        image: pixelName,
        wide: 20,
        high: 20,
        fit: "contain",
        alt: { id: "Logo" },
      })

      const input = yield* inputOf(logo, 1, [pixelName])
      const asset = { assetId: pixelName, content: pixel }

      const reasonFor = (assets: ReadonlyArray<typeof asset>) =>
        Effect.map(
          Effect.flip(renderer.render({ ...input, assets })),
          (error) => "reason" in error && error.reason,
        )

      assert.isAbove((yield* renderer.render({ ...input, assets: [asset] })).bytes.length, 0)
      assert.strictEqual(yield* reasonFor([]), "not given")
      assert.strictEqual(
        yield* reasonFor([{ ...asset, content: Uint8Array.from([...pixel, 0]) }]),
        "its bytes do not match the request",
      )

      const unnamed = yield* inputOf(logo, 1, [pixelName])

      const request = yield* createDocumentRenderRequest({ ...unnamed.request, assetVersions: [] })
      const error = yield* Effect.flip(renderer.render({ ...unnamed, request, assets: [asset] }))
      assert.propertyVal(error, "reason", "not in the request")
    }),
  )

  it.effect("holds parts, pages, assets, and output to their limits", () =>
    Effect.gen(function* () {
      const input = yield* inputOf(orderTemplate, 60)

      const limitOf = (change: Partial<DocumentRenderPolicy>) =>
        Effect.map(
          Effect.flip(makeTypstDocumentRenderer({ ...policy, ...change }).render(input)),
          (error) => "limit" in error && error.limit,
        )

      assert.strictEqual(yield* limitOf({ maxAstNodes: 60 }), "ast_nodes")
      assert.strictEqual(yield* limitOf({ maxPages: 1 }), "pages")
      assert.strictEqual(yield* limitOf({ maxOutputBytes: 1_000 }), "output_bytes")
    }),
  )

  it.effect("refuses an input whose parts do not agree", () =>
    Effect.gen(function* () {
      const input = yield* inputOf(orderTemplate)
      const other = yield* inputOf(saying("lain"))

      const changed = [
        { ...input, ast: other.ast },
        { ...input, context: { ...input.context, data: { total: "1" } } },
        { ...input, context: { ...input.context, tenantId: id(9) } },
        { ...input, request: { ...input.request, astNodeCount: 1 } },
        { ...input, request: { ...input.request, rendererVersion: "other@1" } },
      ]

      for (const wrong of changed) {
        const error = yield* Effect.flip(renderer.render(wrong))
        assert.propertyVal(error, "operation", "input-validation")
      }
    }),
  )
})
