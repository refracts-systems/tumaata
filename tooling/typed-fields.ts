// A field has the type of its data (ADR-0266): a date, an amount, a quantity, a rate, a tax number, and
// a reference to another record each have their own field. This check refuses a plain text box, or the
// browser's own date and number box, for one of them. The fields that already break the rule are in the
// baseline, which may only become shorter.
import { readFile, writeFile } from "node:fs/promises"
import ts from "typescript"

import { isMain } from "./entrypoint.ts"
import { collectSourceFiles, type SourceFile } from "./source-files.ts"

const baselinePath = "tooling/typed-fields-baseline.json"

/** The components that draw a plain box. The typed fields are built from these inside `ui/`. */
const plainTags = new Set(["input", "Input", "TextField"])
const plainTypes = new Set(["text", "number", "date", "datetime-local", "month"])

// A name, a reason, or a search is free text, also when it names a customer or an account.
const freeText =
  /\b(?:name|nama|reason|alasan|notes?|catatan|description|deskripsi|keterangan|search|cari|filter|query)\b/

const record =
  "customer|supplier|vendor|party|item|product|account|warehouse|entity|branch|quotation|order|invoice|bill|relationship"

/** Checked in this order, so "tax rate" is a rate and "credit limit" is an amount. */
const kinds = [
  {
    needs: "a tax number field",
    words: /\b(?:npwp|nitku|vat (?:id|number)|tax (?:id|number|registration)|nomor pajak)\b/,
  },
  { needs: "a rate field", words: /%|\b(?:rate|percent|discount|persen|diskon|tarif|kurs)\b/ },
  { needs: "QuantityField", words: /\b(?:quantity|qty|kuantitas|jumlah|adjustment)\b/ },
  {
    needs: "MoneyField",
    words:
      /\b(?:price|amount|cost|balance|debit|credit(?: limit)?|harga|nominal|biaya|saldo|kredit)\b/,
  },
  {
    needs: "a date field",
    words:
      /\b(?:date|due|valid (?:until|from)|(?:starts|ends) on|as of|tanggal|jatuh tempo|berlaku (?:sampai|mulai))\b/,
  },
  {
    needs: "a field that picks the record",
    words: new RegExp(
      `\\b(?:${record}) id\\b|^(?:customer|supplier|item|product|pelanggan|pemasok|barang|produk)$`,
    ),
  },
] as const

/** "unitPrice-" and "Unit price" both become "unit price". */
const asWords = (text: string): string =>
  text
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[^\p{L}\p{N}%]+/gu, " ")
    .trim()
    .toLowerCase()

const literalText = (node: ts.Node): string => {
  if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) return node.text

  if (ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) return node.text

  const parts: string[] = []

  ts.forEachChild(node, (child) => {
    parts.push(literalText(child))
  })

  return parts.filter(Boolean).join(" ")
}

type Element = ts.JsxOpeningElement | ts.JsxSelfClosingElement

const attribute = (element: Element, name: string): ts.JsxAttribute | undefined =>
  element.attributes.properties
    .filter(ts.isJsxAttribute)
    .find((candidate) => candidate.name.getText() === name)

const attributeText = (element: Element, name: string): string => {
  const initializer = attribute(element, name)?.initializer

  return initializer === undefined ? "" : literalText(initializer).trim()
}

/** The label of the box itself, or of the closest `…Field` around it. */
const labelOf = (element: Element): string => {
  const own = attributeText(element, "label") || attributeText(element, "aria-label")

  if (own !== "") return own

  for (let node: ts.Node = element.parent; !ts.isSourceFile(node); node = node.parent) {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText().endsWith("Field")) {
      return attributeText(node.openingElement, "label")
    }
  }

  return ""
}

const isPlain = (element: Element): boolean => {
  if (!plainTags.has(element.tagName.getText())) return false

  const type = attribute(element, "type")

  // A type chosen by a condition counts when one of its values is a plain box.
  return (
    type === undefined ||
    attributeText(element, "type")
      .split(" ")
      .some((value) => plainTypes.has(value))
  )
}

/** What the box should be instead, or undefined when plain text is right. */
const neededField = (label: string, name: string, type: string): string | undefined => {
  if (/\b(?:date|datetime-local|month)\b/.test(type)) return "a date field"

  const texts = [asWords(label), asWords(name)].filter(Boolean)

  if (texts.some((text) => freeText.test(text))) return undefined

  return kinds.find((kind) => texts.some((text) => kind.words.test(text)))?.needs
}

const isChecked = (path: string) =>
  path.startsWith("apps/web/src/") &&
  !/^apps\/web\/src\/(?:experiments|ui)\//.test(path) &&
  !/\.(?:test|stories)\.tsx$/.test(path)

export const analyzeFields = (file: SourceFile): readonly string[] => {
  const path = file.path.replaceAll("\\", "/")

  if (!isChecked(path)) return []

  const source = ts.createSourceFile(path, file.source, ts.ScriptTarget.Latest, true)
  const failures: string[] = []

  const visit = (node: ts.Node): void => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && isPlain(node)) {
      const label = labelOf(node)
      const name = attributeText(node, "name")
      const needed = neededField(label, name, attributeText(node, "type"))

      if (needed !== undefined) {
        const shown = /^\p{L}/u.test(label) ? label.replace(/\s+/g, " ") : name || "(no label)"

        failures.push(`${path}: "${shown}" needs ${needed}`)
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(source)

  return failures
}

/** What is in `left` more often than in `right`. */
const beyond = (left: readonly string[], right: readonly string[]): readonly string[] => {
  const rest = [...right]

  return left.filter((entry) => {
    const index = rest.indexOf(entry)

    if (index >= 0) rest.splice(index, 1)

    return index < 0
  })
}

/** New failures, and baseline entries that no longer fail and so must be removed. */
export const compareWithBaseline = (failures: readonly string[], baseline: readonly string[]) => ({
  added: beyond(failures, baseline),
  fixed: beyond(baseline, failures),
})

if (isMain(import.meta.url)) {
  const files = await collectSourceFiles("apps/web/src", [".tsx"])
  const failures = files.flatMap(analyzeFields).toSorted()
  const baseline: readonly string[] = JSON.parse(await readFile(baselinePath, "utf8"))
  const { added, fixed } = compareWithBaseline(failures, baseline)

  // Only removes entries, so the command cannot accept a new failure.
  if (process.argv.includes("--prune") && fixed.length > 0) {
    await writeFile(baselinePath, `${JSON.stringify(beyond(baseline, fixed), null, 2)}\n`)
  } else if (fixed.length > 0) {
    console.error(
      `Fixed. Run \`tsx tooling/typed-fields.ts --prune\` to shorten the baseline:\n${fixed.join("\n")}`,
    )
    process.exitCode = 1
  }

  if (added.length > 0) {
    console.error(`${added.join("\n")}\nSee ADR-0266.`)
    process.exitCode = 1
  }
}
