import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  countLayoutParts,
  createDocumentAst,
  createDocumentRenderRequest,
  createDocumentSnapshot,
  DocumentAst,
  DocumentRenderRequest,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { InvoiceDocumentSnapshot, makeInvoiceDocumentAst } from "./document.ts"
import type { InvoiceForm } from "./invoice-form.ts"

export const InvoiceRenderInput = Schema.Struct({
  snapshot: InvoiceDocumentSnapshot,
  ast: DocumentAst,
  request: DocumentRenderRequest,
})

export class InvoiceRenderInputInvalid extends Schema.TaggedError<InvoiceRenderInputInvalid>()(
  "InvoiceRenderInputInvalid",
  {
    tenantId: InvoiceDocumentSnapshot.fields.tenantId,
    invoiceId: InvoiceDocumentSnapshot.fields.source.fields.id,
    reason: Schema.Literals([
      "tenant",
      "snapshot",
      "ast",
      "request",
      "issuer_name",
      "customer_name",
    ]),
  },
) {}

const validInvoiceSnapshotVersion = (
  snapshot: Schema.Schema.Type<typeof InvoiceDocumentSnapshot>,
) => {
  const { billingAddress, currency, originalTerms } = snapshot.payload
  const issuedFacts = [billingAddress, currency, originalTerms]

  return snapshot.schemaVersion === 1
    ? issuedFacts.every((fact) => fact === undefined)
    : snapshot.schemaVersion === 2 && issuedFacts.every((fact) => fact !== undefined)
}

const requestMatchesInvoice = (
  { snapshot, ast, request }: Schema.Schema.Type<typeof InvoiceRenderInput>,
  checked: Schema.Schema.Type<typeof DocumentRenderRequest>,
) =>
  [
    [request.tenantId, snapshot.tenantId],
    [request.snapshotId, snapshot.snapshotId],
    [request.snapshotChecksum, snapshot.checksum],
    [request.astId, ast.astId],
    [request.astChecksum, ast.checksum],
    [request.astNodeCount, countLayoutParts(ast.layout.document)],
    [request.documentSchemaVersion, snapshot.schemaVersion],
    [request.rendererFamily, "native-transactional"],
    [request.renderFingerprint, checked.renderFingerprint],
    [request.fenceScope, checked.fenceScope],
  ].every(([received, expected]) => received === expected)

/** What rendering an invoice in a form takes. */
export const makeInvoiceRenderInput = Effect.fn("Billing.makeInvoiceRenderInput")(function* (
  snapshot: typeof InvoiceDocumentSnapshot.Type,
  form: InvoiceForm,
  options: {
    readonly astId?: string
    readonly rendererVersion: string
    readonly correlationId: string
  },
) {
  const { astId = uuidv7(), rendererVersion, correlationId } = options
  const ast = yield* makeInvoiceDocumentAst(snapshot, { astId }, form)

  const request = yield* createDocumentRenderRequest({
    fingerprintVersion: 2,
    tenantId: snapshot.tenantId,
    snapshotId: snapshot.snapshotId,
    snapshotChecksum: snapshot.checksum,
    astId: ast.astId,
    astChecksum: ast.checksum,
    templateId: form.templateId,
    templateVersion: form.templateVersion,
    documentSchemaVersion: snapshot.schemaVersion,
    rendererFamily: "native-transactional",
    rendererVersion,
    // An image is named by the hash of its bytes, so its first version is its only one.
    assetVersions: form.layout.images.map((assetId) => ({
      assetId,
      version: "1",
      contentHash: assetId.split(".")[0]!,
    })),
    capabilities: [],
    astNodeCount: countLayoutParts(ast.layout.document),
    // Known only after the render, which holds them to the limits of the renderer.
    pageCount: 0,
    assetBytes: 0,
    correlationId,
  })

  return { snapshot, ast, request } satisfies typeof InvoiceRenderInput.Type
})

/**
 * Checks that the parts of an input agree, before it is stored or handed to a renderer. Whether the
 * layout is the invoice in its own form is for `stage`: a stored one stays as it was staged when the
 * standard form changes.
 */
export const validateInvoiceRenderInput = Effect.fn("Billing.validateInvoiceRenderInput")(
  function* (input: Schema.Codec.Encoded<typeof InvoiceRenderInput>) {
    const decoded = yield* Schema.decodeUnknownEffect(InvoiceRenderInput)(input)
    const { snapshot, ast, request } = decoded

    const invalid = (reason: "snapshot" | "ast" | "request") =>
      new InvoiceRenderInputInvalid({
        tenantId: snapshot.tenantId,
        invoiceId: snapshot.source.id,
        reason,
      })

    const checkedSnapshot = yield* createDocumentSnapshot({
      snapshotId: snapshot.snapshotId,
      tenantId: snapshot.tenantId,
      source: snapshot.source,
      capturedAt: snapshot.capturedAt,
      schemaVersion: snapshot.schemaVersion,
      payload: snapshot.payload,
    })

    if (!validInvoiceSnapshotVersion(snapshot) || checkedSnapshot.checksum !== snapshot.checksum) {
      return yield* Effect.fail(invalid("snapshot"))
    }

    const checkedAst = yield* createDocumentAst(ast)

    if (ast.snapshotId !== snapshot.snapshotId || checkedAst.checksum !== ast.checksum) {
      return yield* Effect.fail(invalid("ast"))
    }

    const checkedRequest = yield* createDocumentRenderRequest(request)

    if (!requestMatchesInvoice(decoded, checkedRequest)) {
      return yield* Effect.fail(invalid("request"))
    }

    return decoded
  },
)
