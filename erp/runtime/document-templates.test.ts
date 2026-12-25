import { assert, beforeAll, describe, it } from "@effect/vitest"

import { resolveTemplate } from "../../framework/foundation/document-template/mod.ts"
import { validateModuleRegistry } from "../../framework/modules/module/mod.ts"
import type { DocumentEngine } from "../../framework/platform/document-engine/mod.ts"
import { startTestEngine } from "../../framework/platform/document-engine/tests/host.ts"
import { ErpModules } from "./modules.gen.ts"

const released = ErpModules.flatMap((manifest) =>
  (manifest.extensionPoints ?? []).flatMap((point) =>
    point.kind === "document-template" ? [point] : [],
  ),
)

let engine: DocumentEngine

beforeAll(async () => {
  engine = await startTestEngine()
})

describe("released document templates", () => {
  it("are complete in their manifests", () => {
    assert.deepStrictEqual(validateModuleRegistry(ErpModules), [])
    assert.sameMembers(
      released.map((point) => point.documentType),
      ["billing.customer_invoice", "procurement.purchase_order"],
    )
  })

  // A tenant that changes nothing prints every kind of document without losing a word.
  it.each(
    released.flatMap(({ contract, documentType, starters }) =>
      starters.flatMap(({ name, template }) =>
        contract.samples.map((sample) => ({
          title: `${documentType} ${name.id} ${sample.name}`,
          document: resolveTemplate(contract, template, sample.data),
        })),
      ),
    ),
  )("print $title", ({ document }) => {
    const { pages, problems } = engine.preview({
      document,
      identity: "sample",
      issuedAt: "2026-12-25T00:00:00.000Z",
    })

    assert.deepStrictEqual(problems, [])
    assert.isAbove(pages.length, 0)
  })
})
