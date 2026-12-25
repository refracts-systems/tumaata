import type { Page } from "playwright"

import { ErpModules } from "../../erp/runtime/modules.gen.ts"
import {
  type DocumentData,
  familiesOf,
  type FormTemplate,
  resolveTemplate,
} from "../../framework/foundation/document-template/mod.ts"
import { conflictBody, connectToTenant, fulfillJson, mockRoutes } from "./browser.ts"

export const tenantId = "01900000-0000-7000-8000-000000000010"
export const legalEntityId = "01900000-0000-7000-8000-000000000020"
const templateId = "01900000-0000-7000-8000-000000000040"
export const versionId = "01900000-0000-7000-8000-000000000041"
const documentType = "billing.customer_invoice"
const root = `/document-templates/${documentType}`

/** The contract and the starting forms that the owner of a document type released. */
const releasedForm = (type: string) => {
  const point = ErpModules.flatMap((manifest) => manifest.extensionPoints ?? []).find(
    (one) => one.kind === "document-template" && one.documentType === type,
  )

  if (point?.kind !== "document-template") throw new Error(`${type} released no form`)

  return point
}

/** What the API answers for a document that prints with the first starting form. */
export const printedForm = (type: string, change: DocumentData = {}) => {
  const { contract, starters } = releasedForm(type)
  const { template } = starters[0]!

  return {
    versionId,
    version: 3,
    name: "Formulir kami",
    document: resolveTemplate(contract, template, { ...contract.samples[0]!.data, ...change }),
    identity: "01900000-0000-7000-8000-000000000099",
    issuedAt: "2026-12-25T03:00:00.000Z",
    fonts: [...familiesOf(template)],
    images: [],
  }
}

const { contract, starters } = releasedForm(documentType)

interface Saved {
  readonly expectedRevision: number
  readonly name: string
  readonly draft: FormTemplate
}

/** A tenant with one form, and a server that keeps what is saved. */
export const serveForms = async (page: Page) => {
  const saves: Saved[] = []
  const layouts: unknown[] = []
  const server = { conflict: false }

  const summary = () => ({
    id: templateId,
    name: saves.at(-1)?.name ?? "Faktur kami",
    revision: 1 + saves.length,
    updatedBy: "tester",
    updatedAt: "2026-12-25T03:00:00.000Z",
    published: null,
  })

  const stored = () => ({
    ...summary(),
    draft: saves.at(-1)?.draft ?? starters[0]!.template,
    versions: [],
  })

  await mockRoutes(page, {
    "GET /user-accounts": (route) => fulfillJson(route, 200, []),
    "GET /document-templates": (route) =>
      fulfillJson(route, 200, [
        { documentType, label: contract.label, mayDesign: true, mayPublish: true },
      ]),
    [`GET ${root}/fields`]: (route) => fulfillJson(route, 200, { contract, starters }),
    [`GET ${root}/templates`]: (route) => fulfillJson(route, 200, [summary()]),
    [`GET ${root}/templates/${templateId}`]: (route) => fulfillJson(route, 200, stored()),
    [`GET ${root}/images`]: (route) => fulfillJson(route, 200, []),
    [`PUT ${root}/templates/${templateId}`]: (route) => {
      if (server.conflict) {
        return fulfillJson(route, 409, conflictBody("DocumentTemplateRevisionConflict"))
      }

      saves.push(route.request().postDataJSON())

      return fulfillJson(route, 200, stored())
    },
    [`POST ${root}/templates/${templateId}/versions`]: (route) =>
      fulfillJson(route, 201, {
        id: versionId,
        version: 1,
        publishedBy: "tester",
        publishedAt: "2026-12-25T03:00:00.000Z",
      }),
    "GET /accounting/configurations": (route) =>
      fulfillJson(route, 200, [
        {
          tenantId,
          legalEntityId,
          baseCurrency: "IDR",
          precision: 2,
          fiscalYearStartMonth: 1,
          postingEnabled: true,
          financialEngine: "postgresql",
        },
      ]),
    "GET /parties": (route) => fulfillJson(route, 200, []),
    "GET /billing/print-layouts/customer-invoice": (route) =>
      fulfillJson(route, 200, {
        released: { fields: [], columns: ["description", "net_amount"], rules: [] },
        active: null,
        layouts: [],
      }),
    "POST /billing/print-layouts/customer-invoice": (route) => {
      layouts.push(route.request().postDataJSON())

      return fulfillJson(route, 201, { version: 1 })
    },
  })

  return { saves, layouts, server }
}

export const openForm = async (page: Page, url: string) => {
  await connectToTenant(page, url, "design-session", tenantId, "User accounts")
  await page.getByRole("link", { name: "tumaata home" }).click()
  await page.getByRole("link", { name: /^Form design/ }).click()
  await page.getByRole("button", { name: "Buka Faktur kami" }).click()
  await page.locator("[data-page='1']").waitFor({ timeout: 30_000 })
  await page.getByText("Semua contoh tercetak utuh.").waitFor({ timeout: 60_000 })
}
