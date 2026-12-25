import { readFile } from "node:fs/promises"
import AxeBuilder from "@axe-core/playwright"
import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import type { Locator, Page } from "playwright"
import { startTestEngine } from "../../framework/platform/document-engine/tests/host.ts"
import { builtApp, connectToTenant, fulfillJson, mockRoutes, openedDialog } from "./browser.ts"
import { printedForm } from "./document-designer-fixture.ts"

const tenantId = "01900000-0000-7000-8000-000000000010"
const legalEntityId = "01900000-0000-7000-8000-000000000020"
const partyId = "01900000-0000-7000-8000-000000000021"
const documentId = "01900000-0000-7000-8000-000000000030"
const supplierAccountId = "01900000-0000-7000-8000-000000000022"

const directory = [
  {
    party: { id: partyId, tenantId, kind: "organization", name: "PT Contoh" },
    legalEntityId: null,
  },
]

const configurations = [
  {
    tenantId,
    legalEntityId,
    baseCurrency: "IDR",
    precision: 2,
    fiscalYearStartMonth: 1,
    postingEnabled: true,
    financialEngine: "postgresql",
  },
]

const downloaded = async (page: Page, dialog: Locator) => {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("link", { name: "Download PDF" }).click(),
  ])

  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) }
}

const printAction = "Print or save as PDF"

it.effect(
  "prints an invoice as its tenant's form, with the bytes a server would make",
  () =>
    Effect.gen(function* () {
      const { page, url, errors } = yield* builtApp
      page.setDefaultTimeout(10_000)

      const invoice = {
        id: documentId,
        tenantId,
        legalEntityId,
        kind: "customer_invoice",
        partyId,
        number: "INV/2026/0001",
        invoiceDate: "2026-12-25",
        subtotal: "100.00",
        taxTotal: "11.00",
        total: "111.00",
        openAmount: "111.00",
        sourceType: null,
        sourceId: null,
        creditedInvoiceId: null,
        supplierReference: null,
        lines: [],
      }

      const form = printedForm("billing.customer_invoice")

      yield* Effect.promise(async () => {
        await mockRoutes(page, {
          "GET /user-accounts": (route) => fulfillJson(route, 200, []),
          "GET /parties": (route) => fulfillJson(route, 200, directory),
          "GET /accounting/configurations": (route) => fulfillJson(route, 200, configurations),
          "GET /billing/documents": (route) => fulfillJson(route, 200, [invoice]),
          [`GET /billing/documents/${documentId}`]: (route) => fulfillJson(route, 200, invoice),
          [`GET /billing/documents/${documentId}/print`]: (route) =>
            fulfillJson(route, 200, { document: invoice, layout: null, issuance: null, form }),
          "GET /documents/chain": (route) => fulfillJson(route, 200, { legalEntityId, nodes: [] }),
        })

        await connectToTenant(page, url, "print-session", tenantId, "User accounts")
        await page.getByRole("link", { name: "Billing", exact: true }).click()
        await page.getByRole("link", { name: invoice.number, exact: true }).click()
        await page.getByRole("button", { name: printAction }).click()
        const dialog = await openedDialog(page, `Invoice ${invoice.number}`)
        const { name, bytes } = await downloaded(page, dialog)
        assert.strictEqual(name, "INV-2026-0001.pdf")

        const engine = await startTestEngine()
        const { document, identity, issuedAt } = form
        const server = Buffer.from(engine.pdf({ document, identity, issuedAt }))
        assert.isTrue(server.equals(bytes))
        assert.deepStrictEqual((await new AxeBuilder({ page }).analyze()).violations, [])
      })

      assert.deepStrictEqual(errors, [])
    }),
  { timeout: 120_000 },
)

it.effect(
  "prints a purchase order, and says why when it has no form or would lose a part of it",
  () =>
    Effect.gen(function* () {
      const { page, url, errors } = yield* builtApp
      page.setDefaultTimeout(10_000)

      const order = {
        id: documentId,
        tenantId,
        supplierAccountId,
        status: "confirmed",
        number: "PO/2026/00001",
        confirmedAt: "2026-12-25T03:00:00.000Z",
        currency: "IDR",
        total: "25.00",
        lines: [
          {
            id: "01900000-0000-7000-8000-000000000032",
            itemId: "01900000-0000-7000-8000-000000000033",
            quantity: "2",
            unitPrice: "12.50",
          },
        ],
      }

      const type = "procurement.purchase_order"
      // No layout names a form; then the fonts lack a character; then all is well.
      const answers = [null, printedForm(type, { number: "PO/漢" }), printedForm(type)]
      let asked = 0

      yield* Effect.promise(async () => {
        await mockRoutes(page, {
          "GET /user-accounts": (route) => fulfillJson(route, 200, []),
          "GET /parties": (route) => fulfillJson(route, 200, directory),
          "GET /product/products": (route) => fulfillJson(route, 200, []),
          "GET /inventory/warehouses": (route) => fulfillJson(route, 200, []),
          "GET /accounting/configurations": (route) => fulfillJson(route, 200, configurations),
          "GET /documents/chain": (route) => fulfillJson(route, 200, { legalEntityId, nodes: [] }),
          "GET /procurement/supplier-accounts": (route) => fulfillJson(route, 200, []),
          "GET /procurement/purchase-orders": (route) => fulfillJson(route, 200, [order]),
          [`GET /procurement/purchase-orders/${documentId}`]: (route) =>
            fulfillJson(route, 200, order),
          [`GET /procurement/purchase-orders/${documentId}/receipts`]: (route) =>
            fulfillJson(route, 200, []),
          [`POST /procurement/purchase-orders/${documentId}/print`]: (route) =>
            fulfillJson(route, 200, { form: answers[asked++] }),
        })

        await connectToTenant(page, url, "print-session", tenantId, "User accounts")
        await page.getByRole("link", { name: "Supply", exact: true }).click()
        await page.locator(`a[href="/procurement/${documentId}"]`).first().click()
        const print = page.getByRole("button", { name: printAction })
        const title = `Purchase order ${order.number}`

        await print.click()
        const formless = await openedDialog(page, title)
        await formless.getByRole("link", { name: "Form design" }).waitFor()
        await page.keyboard.press("Escape")

        await print.click()
        const refused = await openedDialog(page, title)
        const reason = await refused.getByRole("alert").innerText()
        assert.include(reason, "(漢)")
        assert.strictEqual(await refused.getByRole("link").count(), 0)
        await page.keyboard.press("Escape")

        await print.click()
        const { name, bytes } = await downloaded(page, await openedDialog(page, title))
        assert.strictEqual(name, "PO-2026-00001.pdf")
        assert.strictEqual(bytes.subarray(0, 5).toString(), "%PDF-")
        // Each copy asks the server again, which records it.
        assert.strictEqual(asked, 3)
      })

      assert.deepStrictEqual(errors, [])
    }),
  { timeout: 120_000 },
)
