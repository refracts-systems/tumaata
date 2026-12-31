import * as Schema from "effect/Schema"

import {
  DocumentArtifact,
  DocumentAsset,
  DocumentAssetUnavailable,
  DocumentAst,
  DocumentContext,
  DocumentHashFailure,
  DocumentRenderLimitExceeded,
  DocumentRenderPolicyViolation,
  DocumentRendererFailure,
  DocumentRenderRequest,
  UnsupportedDocumentCapability,
} from "../../../framework/foundation/mod.ts"

export const IsolatedInvoiceRenderInput = Schema.Struct({
  context: DocumentContext,
  ast: DocumentAst,
  request: DocumentRenderRequest,
  assets: Schema.Array(DocumentAsset),
})

const RendererFailure = Schema.Union([
  DocumentAssetUnavailable,
  DocumentHashFailure,
  DocumentRenderLimitExceeded,
  DocumentRenderPolicyViolation,
  DocumentRendererFailure,
  UnsupportedDocumentCapability,
])

export const IsolatedInvoiceRenderResponse = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ok"),
    metadata: DocumentArtifact,
    bytes: Schema.Uint8Array,
  }),
  Schema.Struct({ status: Schema.Literal("error"), failure: RendererFailure }),
])
