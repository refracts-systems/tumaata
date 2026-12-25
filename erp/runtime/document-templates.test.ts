import { assert, beforeAll, describe, it } from "@effect/vitest"

import {
  checkSimple,
  resolveTemplate,
  type SimpleForm,
  startingForm,
  templateOfSimple,
} from "../../framework/foundation/document-template/mod.ts"
import { validateModuleRegistry } from "../../framework/modules/module/mod.ts"
import type { DocumentEngine } from "../../framework/platform/document-engine/mod.ts"
import { startTestEngine } from "../../framework/platform/document-engine/tests/host.ts"
import { ErpModules } from "./modules.gen.ts"

const released = ErpModules.flatMap((manifest) =>
  (manifest.extensionPoints ?? []).flatMap((point) =>
    point.kind === "document-template" ? [point] : [],
  ),
)

const long = (length: number) => ({ id: "Kalimat contoh. ".repeat(length / 16) })

/** Settings far from the ones a form starts with, each on a paper of its own. */
const looks = [
  { style: "band", accent: "#2e5a87", font: "serif", density: "open", size: "Letter" },
  { style: "ruled", accent: "#a33925", font: "mono", density: "tight", size: "Continuous" },
  { style: "clean", accent: "#2e6b4a", font: "sans", density: "tight", size: "A5" },
] as const

const changed = (
  start: SimpleForm,
  { size, ...look }: (typeof looks)[number],
  columns: SimpleForm["columns"],
): SimpleForm => ({
  ...start,
  look,
  paper: { size, top: 45, bottom: 12 },
  head: long(480),
  note: long(480),
  terms: long(2990),
  columns,
  facts: start.facts.map((fact) => ({ ...fact, shown: true })),
  amounts: { currency: "code", decimals: 0 },
  closing: [
    { kind: "text", text: long(384) },
    { kind: "blank" },
    { kind: "signature", role: { id: "Disetujui" }, party: "receiver", name: "Nama Contoh" },
  ],
})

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

  // A simple form is closed settings, so any choice of them has to print whole (ADR-0237).
  it.each(
    released.flatMap(({ contract, documentType, frame }) =>
      looks.flatMap((look) => {
        const start = startingForm(contract, frame)
        const fewer = look.size === "A5" ? start.columns.slice(1, 5) : start.columns
        const form = changed(start, look, fewer)

        return contract.samples.map((sample) => ({
          title: `${documentType} ${look.style} ${look.size} ${sample.name}`,
          problems: checkSimple({ contract, frame, form }),
          document: resolveTemplate(
            contract,
            templateOfSimple({ contract, frame, form }),
            sample.data,
          ),
        }))
      }),
    ),
  )("print whole as a simple form: $title", ({ document, problems }) => {
    assert.deepStrictEqual(problems, [])

    assert.deepStrictEqual(
      engine.preview({ document, identity: "sample", issuedAt: "2026-12-25T00:00:00.000Z" })
        .problems,
      [],
    )
  })
})
