import { readFileSync } from "node:fs"

import * as Effect from "effect/Effect"

import {
  InvoiceDocumentSnapshot,
  makeInvoiceRenderInput,
  standardInvoiceForm,
} from "../../erp/modules/billing/mod.ts"
import {
  makeIsolatedInvoiceEvaluationRenderer,
  spawnInvoiceRenderChild,
} from "../../erp/runtime/worker/invoice-render-isolated.ts"
import {
  createDocumentSnapshot,
  documentContextFromSnapshot,
} from "../../framework/foundation/mod.ts"
import { typstRendererVersion } from "../../framework/platform/mod.ts"
import { isMain } from "../entrypoint.ts"

/** Measures invoices as the evaluation worker draws them, each in a process of its own (ADR-0287). */

const id = (last: number) => `018f0000-0000-7000-8000-${String(last).padStart(12, "0")}`

const latin = { issuer: "PT Contoh Penjual", customer: "CV Contoh Pelanggan" }

const fixtures = {
  short: { lines: 3, ...latin },
  usual: { lines: 80, ...latin },
  long: { lines: 500, ...latin },
  limit: { lines: 1_000, ...latin },
  scripts: {
    lines: 80,
    issuer: "شركة النور للتجارة",
    customer: "株式会社サンプル / 구매 상사 / 红星贸易",
  },
} as const

const snapshotOf = ({ lines, issuer, customer }: (typeof fixtures)[keyof typeof fixtures]) =>
  Effect.gen(function* () {
    const source = { owner: "billing", type: "customer_invoice", id: id(2) } as const

    const payload = {
      number: "INV/2026/000123",
      invoiceDate: "2026-12-31",
      legalEntityId: id(3),
      partyId: id(4),
      issuerName: issuer,
      customerName: customer,
      subtotal: `${lines * 45_000}.00`,
      taxTotal: `${lines * 4_950}.00`,
      total: `${lines * 49_950}.00`,
      lines: Array.from({ length: lines }, (_, index) => ({
        description: `Kertas HVS A4 80 gram, dus ${index + 1}`,
        quantity: "1",
        unitPrice: "45000.00",
        netAmount: "45000.00",
        taxAmount: "4950.00",
      })),
    } satisfies (typeof InvoiceDocumentSnapshot.Type)["payload"]

    const snapshot = yield* createDocumentSnapshot({
      snapshotId: id(1),
      tenantId: id(5),
      source,
      capturedAt: "2026-12-31T00:00:00.000Z",
      schemaVersion: 1,
      payload,
    })

    return { ...snapshot, source, payload }
  })

/** Starts a child and follows the most memory it held; Linux only, from its own accounts. */
const watched = () => {
  let peakKilobytes = 0

  const spawn = () => {
    const child = spawnInvoiceRenderChild()

    const timer = setInterval(() => {
      try {
        const status = readFileSync(`/proc/${child.pid}/status`, "utf8")
        peakKilobytes = Math.max(peakKilobytes, Number(/VmHWM:\s+(\d+)/.exec(status)?.[1] ?? 0))
      } catch {
        clearInterval(timer)
      }
    }, 10)

    child.once("close", () => clearInterval(timer))

    return child
  }

  return { spawn, peakMegabytes: () => Math.round(peakKilobytes / 1_024) }
}

const measure = (name: keyof typeof fixtures) =>
  Effect.gen(function* () {
    const snapshot = yield* snapshotOf(fixtures[name])

    const input = yield* makeInvoiceRenderInput(snapshot, standardInvoiceForm(snapshot), {
      astId: id(6),
      rendererVersion: typstRendererVersion,
      correlationId: "document-benchmark",
    })

    const { spawn, peakMegabytes } = watched()
    const start = performance.now()

    const { metadata } = yield* makeIsolatedInvoiceEvaluationRenderer(60_000, spawn).render({
      ...input,
      context: documentContextFromSnapshot(snapshot),
      assets: [],
    })

    return {
      name,
      lines: fixtures[name].lines,
      parts: input.request.astNodeCount,
      pages: metadata.pageCount,
      outputBytes: metadata.byteLength,
      milliseconds: Math.round(performance.now() - start),
      peakMegabytes: peakMegabytes(),
      contentHash: metadata.contentHash,
    }
  })

if (isMain(import.meta.url)) {
  console.log(typstRendererVersion)

  for (const name of ["short", "usual", "long", "limit", "scripts"] as const) {
    console.log(JSON.stringify(await Effect.runPromise(measure(name))))
  }
}
