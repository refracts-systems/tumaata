import {
  canFormat,
  type DocumentField,
  type FieldFormat,
  type LocalizedText,
} from "../../../../../framework/foundation/document-template/mod.ts"
import type { FieldChoice } from "./model.ts"

/** What the selects of the property panel offer. */

export interface Option<Value extends string> {
  readonly value: Value
  readonly label: string
}

export const optionsFrom = <Value extends string>(
  names: Readonly<Record<Value, LocalizedText>>,
  say: (text: LocalizedText) => string,
): ReadonlyArray<Option<Value>> =>
  // SAFETY: the keys of a record typed by Value are its values.
  (Object.keys(names) as Value[]).map((value) => ({ value, label: say(names[value]) }))

/** The released fields by their labels. A field that is no longer released keeps its own name. */
export const fieldOptions = (
  choices: ReadonlyArray<FieldChoice>,
  current: string,
  say: (text: LocalizedText) => string,
): ReadonlyArray<Option<string>> => {
  const known = choices.map(({ path, label }) => ({ value: path, label: say(label) }))

  return current === "" || known.some(({ value }) => value === current)
    ? known
    : [{ value: current, label: `${current} ?` }, ...known]
}

interface NamedFormat {
  readonly format: FieldFormat
  readonly label: LocalizedText
}

const same = (text: string): LocalizedText => ({ id: text, en: text })

const formats: ReadonlyArray<NamedFormat> = [
  { format: { kind: "text" }, label: { id: "Apa adanya", en: "As it is" } },
  { format: { kind: "text", upper: true }, label: { id: "HURUF BESAR", en: "UPPER CASE" } },
  { format: { kind: "number" }, label: same("1.234,5") },
  { format: { kind: "money", currency: "none", decimals: 2 }, label: same("1.234,50") },
  { format: { kind: "money", currency: "symbol", decimals: 2 }, label: same("Rp 1.234,50") },
  { format: { kind: "money", currency: "code", decimals: 2 }, label: same("IDR 1.234,50") },
  { format: { kind: "money", currency: "none", decimals: 0 }, label: same("1.234") },
  { format: { kind: "money", currency: "symbol", decimals: 0 }, label: same("Rp 1.234") },
  { format: { kind: "money", currency: "code", decimals: 0 }, label: same("IDR 1.234") },
  { format: { kind: "words" }, label: { id: "Terbilang", en: "In words" } },
  { format: { kind: "date", style: "short" }, label: same("25/12/2026") },
  { format: { kind: "date", style: "medium" }, label: same("25 Des 2026") },
  { format: { kind: "date", style: "long" }, label: same("25 Desember 2026") },
]

/** Two formats are the same choice when they hold the same settings. */
export const formatKey = (format: FieldFormat | undefined) =>
  format === undefined ? "" : Object.entries(format).toSorted().flat().join("-")

export const formatOf = (key: string): FieldFormat | undefined =>
  formats.find(({ format }) => formatKey(format) === key)?.format

const suits = (field: DocumentField | undefined, format: FieldFormat) =>
  field !== undefined &&
  field.type !== "group" &&
  field.type !== "list" &&
  canFormat(field.type, format)

/** The formats that suit a field, with its usual one first. */
export const formatOptions = (
  field: DocumentField | undefined,
  say: (text: LocalizedText) => string,
): ReadonlyArray<Option<string>> => [
  { value: "", label: say({ id: "Biasa", en: "Usual" }) },
  ...formats.flatMap(({ format, label }) =>
    suits(field, format) ? [{ value: formatKey(format), label: say(label) }] : [],
  ),
]
