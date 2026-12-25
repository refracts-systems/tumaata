import { AxeBuilder } from "@axe-core/playwright"
import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import type { Page } from "playwright"
import {
  builtApp,
  conflictBody,
  connectToTenant,
  forbiddenBody,
  fulfillJson,
  mockRoutes,
  openedDialog,
} from "./browser.ts"

const tenantId = "01900000-0000-7000-8000-000000000010"
const legalEntityId = "01900000-0000-7000-8000-000000000020"
const partyId = "01900000-0000-7000-8000-000000000021"
const orgId = "01900000-0000-7000-8000-000000000023"
const orderId = "01900000-0000-7000-8000-000000000022"
const invoiceId = "01900000-0000-7000-8000-000000000030"
const lineId = "01900000-0000-7000-8000-000000000031"
const journalEntryId = "01900000-0000-7000-8000-000000000032"

const configuration = {
  tenantId,
  legalEntityId,
  baseCurrency: "IDR",
  precision: 2,
  fiscalYearStartMonth: 1,
  postingEnabled: true,
  financialEngine: "postgresql",
}

const invoice = {
  id: invoiceId,
  tenantId,
  legalEntityId,
  kind: "customer_invoice",
  partyId,
  number: "INV-0001",
  invoiceDate: "2026-10-24",
  subtotal: "100.00",
  taxTotal: "11.00",
  total: "111.00",
  openAmount: "111.00",
  sourceType: "sales.order",
  sourceId: orderId,
  creditedInvoiceId: null,
  supplierReference: null,
  journalEntryId,
  lines: [
    {
      id: lineId,
      productId: null,
      description: "Widget",
      quantity: "2",
      unitPrice: "50.00",
      netAmount: "100.00",
      taxCodeId: null,
      taxAmount: "11.00",
      sourceLineId: null,
      matchedValue: "0.00",
    },
  ],
}

/** What the invoice prints with: a layout that drops three columns and shows the due date. */
const printFacts = {
  document: invoice,
  layout: {
    id: "01900000-0000-7000-8000-000000000033",
    tenantId,
    legalEntityId,
    documentType: "billing.customer_invoice",
    version: 1,
    settings: {
      headerText: "Thank you for your business",
      footerText: "Pay to BCA 123",
      fields: ["due_date"],
      columns: ["description", "net_amount"],
      paperSize: "Letter",
    },
    createdBy: "billing-admin",
    createdAt: "2026-10-01T00:00:00.000Z",
  },
  issuance: { dueDate: "2026-11-23", paymentTerms: "Net 30", billingAddress: null },
  form: null,
}

const directory = [
  {
    party: { id: partyId, tenantId, kind: "organization", name: "PT Pembeli" },
    legalEntityId: null,
  },
  {
    party: { id: orgId, tenantId, kind: "organization", name: "PT Demo Trading" },
    legalEntityId,
  },
]

const openBilling = async (page: Page, url: string) => {
  await connectToTenant(page, url, "billing-session", tenantId, "User accounts")
  await page.getByRole("link", { name: "Billing", exact: true }).click()
  await page.getByRole("heading", { name: "Billing", exact: true }).waitFor({ timeout: 5_000 })
}

it.effect(
  "lists billing documents and opens one by URL",
  () =>
    Effect.gen(function* () {
      const { page, url, errors } = yield* builtApp
      const requests: Array<{ path: string; search: string }> = []

      yield* Effect.promise(async () => {
        await page.route("**/api/**", (route) => {
          const requestUrl = new URL(route.request().url())
          const path = requestUrl.pathname.replace(/^\/api/, "")
          requests.push({ path, search: requestUrl.search })

          if (path === "/user-accounts") return fulfillJson(route, 200, [])

          if (path === "/parties") return fulfillJson(route, 200, directory)

          if (path === "/accounting/configurations") return fulfillJson(route, 200, [configuration])

          if (path === "/billing/documents") {
            return fulfillJson(
              route,
              200,
              requestUrl.searchParams.get("side") === "payable" ? [] : [invoice],
            )
          }

          if (path === `/billing/documents/${invoiceId}`) return fulfillJson(route, 200, invoice)

          if (path === `/billing/documents/${invoiceId}/print`) {
            return fulfillJson(route, 200, printFacts)
          }

          return fulfillJson(route, 404, { code: "unexpected_test_request" })
        })

        await openBilling(page, url)

        await page.getByRole("link", { name: "INV-0001", exact: true }).waitFor()
        assert.isTrue(
          requests.some(
            (request) =>
              request.path === "/billing/documents" &&
              request.search.includes(`legalEntityId=${legalEntityId}`) &&
              request.search.includes("side=receivable"),
          ),
        )
        await page.getByText("Open", { exact: true }).first().waitFor()
        await page.getByText("PT Pembeli", { exact: true }).first().waitFor()

        // Every column keeps room for its content; a squeezed column wraps text one character per line.
        const cells = page.locator("tbody tr").first().locator("th, td")
        const count = await cells.count()
        assert.equal(count, 7)

        for (let index = 0; index < count; index += 1) {
          const box = await cells.nth(index).boundingBox()
          assert.isAbove(box?.width ?? 0, 48, `column ${index + 1} is too narrow`)
          assert.isBelow(box?.height ?? 999, 80, `column ${index + 1} wraps onto too many lines`)
        }

        await page.getByRole("option", { name: "PT Demo Trading" }).waitFor({ state: "attached" })
        assert.deepEqual(
          (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()).violations,
          [],
        )

        await page.getByRole("link", { name: "INV-0001", exact: true }).click()
        await page.getByRole("heading", { name: "Invoice INV-0001", exact: true }).waitFor()
        assert.equal(new URL(page.url()).pathname, `/billing/${invoiceId}`)
        await page.getByRole("cell", { name: "111.00" }).first().waitFor()
        await page.getByRole("rowheader", { name: "Widget", exact: true }).waitFor()

        // The printed sheet follows the layout the invoice was issued with.
        const sheet = page.locator("[data-print-sheet]")
        await sheet.getByText("Thank you for your business").waitFor({ state: "attached" })
        assert.equal(await sheet.getAttribute("data-print-paper"), "Letter")
        assert.deepEqual(await sheet.locator("thead th").allTextContents(), ["Description", "Net"])
        assert.include(await sheet.textContent(), "Due date2026-11-23")
        assert.include(await sheet.textContent(), "Pay to BCA 123")
        assert.deepEqual(
          (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()).violations,
          [],
        )

        await page
          .getByRole("combobox", { name: "Documents for", exact: true })
          .selectOption("payable")
        await page.getByRole("button", { name: "Apply filters", exact: true }).click()
        await page.getByText("No supplier bills in this legal entity yet.").waitFor()
        assert.equal(new URL(page.url()).searchParams.get("side"), "payable")
      })

      assert.deepEqual(errors, [])
    }),
  { timeout: 120_000 },
)

const mockBilling = (
  page: Page,
  options: { readonly configurations: unknown[]; readonly documentsStatus: number },
) =>
  page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, "")

    if (path === "/user-accounts") return fulfillJson(route, 200, [])

    if (path === "/parties") return fulfillJson(route, 200, directory)

    if (path === "/accounting/configurations") {
      return fulfillJson(route, 200, options.configurations)
    }

    if (path === "/billing/documents") {
      return options.documentsStatus === 403
        ? fulfillJson(route, 403, forbiddenBody())
        : fulfillJson(route, 200, [invoice])
    }

    return fulfillJson(route, 404, { code: "unexpected_test_request" })
  })

it.effect(
  "tells the user when they may not read billing documents",
  () =>
    Effect.gen(function* () {
      const { page, url } = yield* builtApp

      yield* Effect.promise(async () => {
        await mockBilling(page, { configurations: [configuration], documentsStatus: 403 })
        await openBilling(page, url)
        const alert = page.getByRole("alert")
        await alert.waitFor()
        assert.include(await alert.innerText(), "permission")
        await page.getByRole("button", { name: "Try loading billing documents again" }).waitFor()
      })
    }),
  { timeout: 120_000 },
)

it.effect(
  "tells the user when the invoice's print layout cannot be loaded",
  () =>
    Effect.gen(function* () {
      const { page, url } = yield* builtApp

      yield* Effect.promise(async () => {
        await mockRoutes(page, {
          "GET /user-accounts": (route) => fulfillJson(route, 200, []),
          "GET /parties": (route) => fulfillJson(route, 200, directory),
          "GET /accounting/configurations": (route) => fulfillJson(route, 200, [configuration]),
          "GET /billing/documents": (route) => fulfillJson(route, 200, [invoice]),
          [`GET /billing/documents/${invoiceId}`]: (route) => fulfillJson(route, 200, invoice),
          [`GET /billing/documents/${invoiceId}/print`]: (route) =>
            fulfillJson(route, 403, forbiddenBody()),
          "GET /documents/chain": (route) => fulfillJson(route, 200, { legalEntityId, nodes: [] }),
        })
        await openBilling(page, url)
        await page.getByRole("link", { name: "INV-0001", exact: true }).click()
        await page.getByRole("heading", { name: "Invoice INV-0001", exact: true }).waitFor()
        await page.getByRole("alert").waitFor()
        assert.include(await page.getByRole("alert").innerText(), "permission")
        await page.getByRole("button", { name: "Try loading print layout again" }).waitFor()
      })
    }),
  { timeout: 120_000 },
)

it.effect(
  "explains that billing needs a configured legal entity",
  () =>
    Effect.gen(function* () {
      const { page, url } = yield* builtApp

      yield* Effect.promise(async () => {
        await mockBilling(page, { configurations: [], documentsStatus: 200 })
        await openBilling(page, url)
        await page.getByText("No legal entity is configured for accounting yet.").waitFor()
        await page.getByRole("link", { name: "Configure one in Accounting" }).waitFor()
      })
    }),
  { timeout: 120_000 },
)

it.effect(
  "creates an invoice from a confirmed order and explains why it cannot",
  () =>
    Effect.gen(function* () {
      const { page, url, errors } = yield* builtApp
      const orderId = "01900000-0000-7000-8000-000000000040"
      const customerId = "01900000-0000-7000-8000-000000000041"
      let attempts = 0
      let invoiceBody: unknown

      yield* Effect.promise(async () => {
        await mockRoutes(page, {
          "GET /user-accounts": (route) => fulfillJson(route, 200, []),
          "GET /parties": (route) => fulfillJson(route, 200, directory),
          "GET /accounting/configurations": (route) => fulfillJson(route, 200, [configuration]),
          "GET /billing/documents": (route) =>
            fulfillJson(route, 200, attempts < 2 ? [] : [invoice]),
          [`GET /billing/documents/${invoiceId}`]: (route) => fulfillJson(route, 200, invoice),
          [`GET /billing/documents/${invoiceId}/print`]: (route) =>
            fulfillJson(route, 200, {
              document: invoice,
              layout: null,
              issuance: null,
              form: null,
            }),
          "GET /sales/customers": (route) =>
            fulfillJson(route, 200, [
              { id: customerId, tenantId, name: "PT Pembeli", email: "finance@pembeli.test" },
            ]),
          "GET /sales/orders": (route) =>
            fulfillJson(route, 200, [
              {
                id: orderId,
                tenantId,
                customerId,
                quotationId: null,
                status: "confirmed",
                number: "SO/2026/00001",
                confirmedAt: "2026-10-20T00:00:00.000Z",
                total: "140.00",
                lines: [{ itemId: customerId, quantity: "1", unitPrice: "140.00" }],
              },
            ]),
          "POST /billing/invoices": (route) => {
            attempts += 1
            invoiceBody = route.request().postDataJSON()

            return attempts === 1
              ? fulfillJson(route, 409, conflictBody("DocumentCurrencyMismatch"))
              : fulfillJson(route, 201, invoice)
          },
        })
        await openBilling(page, url)
        await page.getByText("No invoices or credit notes in this legal entity yet.").waitFor()

        await page.getByRole("button", { name: "Create invoice", exact: true }).click()
        const dialog = await openedDialog(page, "Create invoice")
        await dialog.waitFor()
        assert.deepEqual(
          (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()).violations,
          [],
        )
        await dialog
          .getByRole("combobox", { name: "Sales order", exact: true })
          .selectOption(orderId)
        await dialog.getByRole("button", { name: "Create invoice", exact: true }).click()
        await dialog.getByRole("alert").waitFor()
        assert.include(await dialog.getByRole("alert").innerText(), "differs from the legal entity")

        attempts = 1
        await dialog.getByRole("button", { name: "Create invoice", exact: true }).click()
        await page.getByRole("heading", { name: "Invoice INV-0001", exact: true }).waitFor()
        assert.equal(new URL(page.url()).pathname, `/billing/${invoiceId}`)
        assert.deepEqual(invoiceBody, {
          orderId,
          invoiceDate: new Date().toISOString().slice(0, 10),
        })
      })

      assert.deepEqual(errors, [])
    }),
  { timeout: 120_000 },
)

it.effect(
  "receives a payment against an open invoice and shows it settled",
  () =>
    Effect.gen(function* () {
      const { page, url, errors } = yield* builtApp
      let document = invoice
      let paymentBody: unknown
      const bankId = "01900000-0000-7000-8000-000000000060"
      let attempts = 0

      yield* Effect.promise(async () => {
        await page.route("**/api/**", (route) => {
          const requestUrl = new URL(route.request().url())
          const path = requestUrl.pathname.replace(/^\/api/, "")

          if (path === "/user-accounts") return fulfillJson(route, 200, [])

          if (path === "/parties") return fulfillJson(route, 200, directory)

          if (path === "/accounting/configurations") {
            return fulfillJson(route, 200, [configuration])
          }

          if (path === "/accounting/accounts") {
            return fulfillJson(route, 200, [
              { id: bankId, tenantId, code: "1101", name: "Bank", type: "asset" },
            ])
          }

          if (path === "/billing/documents") return fulfillJson(route, 200, [document])

          if (path === `/billing/documents/${invoiceId}`) return fulfillJson(route, 200, document)

          if (path === `/billing/documents/${invoiceId}/print`) {
            return fulfillJson(route, 200, { document, layout: null, issuance: null, form: null })
          }

          return fulfillJson(route, 404, { code: "unexpected_test_request" })
        })

        await page.route("**/api/settlement/receipts", (route) => {
          paymentBody = route.request().postDataJSON()
          attempts += 1

          if (attempts === 1)
            return fulfillJson(route, 409, conflictBody("SettlementExceedsOpenAmount"))

          document = { ...document, openAmount: "0.00" }

          return fulfillJson(route, 201, {
            id: "01900000-0000-7000-8000-000000000050",
            number: "RCV/2026/00001",
            amount: "111.00",
            unallocatedAmount: "0.00",
          })
        })

        await openBilling(page, url)
        await page.getByRole("link", { name: "INV-0001", exact: true }).click()
        await page.getByRole("heading", { name: "Invoice INV-0001", exact: true }).waitFor()

        await page.getByRole("button", { name: "Receive payment", exact: true }).click()
        const dialog = await openedDialog(page, "Receive payment")
        await dialog.waitFor()
        await dialog.getByRole("combobox", { name: "Cash or bank account" }).selectOption(bankId)
        assert.equal(await dialog.getByRole("textbox", { name: "Amount" }).inputValue(), "111.00")
        assert.deepEqual(
          (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()).violations,
          [],
        )

        // An invalid amount is explained beside the field, which keeps what was typed.
        const amount = dialog.getByRole("textbox", { name: "Amount" })
        await amount.fill("abc")
        await dialog.getByRole("button", { name: "Receive payment", exact: true }).click()
        await dialog.getByText("Enter a date and an amount such as 100.00.").waitFor()
        assert.equal(await amount.inputValue(), "abc")
        assert.equal(await amount.getAttribute("aria-invalid"), "true")
        assert.include((await amount.getAttribute("aria-describedby")) ?? "", "-error")
        assert.isUndefined(paymentBody)

        await amount.fill("111.00")
        await dialog.getByRole("button", { name: "Receive payment", exact: true }).click()
        await dialog
          .getByText("The amount is more than what is still open on this document.")
          .waitFor()
        await dialog.getByRole("button", { name: "Receive payment", exact: true }).click()
        await dialog.waitFor({ state: "hidden" })

        assert.deepEqual(paymentBody, {
          legalEntityId,
          partyId,
          paymentDate: new Date().toISOString().slice(0, 10),
          amount: "111.00",
          cashAccountId: bankId,
          allocations: [{ invoiceId, amount: "111.00" }],
        })
        await page.getByText("Settled", { exact: true }).first().waitFor()
        assert.equal(await page.getByRole("button", { name: "Receive payment" }).count(), 0)
      })

      assert.deepEqual(errors, [])
    }),
  { timeout: 120_000 },
)

it.effect(
  "creates a supplier bill from a released order and explains why it cannot",
  () =>
    Effect.gen(function* () {
      const { page, url, errors } = yield* builtApp
      const orderId = "01900000-0000-7000-8000-000000000070"
      const orderLineId = "01900000-0000-7000-8000-000000000071"
      const productId = "01900000-0000-7000-8000-000000000072"
      const billId = "01900000-0000-7000-8000-000000000073"
      let attempts = 0
      let billBody: unknown

      const bill = {
        ...invoice,
        id: billId,
        kind: "supplier_bill",
        number: "BILL/2026/00001",
        sourceType: "procurement.purchase_order",
        sourceId: orderId,
        supplierReference: "SUP-77",
      }

      yield* Effect.promise(async () => {
        await mockRoutes(page, {
          "GET /user-accounts": (route) => fulfillJson(route, 200, []),
          "GET /parties": (route) => fulfillJson(route, 200, directory),
          "GET /accounting/configurations": (route) => fulfillJson(route, 200, [configuration]),
          "GET /billing/documents": (route) => fulfillJson(route, 200, attempts < 2 ? [] : [bill]),
          [`GET /billing/documents/${billId}`]: (route) => fulfillJson(route, 200, bill),
          "GET /product/products": (route) =>
            fulfillJson(route, 200, [
              { id: productId, tenantId, code: "WIDGET", name: "Widget", type: "stockable" },
            ]),
          "GET /procurement/purchase-orders": (route) =>
            fulfillJson(route, 200, [
              {
                id: orderId,
                tenantId,
                supplierAccountId: partyId,
                status: "confirmed",
                number: "PO/2026/00001",
                confirmedAt: "2026-10-20T00:00:00.000Z",
                currency: "IDR",
                total: "25.00",
                lines: [{ id: orderLineId, itemId: productId, quantity: "2", unitPrice: "12.50" }],
              },
            ]),
          [`GET /procurement/purchase-orders/${orderId}/matching`]: (route) =>
            fulfillJson(route, 200, {
              purchaseOrderId: orderId,
              supplierAccountId: partyId,
              partyId,
              legalEntityId,
              status: "confirmed",
              currency: "IDR",
              lines: [
                {
                  purchaseOrderLineId: orderLineId,
                  productId,
                  ordered: "2",
                  received: "2",
                  closed: "0",
                  returned: "0",
                  unitPrice: "12.50",
                  taxCodeId: null,
                },
              ],
            }),
          "POST /billing/supplier-bills": (route) => {
            attempts += 1
            billBody = route.request().postDataJSON()

            return attempts === 1
              ? fulfillJson(route, 409, conflictBody("BillExceedsReceipt"))
              : fulfillJson(route, 201, bill)
          },
        })

        await openBilling(page, url)
        await page
          .getByRole("combobox", { name: "Documents for", exact: true })
          .selectOption("payable")
        await page.getByRole("button", { name: "Apply filters", exact: true }).click()
        await page.getByText("No supplier bills in this legal entity yet.").waitFor()

        await page.getByRole("button", { name: "Create supplier bill", exact: true }).click()
        const dialog = await openedDialog(page, "Create supplier bill")
        await dialog.waitFor()
        await dialog
          .getByRole("combobox", { name: "Purchase order", exact: true })
          .selectOption(orderId)
        await dialog.getByRole("textbox", { name: "Supplier reference" }).fill("SUP-77")
        assert.equal(
          await dialog.getByRole("textbox", { name: /Widget.*2 received/ }).inputValue(),
          "2",
        )
        assert.deepEqual(
          (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()).violations,
          [],
        )
        await dialog.getByRole("button", { name: "Create supplier bill", exact: true }).click()
        await dialog.getByRole("alert").waitFor()
        assert.include(await dialog.getByRole("alert").innerText(), "bills more than was received")

        await dialog.getByRole("button", { name: "Create supplier bill", exact: true }).click()
        await page.getByRole("heading", { name: "Supplier bill BILL/2026/00001" }).waitFor()
        assert.deepEqual(billBody, {
          purchaseOrderId: orderId,
          billDate: new Date().toISOString().slice(0, 10),
          supplierReference: "SUP-77",
          lines: [{ purchaseOrderLineId: orderLineId, quantity: "2", unitPrice: "12.50" }],
        })
        await page.getByRole("button", { name: "Make payment", exact: true }).waitFor()
      })

      assert.deepEqual(errors, [])
    }),
  { timeout: 120_000 },
)
