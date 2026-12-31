import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import {
  countLayoutParts,
  DocumentAst,
  createDocumentAst,
  createDocumentRenderRequest,
} from "../../../../framework/foundation/mod.ts"
import {
  CustomerInvoiceDocument,
  InvoiceDocumentAstInput,
  InvoiceDocumentSnapshot,
  InvoiceRenderInputInvalid,
  makeInvoiceDocumentAst,
  makeInvoiceDocumentSnapshot,
  validateInvoiceRenderInput,
} from "../mod.ts"

const invoice: Schema.Codec.Encoded<typeof CustomerInvoiceDocument> = {
  id: "018f0000-0000-7000-8000-000000000001",
  tenantId: "018f0000-0000-7000-8000-000000000002",
  legalEntityId: "018f0000-0000-7000-8000-000000000003",
  kind: "customer_invoice",
  partyId: "018f0000-0000-7000-8000-000000000004",
  number: "INV-001",
  invoiceDate: "2026-11-04",
  subtotal: "25.00",
  taxTotal: "2.50",
  total: "27.50",
  openAmount: "27.50",
  sourceType: "sales.order",
  sourceId: "018f0000-0000-7000-8000-000000000005",
  creditedInvoiceId: null,
  supplierReference: null,
  journalEntryId: "018f0000-0000-7000-8000-000000000006",
  lines: [
    {
      id: "018f0000-0000-7000-8000-000000000007",
      productId: null,
      description: "Item",
      quantity: "2",
      unitPrice: "12.50",
      netAmount: "25.00",
      taxCodeId: null,
      taxAmount: "2.50",
      sourceLineId: null,
      matchedValue: "0.00",
    },
  ],
}

const snapshotInput = {
  snapshotId: "018f0000-0000-7000-8000-000000000008",
  capturedAt: "2026-11-04T00:00:00.000Z",
  issuerName: "Issuer Ltd",
  customerName: "Customer Ltd",
}

const astInput = { astId: "018f0000-0000-7000-8000-000000000009" }

const renderInput = () =>
  Effect.gen(function* () {
    const snapshot = yield* makeInvoiceDocumentSnapshot(invoice, snapshotInput)
    const ast = yield* makeInvoiceDocumentAst(snapshot, astInput)

    const request = yield* createDocumentRenderRequest({
      fingerprintVersion: 2,
      tenantId: snapshot.tenantId,
      snapshotId: snapshot.snapshotId,
      snapshotChecksum: snapshot.checksum,
      astId: ast.astId,
      astChecksum: ast.checksum,
      templateId: "invoice-default",
      templateVersion: 1,
      documentSchemaVersion: 1,
      rendererFamily: "native-transactional",
      rendererVersion: "evaluation@1",
      assetVersions: [],
      capabilities: [],
      astNodeCount: countLayoutParts(ast.layout.document),
      pageCount: 1,
      assetBytes: 0,
      correlationId: "invoice-test",
    })

    return { snapshot, ast, request }
  })

describe("invoice document evaluation", () => {
  it.effect("captures immutable invoice facts and builds its AST", () =>
    Effect.gen(function* () {
      const snapshot = yield* makeInvoiceDocumentSnapshot(invoice, snapshotInput)
      yield* Schema.decodeUnknownEffect(InvoiceDocumentSnapshot)(snapshot)

      const ast = yield* makeInvoiceDocumentAst(snapshot, astInput)
      yield* Schema.decodeUnknownEffect(DocumentAst)(ast)

      const replay = yield* makeInvoiceDocumentAst(snapshot, astInput)

      assert.strictEqual(snapshot.source.owner, "billing")
      assert.strictEqual(snapshot.source.id, invoice.id)
      assert.strictEqual(snapshot.payload.number, invoice.number)
      assert.strictEqual(snapshot.payload.customerName, snapshotInput.customerName)
      assert.notProperty(snapshot.payload, "openAmount")
      assert.strictEqual(ast.snapshotId, snapshot.snapshotId)
      assert.strictEqual(ast.astId, astInput.astId)
      assert.deepStrictEqual(replay, ast)
      const words = JSON.stringify(ast.layout.document)

      for (const shown of [
        "FAKTUR",
        "INV-001",
        snapshotInput.customerName,
        "Item",
        "12,50",
        "27,50",
      ]) {
        assert.include(words, shown)
      }
    }),
  )

  it.effect("does not change the issued snapshot when the open amount changes", () =>
    Effect.gen(function* () {
      const first = yield* makeInvoiceDocumentSnapshot(invoice, snapshotInput)

      const settled = yield* makeInvoiceDocumentSnapshot(
        { ...invoice, openAmount: "0.00" },
        snapshotInput,
      )

      const renamed = yield* makeInvoiceDocumentSnapshot(invoice, {
        ...snapshotInput,
        customerName: "Different Customer",
      })

      assert.strictEqual(settled.checksum, first.checksum)
      assert.notStrictEqual(renamed.checksum, first.checksum)
    }),
  )

  it.effect("rejects non-invoice documents at the snapshot boundary", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        Schema.decodeUnknownEffect(CustomerInvoiceDocument)({ ...invoice, kind: "supplier_bill" }),
      )

      assert.instanceOf(failure, Schema.SchemaError)
    }),
  )

  it.effect("rejects a non-v7 AST identity", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        Schema.decodeUnknownEffect(InvoiceDocumentAstInput)({
          astId: "018f0000-0000-4000-8000-000000000009",
        }),
      )

      assert.instanceOf(failure, Schema.SchemaError)
    }),
  )

  it.effect("rejects changed snapshot, AST, and render request contents", () =>
    Effect.gen(function* () {
      const input = yield* renderInput()
      yield* validateInvoiceRenderInput(input)

      const changedSnapshot = yield* Effect.flip(
        validateInvoiceRenderInput({
          ...input,
          snapshot: {
            ...input.snapshot,
            payload: { ...input.snapshot.payload, customerName: "Other" },
          },
        }),
      )

      assert.instanceOf(changedSnapshot, InvoiceRenderInputInvalid)
      assert.strictEqual(changedSnapshot.reason, "snapshot")

      const changedAst = yield* createDocumentAst({
        ...input.ast,
        snapshotId: input.ast.astId,
      })

      const matchingRequest = yield* createDocumentRenderRequest({
        ...input.request,
        astChecksum: changedAst.checksum,
      })

      const invalidAst = yield* Effect.flip(
        validateInvoiceRenderInput({ ...input, ast: changedAst, request: matchingRequest }),
      )

      assert.instanceOf(invalidAst, InvoiceRenderInputInvalid)
      assert.strictEqual(invalidAst.reason, "ast")

      const invalidRequest = yield* Effect.flip(
        validateInvoiceRenderInput({
          ...input,
          request: { ...input.request, renderFingerprint: "a".repeat(64) },
        }),
      )

      assert.instanceOf(invalidRequest, InvoiceRenderInputInvalid)
      assert.strictEqual(invalidRequest.reason, "request")
    }),
  )
})
