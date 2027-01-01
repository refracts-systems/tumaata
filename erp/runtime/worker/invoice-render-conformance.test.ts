import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import {
  countLayoutParts,
  createDocumentRenderRequest,
  documentContextFromSnapshot,
  type DocumentRenderer,
  sha256Hex,
} from "../../../framework/foundation/mod.ts"
import { typstRendererVersion } from "../../../framework/platform/mod.ts"
import { makeInvoiceBubblewrapEvaluationRenderer } from "../../../tests/support/invoice-bubblewrap-evaluation.ts"
import { makeInvoiceDocumentAst, makeInvoiceDocumentSnapshot } from "../../modules/billing/mod.ts"
import {
  makeIsolatedInvoiceEvaluationRenderer,
  spawnInvoiceRenderChild,
} from "./invoice-render-isolated.ts"
import { pdfPages } from "../../../tests/support/pdf-text.ts"

const checkInvoiceRender = (
  renderer: DocumentRenderer,
  number: string,
  names = { issuerName: "Café Trading", customerName: "São Bento Ltd" },
) =>
  Effect.gen(function* () {
    const prefix = (yield* sha256Hex(new TextEncoder().encode(number))).slice(0, 8)
    let sequence = 0

    const fixtureId = () =>
      `${prefix}-0000-7000-8000-${(++sequence).toString(16).padStart(12, "0")}`

    const invoice = {
      id: fixtureId(),
      tenantId: fixtureId(),
      legalEntityId: fixtureId(),
      partyId: fixtureId(),
      kind: "customer_invoice" as const,
      number,
      invoiceDate: "2026-11-04",
      subtotal: "800.00",
      taxTotal: "80.00",
      total: "880.00",
      openAmount: "880.00",
      sourceType: "sales.order",
      sourceId: fixtureId(),
      creditedInvoiceId: null,
      supplierReference: null,
      journalEntryId: fixtureId(),
      lines: Array.from({ length: 80 }, (_, index) => ({
        id: fixtureId(),
        productId: null,
        description: `ITEM-${String(index + 1).padStart(3, "0")}${index === 39 ? ` ${Array.from({ length: 20 }, (__, word) => `detail${word + 1}`).join(" ")}` : ""}`,
        quantity: "1",
        unitPrice: "10.00",
        netAmount: "10.00",
        taxCodeId: null,
        taxAmount: "1.00",
        sourceLineId: null,
        matchedValue: "0.00",
      })),
    }

    const snapshot = yield* makeInvoiceDocumentSnapshot(invoice, {
      snapshotId: fixtureId(),
      capturedAt: "2026-11-04T00:00:00.000Z",
      ...names,
    })

    const ast = yield* makeInvoiceDocumentAst(snapshot, { astId: fixtureId() })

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
      rendererVersion: typstRendererVersion,
      assetVersions: [],
      capabilities: [],
      astNodeCount: countLayoutParts(ast.layout.document),
      pageCount: 20,
      assetBytes: 0,
      correlationId: "invoice-pagination-conformance",
    })

    const pdf = yield* renderer.render({
      context: documentContextFromSnapshot(snapshot),
      ast,
      request,
      assets: [],
    })

    const pages = yield* Effect.promise(() => pdfPages(pdf.bytes))
    const text = pages.join("\n")

    assert.isAbove(pages.length, 1)
    assert.include(text, "FAKTUR")
    assert.include(text, number)
    assert.notInclude(text, invoice.id)
    assert.notInclude(text, "customer_invoice")
    assert.include(text, names.issuerName)
    assert.include(text, names.customerName)
    assert.match(text, /Subtotal 800,00\s+Total pajak 80,00\s+Total tagihan 880,00/)
    assert.deepStrictEqual(
      text.match(/ITEM-\d{3}/g),
      invoice.lines.map((_, index) => `ITEM-${String(index + 1).padStart(3, "0")}`),
    )
    assert.deepStrictEqual(
      text.match(/detail\d+/g),
      Array.from({ length: 20 }, (_, index) => `detail${index + 1}`),
    )

    for (const page of pages.filter((value) => /ITEM-\d{3}/.test(value))) {
      for (const header of ["Uraian", "Jumlah", "Harga satuan", "Nilai", "Pajak"]) {
        assert.include(page, header)
      }
    }

    return { fingerprint: request.renderFingerprint, contentHash: yield* sha256Hex(pdf.bytes) }
  })

const resourceRehearsal = process.env["TUMAATA_TEST_INVOICE_CGROUP"] === "1"

/** A folder of `pnpm run production:artifacts`: its renderer must give the same bytes. */
const build = process.env["TUMAATA_TEST_BUILD"]

const rehearsalRenderer = () => {
  if (resourceRehearsal) return makeInvoiceBubblewrapEvaluationRenderer(true)

  return build === undefined || build === ""
    ? makeIsolatedInvoiceEvaluationRenderer()
    : makeIsolatedInvoiceEvaluationRenderer(30_000, () =>
        spawnInvoiceRenderChild(`${build}/runtime/invoice-render-child.js`),
      )
}

it.effect(
  "renders every line and the totals of a multi-page Billing invoice",
  () =>
    Effect.gen(function* () {
      const evidence = yield* checkInvoiceRender(rehearsalRenderer(), "INV-2026-0042")

      assert.deepStrictEqual(evidence, {
        fingerprint: "e3ac73c7ea36ef6ddf829fc9741f773d25474c9d52588697f6b0eccbc74bac45",
        contentHash: "0be80a655c4ff6100dfd64141444de1c1b193949968b83f724131246f9760702",
      })
    }),
  { timeout: resourceRehearsal ? 100_000 : 30_000 },
)

it.effect(
  "renders Japanese and Korean party names in a Billing invoice",
  () =>
    Effect.gen(function* () {
      const evidence = yield* checkInvoiceRender(rehearsalRenderer(), "INV-2026-0043", {
        issuerName: "仕入商事",
        customerName: "구매 상사",
      })

      assert.deepStrictEqual(evidence, {
        fingerprint: "2b6bd680568323e34075571aa1fcc9bf7882854d0d0d567a1129efc8ec5033c4",
        contentHash: "bd39f253ff4dc9067b4cb3e2652df66d9eb50b72db259caee45a5a78cd6ba7dc",
      })
    }),
  { timeout: resourceRehearsal ? 100_000 : 30_000 },
)

it.effect.skipIf(!resourceRehearsal)(
  "renders distinct multi-page invoices with two cgroup-limited children",
  () =>
    Effect.gen(function* () {
      const renderer = makeInvoiceBubblewrapEvaluationRenderer(true)
      const invoices = ["INV-LOAD-1", "INV-LOAD-2", "INV-LOAD-3", "INV-LOAD-4"]

      yield* Effect.forEach(invoices, (number) => checkInvoiceRender(renderer, number), {
        concurrency: 2,
        discard: true,
      })
    }),
  { timeout: 180_000 },
)
