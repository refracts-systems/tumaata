import type { DocumentContract } from "./data-contract.ts"
import type {
  Condition,
  FieldFormat,
  FormTemplate,
  LocalizedText,
  MasterPage,
  Stroke,
  TableColumn,
  TemplateNode,
} from "./template.ts"

/**
 * The template a tenant starts from: one A4 page with the parties, the facts, the lines, and the
 * totals of a document. An owner says which of its fields stand where.
 */
export interface StandardForm {
  readonly contract: DocumentContract
  readonly language: FormTemplate["language"]
  readonly title: LocalizedText
  /** Text fields with the names of the sender and the receiver. */
  readonly sender: string
  readonly receiver: {
    readonly label: LocalizedText
    readonly name: string
    readonly address: string
  }
  readonly facts: ReadonlyArray<{
    readonly field: string
    readonly label: LocalizedText
    readonly when?: Condition
  }>
  readonly lines: {
    readonly list: string
    readonly columns: ReadonlyArray<Omit<TableColumn, "id">>
    /** A text printed under each line that has one. */
    readonly note?: string
    /** The amount carried from page to page. */
    readonly carry: string
  }
  readonly totals: ReadonlyArray<{ readonly field: string; readonly label: LocalizedText }>
  /** The amount written in words. */
  readonly inWords: string
  readonly signatures: ReadonlyArray<{ readonly role: LocalizedText; readonly signer: string }>
}

const hair: Stroke = { width: 0.4, color: "#c9c5bb", dash: "solid" }
const rule: Stroke = { width: 1, color: "#1d1d1b", dash: "solid" }
const sided = { top: 20, right: 16, bottom: 22, left: 16 }
const inner = 210 - sided.left - sided.right

/** An amount without its currency: the totals name it. */
export const amountFormat: FieldFormat = { kind: "money", currency: "none", decimals: 2 }

const footer = (title: string): MasterPage => ({
  id: "footer",
  name: "Kaki halaman",
  on: "all",
  children: [
    {
      id: "footer-title",
      kind: "text",
      style: "small",
      at: { x: sided.left, y: 283, width: inner / 2 },
      runs: [{ field: title }],
    },
    {
      id: "footer-page",
      kind: "text",
      style: "small",
      text: { align: "end" },
      at: { x: sided.left + inner / 2, y: 283, width: inner / 2 },
      runs: [
        { text: { id: "Halaman ", en: "Page " } },
        { page: "number" },
        { text: { id: " dari ", en: " of " } },
        { page: "total" },
      ],
    },
  ],
})

const heading = ({ title, sender, contract }: StandardForm): TemplateNode => ({
  id: "heading",
  name: "Kepala dokumen",
  kind: "group",
  layout: "row",
  gap: 8,
  box: {
    border: { bottom: rule },
    padding: { top: 0, right: 0, bottom: 3, left: 0 },
  },
  children: [
    { id: "sender", name: "Pengirim", kind: "text", style: "strong", runs: [{ field: sender }] },
    {
      id: "heading-title",
      name: "Judul",
      kind: "group",
      layout: "flow",
      gap: 0.5,
      width: { unit: "mm", value: 80 },
      children: [
        { id: "title", kind: "text", style: "title", runs: [{ text: title }] },
        { id: "number", kind: "text", text: { align: "end" }, runs: [{ field: contract.title }] },
      ],
    },
  ],
})

const parties = ({ receiver, facts }: StandardForm): TemplateNode => ({
  id: "parties",
  name: "Penerima dan fakta",
  kind: "group",
  layout: "row",
  gap: 10,
  children: [
    {
      id: "receiver",
      name: "Penerima",
      kind: "group",
      layout: "flow",
      gap: 0.5,
      children: [
        { id: "receiver-label", kind: "text", style: "small", runs: [{ text: receiver.label }] },
        {
          id: "receiver-name",
          kind: "text",
          text: { bold: true },
          runs: [{ field: receiver.name }],
        },
        { id: "receiver-address", kind: "text", runs: [{ field: receiver.address }] },
      ],
    },
    {
      id: "facts",
      name: "Fakta dokumen",
      kind: "group",
      layout: "flow",
      gap: 0.8,
      width: { unit: "mm", value: 80 },
      children: facts.map(({ field, label, when }, index) => ({
        id: `fact-${index + 1}`,
        kind: "field" as const,
        field,
        label,
        labelAt: "start" as const,
        labelWidth: 32,
        labelText: { color: "#6b6860" },
        ...(when === undefined ? undefined : { when }),
      })),
    },
  ],
})

const table = ({ lines, totals }: StandardForm): TemplateNode => ({
  id: "lines",
  name: "Baris",
  kind: "table",
  list: lines.list,
  columns: lines.columns.map((column, index) => ({ ...column, id: `column-${index + 1}` })),
  header: { repeat: true, box: { fill: "#f1eee6" } },
  lines: { kind: "rows", stroke: hair },
  padding: { x: 1.5, y: 1.2 },
  ...(lines.note === undefined ? undefined : { note: [{ field: lines.note }] }),
  carry: {
    field: lines.carry,
    forward: { id: "Dipindahkan ke halaman berikut", en: "Carried forward" },
    brought: { id: "Pindahan dari halaman sebelumnya", en: "Brought forward" },
  },
  totals: totals.map((total) => ({
    ...total,
    format: { kind: "money", currency: "symbol", decimals: 2 },
  })),
  empty: { id: "Tidak ada baris", en: "No lines" },
})

const closing = ({ inWords, signatures }: StandardForm): ReadonlyArray<TemplateNode> => [
  {
    id: "in-words",
    name: "Terbilang",
    kind: "text",
    runs: [
      { text: { id: "Terbilang: ", en: "In words: " }, color: "#6b6860" },
      { field: inWords, format: { kind: "words" }, italic: true },
    ],
  },
  {
    id: "signatures",
    name: "Tanda tangan",
    kind: "group",
    layout: "row",
    gap: 24,
    keep: true,
    above: 6,
    children: signatures.map(({ role, signer }, index) => ({
      id: `signature-${index + 1}`,
      kind: "signature" as const,
      role: [{ text: role }],
      signer: [{ field: signer }],
      space: 18,
    })),
  },
]

export const standardTemplate = (form: StandardForm): FormTemplate => ({
  format: 1,
  contract: { type: form.contract.type, version: form.contract.version },
  language: form.language,
  styles: [
    { id: "title", name: "Judul", text: { size: 17, bold: true, align: "end", lineHeight: 1.2 } },
    { id: "strong", name: "Nama pengirim", text: { size: 13, bold: true } },
    { id: "small", name: "Kecil", text: { size: 8, color: "#6b6860" } },
  ],
  sections: [
    {
      id: "main",
      name: "Isi",
      paper: { size: "A4", margin: sided },
      gap: 5,
      masters: [footer(form.contract.title)],
      children: [heading(form), parties(form), table(form), ...closing(form)],
    },
  ],
})
