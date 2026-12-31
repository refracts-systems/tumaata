import * as Predicate from "effect/Predicate"
import type * as Schema from "effect/Schema"

import type { ResolvedDocument } from "../../../foundation/document-template/mod.ts"

/**
 * The host side of the document engine (ADR-0235). It runs the same WebAssembly module in a browser
 * and in Node, so a page in the designer is the page a document prints on.
 */

export interface RenderRequest {
  /** Fresh from the resolver, or as it was stored; the engine refuses one it cannot read. */
  readonly document: ResolvedDocument | Schema.Json
  /** Identifies the document inside the PDF. The same request gives the same bytes. */
  readonly identity: string
  /** When the document was issued: an ISO 8601 time in UTC. */
  readonly issuedAt: string
}

/** Something a reader of the printed document would miss, or a document the engine cannot draw. */
export interface RenderProblem {
  readonly kind: "overflow" | "outside_page" | "missing_glyph" | "barcode" | "engine"
  /** The template node it belongs to, when that is known. */
  readonly node: string | null
  readonly page: number | null
  readonly detail: string
}

/** Where a node landed on a page, in millimetres. */
export interface NodeBox {
  readonly node: string
  readonly page: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface RenderPreview {
  readonly pages: ReadonlyArray<{
    readonly width: number
    readonly height: number
    readonly svg: string
  }>
  readonly boxes: ReadonlyArray<NodeBox>
  readonly problems: ReadonlyArray<RenderProblem>
}

/** The engine drew nothing, for these reasons. */
export class RenderRefused extends Error {
  readonly problems: ReadonlyArray<RenderProblem>

  constructor(problems: ReadonlyArray<RenderProblem>) {
    super(problems.map((found) => `${found.kind} ${found.node ?? ""} ${found.detail}`).join("; "))
    this.name = "RenderRefused"
    this.problems = problems
  }
}

export interface DocumentEngine {
  /** False when the bytes are not a font. */
  readonly addFont: (font: Uint8Array) => boolean
  /** An image under the name a template gives it, `<sha256>.png` or `.jpg`. */
  readonly addImage: (name: string, image: Uint8Array) => void
  /** Every page as SVG, where each node landed, and the problems. */
  readonly preview: (request: RenderRequest) => RenderPreview
  /** The document as PDF/A-2a. It is refused when any of it would not be readable. */
  readonly pdf: (request: RenderRequest) => Uint8Array<ArrayBuffer>
}

interface EngineExports {
  readonly memory: WebAssembly.Memory
  readonly reserve: (length: number) => number
  readonly release: (pointer: number, length: number) => void
  readonly add_font: (pointer: number, length: number) => number
  readonly add_image: (name: number, nameLength: number, image: number, length: number) => void
  readonly render_preview: (pointer: number, length: number) => number
  readonly render_pdf: (pointer: number, length: number) => number
}

const isEngine = (exports: WebAssembly.Exports): exports is WebAssembly.Exports & EngineExports =>
  exports["memory"] instanceof WebAssembly.Memory &&
  ["reserve", "release", "add_font", "add_image", "render_preview", "render_pdf"].every((name) =>
    Predicate.isFunction(exports[name]),
  )

const isGzip = (bytes: Uint8Array) => bytes[0] === 0x1f && bytes[1] === 0x8b

/** Some web servers name the file's own compression as the transfer's, so it arrives unpacked. */
const decompress = (bytes: Uint8Array<ArrayBuffer>) =>
  isGzip(bytes)
    ? new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")))
    : new Response(bytes)

/**
 * Starts an engine from the bytes of `engine.wasm.gz`. The module imports nothing: it has no clock,
 * files, or network, only the fonts and images added here.
 */
export const startDocumentEngine = async (
  gzipped: Uint8Array<ArrayBuffer>,
): Promise<DocumentEngine> => {
  const { instance } = await WebAssembly.instantiate(await decompress(gzipped).arrayBuffer(), {})

  if (!isEngine(instance.exports)) throw new TypeError("These bytes are not the document engine")
  const engine = instance.exports

  const copyIn = (bytes: Uint8Array) => {
    const pointer = engine.reserve(bytes.length)
    new Uint8Array(engine.memory.buffer, pointer, bytes.length).set(bytes)

    return [pointer, bytes.length] as const
  }

  const call = (render: (pointer: number, length: number) => number, request: RenderRequest) => {
    const answer = render(...copyIn(new TextEncoder().encode(JSON.stringify(request))))
    const [status, length] = new Uint32Array(engine.memory.buffer.slice(answer, answer + 8))
    const body = new Uint8Array(engine.memory.buffer.slice(answer + 8, answer + 8 + length!))
    engine.release(answer, 8 + length!)

    if (status === 0) return body
    throw new RenderRefused(JSON.parse(new TextDecoder().decode(body)))
  }

  return {
    addFont: (font) => engine.add_font(...copyIn(font)) === 1,
    addImage: (name, image) => {
      engine.add_image(...copyIn(new TextEncoder().encode(name)), ...copyIn(image))
    },
    preview: (request) =>
      JSON.parse(new TextDecoder().decode(call(engine.render_preview, request))),
    pdf: (request) => call(engine.render_pdf, request),
  }
}
