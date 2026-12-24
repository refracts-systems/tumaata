import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"

import { createDocumentRenderRequest, uuidv7 } from "../../framework/foundation/mod.ts"
import { pdfNativeRendererVersion } from "../../framework/platform/mod.ts"
import {
  type InvoiceDocumentSnapshot,
  makeInvoiceDocumentAst,
} from "../../erp/modules/billing/mod.ts"

/** What staging the render of an issued invoice takes, from its snapshot. */
export const buildInvoiceRenderInput = (
  snapshot: Schema.Schema.Type<typeof InvoiceDocumentSnapshot>,
) =>
  Effect.gen(function* () {
    const ast = yield* makeInvoiceDocumentAst(snapshot, { astId: uuidv7() })

    const request = yield* createDocumentRenderRequest({
      fingerprintVersion: 2,
      tenantId: snapshot.tenantId,
      snapshotId: snapshot.snapshotId,
      snapshotChecksum: snapshot.checksum,
      astId: ast.astId,
      astChecksum: ast.checksum,
      templateId: "invoice-default",
      templateVersion: 1,
      documentSchemaVersion: snapshot.schemaVersion,
      rendererFamily: "native-transactional",
      rendererVersion: pdfNativeRendererVersion,
      assetVersions: [],
      capabilities: [],
      astNodeCount: ast.nodes.length,
      pageCount: 1,
      assetBytes: 0,
      correlationId: "invoice-posting-under-render",
    })

    return { snapshot, ast, request }
  })
