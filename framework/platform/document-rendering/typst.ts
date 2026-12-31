import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"

import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  countLayoutParts,
  createDocumentAst,
  createDocumentRenderRequest,
  createDocumentSnapshot,
  DocumentArtifact,
  DocumentAssetUnavailable,
  DocumentAst,
  DocumentContext,
  type DocumentLayout,
  type DocumentRenderer,
  DocumentRendererFailure,
  type DocumentRenderInput,
  DocumentRenderLimitExceeded,
  type DocumentRenderPolicy,
  DocumentRenderRequest,
  sha256Hex,
  uuidv7,
  validateDocumentRenderPolicy,
} from "../../foundation/mod.ts"
import {
  fontFiles,
  type RenderProblem,
  RenderRefused,
  scriptFontFiles,
  startDocumentEngine,
} from "../document-engine/mod.ts"
import engineRecord from "../document-engine/engine.json" with { type: "json" }

/** The engine by the hash of its module, and the fonts by a number that a change of them raises. */
export const typstRendererVersion = `tumaata-typst@1+engine@${engineRecord.module.slice(0, 16)}+noto@1`

/** Measured to stay within 512 MB for one render in a process of its own (ADR-0287). */
const defaultPolicy: DocumentRenderPolicy = {
  rendererFamily: "native-transactional",
  capabilities: [],
  allowJavaScript: false,
  allowNetwork: false,
  maxAstNodes: 1_100,
  maxPages: 100,
  maxAssetBytes: 10_000_000,
  maxOutputBytes: 50_000_000,
}

const failure = (operation: string, reason: string, cause: unknown = null) =>
  new DocumentRendererFailure({
    rendererFamily: "native-transactional",
    operation,
    reason,
    cause,
  })

const within = (
  limit: DocumentRenderLimitExceeded["limit"],
  actual: number,
  maximum: number,
): Effect.Effect<void, DocumentRenderLimitExceeded> =>
  actual > maximum
    ? Effect.fail(new DocumentRenderLimitExceeded({ limit, actual, maximum }))
    : Effect.void

const checkInput = Effect.fnUntraced(function* (
  input: DocumentRenderInput,
  policy: DocumentRenderPolicy,
) {
  const context = yield* Schema.decodeUnknownEffect(DocumentContext)(input.context)
  const ast = yield* Schema.decodeUnknownEffect(DocumentAst)(input.ast)
  const request = yield* Schema.decodeUnknownEffect(DocumentRenderRequest)(input.request)

  if (request.rendererVersion !== typstRendererVersion) {
    return yield* Effect.fail(failure("input-validation", "the request names another renderer"))
  }

  yield* validateDocumentRenderPolicy(request, policy)
  const parts = countLayoutParts(ast.layout.document)
  yield* within("ast_nodes", parts, policy.maxAstNodes)

  const snapshot = yield* createDocumentSnapshot({
    snapshotId: context.snapshotId,
    tenantId: context.tenantId,
    source: context.source,
    capturedAt: context.capturedAt,
    schemaVersion: context.schemaVersion,
    payload: context.data,
  })

  const checkedAst = yield* createDocumentAst(ast)
  const checkedRequest = yield* createDocumentRenderRequest(request)

  const agrees = [
    [context.tenantId, request.tenantId],
    [context.snapshotId, request.snapshotId],
    [context.snapshotChecksum, request.snapshotChecksum],
    [snapshot.checksum, context.snapshotChecksum],
    [ast.astId, request.astId],
    [ast.snapshotId, request.snapshotId],
    [ast.checksum, request.astChecksum],
    [checkedAst.checksum, ast.checksum],
    [parts, request.astNodeCount],
    [checkedRequest.renderFingerprint, request.renderFingerprint],
    [checkedRequest.fenceScope, request.fenceScope],
  ].every(([received, expected]) => received === expected)

  if (!agrees) {
    return yield* Effect.fail(failure("input-validation", "the parts of the input do not agree"))
  }

  return { ast, request }
})

/** The images the layout places, each one checked against the hash its request names. */
const checkedImages = Effect.fnUntraced(function* (
  images: DocumentLayout["images"],
  request: DocumentRenderRequest,
  given: DocumentRenderInput["assets"],
  policy: DocumentRenderPolicy,
) {
  const unavailable = (assetId: string, reason: string) =>
    Effect.fail(new DocumentAssetUnavailable({ assetId, reason }))

  const total = given.reduce((sum, asset) => sum + asset.content.byteLength, 0)
  yield* within("asset_bytes", total, policy.maxAssetBytes)

  return yield* Effect.forEach(images, (assetId) =>
    Effect.gen(function* () {
      const version = request.assetVersions.find((asset) => asset.assetId === assetId)
      const asset = given.find((candidate) => candidate.assetId === assetId)

      if (version === undefined) return yield* unavailable(assetId, "not in the request")

      if (asset === undefined) return yield* unavailable(assetId, "not given")

      if ((yield* sha256Hex(asset.content)) !== version.contentHash) {
        return yield* unavailable(assetId, "its bytes do not match the request")
      }

      return asset
    }),
  )
})

const require = createRequire(import.meta.url)

/**
 * A new engine for one document. Nothing of a document, a tenant, or its fonts is left for the next
 * one, so the same request gives the same bytes in any order.
 */
const engineFor = async (layout: DocumentLayout, images: DocumentRenderInput["assets"]) => {
  const files = [
    ...layout.fonts.flatMap((family) => fontFiles[family]),
    ...scriptFontFiles(JSON.stringify(layout.document)),
  ]

  const [module, ...fonts] = await Promise.all([
    readFile(new URL("../document-engine/engine.wasm.gz", import.meta.url)),
    ...files.map((file) => readFile(require.resolve(`@expo-google-fonts/${file}`))),
  ])

  const engine = await startDocumentEngine(new Uint8Array(module))

  for (const [index, font] of fonts.entries()) {
    if (!engine.addFont(font)) throw new TypeError(`${files[index]} is not a font`)
  }

  for (const { assetId, content } of images) engine.addImage(assetId, content)

  return engine
}

/** What went wrong and where, without the words of the document. */
const reasonOf = (problems: ReadonlyArray<RenderProblem>) => {
  const found = new Set(
    problems.map(({ kind, node, page }) =>
      [kind, node, page === null ? null : `page ${page}`].filter((part) => part !== null).join(" "),
    ),
  )

  return [...found].slice(0, 20).join("; ")
}

const refused = (cause: unknown) =>
  cause instanceof RenderRefused
    ? failure("layout", reasonOf(cause.problems), cause)
    : failure("layout", "the engine failed", cause)

const draw = Effect.fnUntraced(function* (
  layout: DocumentLayout,
  images: DocumentRenderInput["assets"],
  policy: DocumentRenderPolicy,
) {
  const engine = yield* Effect.tryPromise({
    try: () => engineFor(layout, images),
    catch: (cause) => failure("engine-start", "the engine could not start", cause),
  })

  const asked = {
    document: layout.document,
    identity: layout.identity,
    issuedAt: layout.issuedAt,
  }

  const { pages, problems } = yield* Effect.try({
    try: () => engine.preview(asked),
    catch: refused,
  })

  if (problems.length > 0) return yield* Effect.fail(failure("layout", reasonOf(problems)))
  yield* within("pages", pages.length, policy.maxPages)
  const bytes = yield* Effect.try({ try: () => engine.pdf(asked), catch: refused })
  yield* within("output_bytes", bytes.byteLength, policy.maxOutputBytes)

  return { bytes, pageCount: pages.length }
})

/** Draws stored layouts with the engine of ADR-0235, as the browser does. */
export const makeTypstDocumentRenderer = (
  policy: DocumentRenderPolicy = defaultPolicy,
): DocumentRenderer => ({
  family: "native-transactional",
  render: Effect.fn("DocumentRenderer.typst.render")(function* (input: DocumentRenderInput) {
    const { ast, request } = yield* checkInput(input, policy)
    const images = yield* checkedImages(ast.layout.images, request, input.assets, policy)
    const { bytes, pageCount } = yield* draw(ast.layout, images, policy)

    const metadata = yield* Schema.decodeUnknownEffect(DocumentArtifact)({
      artifactId: uuidv7(),
      fingerprintVersion: request.fingerprintVersion,
      tenantId: request.tenantId,
      snapshotId: request.snapshotId,
      astId: request.astId,
      templateId: request.templateId,
      templateVersion: request.templateVersion,
      documentSchemaVersion: request.documentSchemaVersion,
      rendererFamily: request.rendererFamily,
      rendererVersion: request.rendererVersion,
      assetVersions: request.assetVersions,
      renderFingerprint: request.renderFingerprint,
      contentHash: yield* sha256Hex(bytes),
      mediaType: "application/pdf",
      byteLength: bytes.byteLength,
      pageCount,
      status: "ready",
      createdAt: new Date().toISOString(),
    })

    return { metadata, bytes }
  }),
})
