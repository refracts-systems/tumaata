import { type DocumentContract, type DocumentField, fieldAt } from "./data-contract.ts"
import {
  type FormFrame,
  isBlank,
  isGhost,
  paperFor,
  type SimpleBuild,
  type SimpleForm,
  startingForm,
} from "./simple.ts"
import { closingParts, notePart, pageFooter, termsSection } from "./simple-closing.ts"
import {
  accentColor,
  type FieldFormat,
  type FormTemplate,
  type Stroke,
  type TableColumn,
  type TemplateNode,
  type TextStyleChange,
} from "./template.ts"

const pale = "#b9b4a8"
const quiet = "#6b6860"
const hair: Stroke = { width: 0.4, color: "#c9c5bb", dash: "solid" }

const spacing = {
  tight: { cell: 0.6, gap: 4 },
  normal: { cell: 1.2, gap: 5 },
  open: { cell: 2, gap: 7 },
} as const

const logoSizes = {
  small: { wide: 24, high: 12 },
  medium: { wide: 36, high: 18 },
  large: { wide: 52, high: 26 },
} as const

/** The colour of the words in the heading: white on a band. */
const headingText = ({ look }: SimpleForm): TextStyleChange =>
  look.style === "band" ? { color: "#ffffff" } : {}

const titleText = ({ look }: SimpleForm): Pick<TemplateNode, "text"> => {
  return { text: { color: look.style === "band" ? "#ffffff" : accentColor } }
}

const logoPart = (build: SimpleBuild): ReadonlyArray<TemplateNode> => {
  const { logo } = build.form

  if (logo.image === undefined) {
    return isGhost(build)
      ? [
          {
            id: "logo",
            kind: "text",
            text: { color: pale, size: 8 },
            width: { unit: "mm", value: 20 },
            runs: [{ text: { id: "+ Logo", en: "+ Logo" } }],
          },
        ]
      : []
  }

  const size = logoSizes[logo.size]

  return [
    {
      id: "logo",
      name: "Logo",
      kind: "image",
      image: logo.image,
      ...size,
      fit: "contain",
      align: "start",
      alt: { id: "Logo", en: "Logo" },
      width: { unit: "mm", value: size.wide },
    },
  ]
}

const headPart = (build: SimpleBuild): ReadonlyArray<TemplateNode> => {
  const { head } = build.form
  const text = { size: 8.5, ...headingText(build.form) }

  if (!isBlank(head)) {
    return [{ id: "head", name: "Teks kepala", kind: "text", text, runs: [{ text: head }] }]
  }

  return isGhost(build)
    ? [
        {
          id: "head",
          kind: "text",
          text: { ...text, color: pale },
          runs: [{ text: { id: "+ Teks kepala", en: "+ Header text" } }],
        },
      ]
    : []
}

const senderPart = (build: SimpleBuild): TemplateNode => {
  const { form, frame } = build
  const look = headingText(form)

  const sender: TemplateNode = {
    id: "sender",
    name: "Pengirim",
    kind: "text",
    style: "strong",
    ...(look.color === undefined ? undefined : { text: look }),
    runs: [{ field: frame.sender }],
  }

  const above = form.logo.at === "above" ? logoPart(build) : []
  const below = headPart(build)

  return above.length + below.length === 0
    ? sender
    : {
        id: "sender-block",
        name: "Pengirim",
        kind: "group",
        layout: "flow",
        gap: 1,
        children: [...above, sender, ...below],
      }
}

/** The number of the document is always black, so on a band it stands below it (ADR-0271). */
const heading = (build: SimpleBuild): TemplateNode => {
  const { contract, form } = build
  const isBand = form.look.style === "band"

  const number: TemplateNode = {
    id: "number",
    kind: "text",
    text: { align: "end" },
    runs: [{ field: contract.title }],
  }

  const row = headingRow(build, isBand ? [] : [number])

  return isBand
    ? {
        id: "heading",
        name: "Kepala dokumen",
        kind: "group",
        layout: "flow",
        gap: 2,
        children: [row, number],
      }
    : row
}

const headingRow = (build: SimpleBuild, number: ReadonlyArray<TemplateNode>): TemplateNode => {
  const { form } = build
  const isBand = form.look.style === "band"
  const rule: Stroke = { width: 1, color: accentColor, dash: "solid" }

  return {
    id: isBand ? "heading-band" : "heading",
    name: isBand ? "Pita judul" : "Kepala dokumen",
    kind: "group",
    layout: "row",
    gap: 8,
    box: isBand
      ? { fill: accentColor, padding: { top: 4, right: 5, bottom: 4, left: 5 } }
      : { border: { bottom: rule }, padding: { top: 0, right: 0, bottom: 3, left: 0 } },
    children: [
      ...(form.logo.at === "beside" ? logoPart(build) : []),
      senderPart(build),
      {
        id: "heading-title",
        name: "Judul",
        kind: "group",
        layout: "flow",
        gap: 0.5,
        width: { unit: "mm", value: form.paper.size === "A5" ? 50 : 80 },
        children: [
          {
            id: "title",
            kind: "text",
            style: "title",
            ...titleText(form),
            runs: [{ text: form.title }],
          },
          ...number,
        ],
      },
    ],
  }
}

/** The released field a fact or a column prints, or undefined when it is no longer released. */
export const releasedAt = (
  { contract, frame }: Pick<SimpleBuild, "contract" | "frame">,
  place: "facts" | "columns",
  field: string,
): DocumentField | undefined => {
  if (place === "facts") return fieldAt([contract.fields], field)
  const list = fieldAt([contract.fields], frame.lines.list)

  return list?.type === "list" ? fieldAt([list.fields], field) : undefined
}

const factParts = (build: SimpleBuild): ReadonlyArray<TemplateNode> =>
  build.form.facts.flatMap(({ field, shown, label }, index): ReadonlyArray<TemplateNode> => {
    const released = releasedAt(build, "facts", field)

    if (released === undefined || (!shown && !isGhost(build))) return []

    const present = { match: "all" as const, tests: [{ field, is: "present" as const }] }

    return [
      {
        id: `fact-${index + 1}`,
        kind: "field",
        field,
        label: label ?? released.label,
        labelAt: "start",
        labelWidth: 32,
        labelText: { color: shown ? quiet : pale },
        ...(shown ? undefined : { text: { color: pale, italic: true } }),
        ...(released.optional === true ? { when: present } : undefined),
      },
    ]
  })

const parties = (build: SimpleBuild): TemplateNode => {
  const { receiver } = build.frame

  return {
    id: "parties",
    name: "Penerima dan fakta",
    kind: "group",
    layout: "row",
    gap: build.form.paper.size === "A5" ? 5 : 10,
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
        width: { unit: "mm", value: build.form.paper.size === "A5" ? 66 : 80 },
        children: factParts(build),
      },
    ],
  }
}

/** The settings of the columns that print, each with its width. One column takes what is left. */
export const printedColumns = ({ frame, form, contract }: Omit<SimpleBuild, "ghosts">) => {
  const usual = new Map(frame.lines.columns.map(({ field, width }) => [field, width]))

  const shown = form.columns.flatMap((column, index) => {
    const released = releasedAt({ contract, frame }, "columns", column.field)

    return column.shown && released !== undefined ? [{ ...column, index, released }] : []
  })

  const rest = shown.find(({ field }) => usual.get(field) == null) ?? shown[0]

  return shown.map((column) => ({
    ...column,
    width: column === rest ? null : (column.width ?? usual.get(column.field) ?? 20),
  }))
}

const columnOf =
  ({ form }: SimpleBuild) =>
  ({
    field,
    index,
    label,
    released,
    width,
  }: ReturnType<typeof printedColumns>[number]): TableColumn => {
    const format: FieldFormat | undefined =
      released.type === "money"
        ? { kind: "money", currency: "none", decimals: form.amounts.decimals }
        : undefined

    const isFigure = released.type === "money" || released.type === "number"

    return {
      id: `column-${index + 1}`,
      header: label ?? released.label,
      width: width === null ? { unit: "share", value: 1 } : { unit: "mm", value: width },
      runs: [{ field, ...(format === undefined ? undefined : { format }) }],
      ...(isFigure ? { text: { align: "end" } } : undefined),
    }
  }

const table = (build: SimpleBuild): ReadonlyArray<TemplateNode> => {
  const { contract, form, frame } = build
  const columns = printedColumns(build).map(columnOf(build))
  const isRuled = form.look.style === "ruled"

  if (columns.length === 0) return []

  return [
    {
      id: "lines",
      name: "Baris",
      kind: "table",
      list: frame.lines.list,
      columns,
      header: { repeat: true, box: { fill: "#f1eee6" } },
      lines: { kind: isRuled ? "all" : "rows", stroke: hair },
      padding: { x: 1.5, y: spacing[form.look.density].cell },
      ...(frame.lines.note === undefined || !form.lines.note
        ? undefined
        : { note: [{ field: frame.lines.note }] }),
      ...(form.lines.carry
        ? {
            carry: {
              field: frame.lines.carry,
              forward: { id: "Dipindahkan ke halaman berikut", en: "Carried forward" },
              brought: { id: "Pindahan dari halaman sebelumnya", en: "Brought forward" },
            },
          }
        : undefined),
      totals: frame.totals.map((field) => ({
        field,
        label: fieldAt([contract.fields], field)?.label ?? { id: field },
        format: { kind: "money", ...form.amounts },
      })),
      empty: { id: "Tidak ada baris", en: "No lines" },
    },
  ]
}

const inWords = (build: SimpleBuild): ReadonlyArray<TemplateNode> => {
  const { form, frame } = build

  if (!form.words && !isGhost(build)) return []
  const color = form.words ? quiet : pale

  return [
    {
      id: "in-words",
      name: "Terbilang",
      kind: "text",
      runs: [
        { text: { id: "Terbilang: ", en: "In words: " }, color },
        {
          field: frame.inWords,
          format: { kind: "words" },
          italic: true,
          ...(form.words ? undefined : { color }),
        },
      ],
    },
  ]
}

/**
 * Builds the form template of a simple form (ADR-0237): the parties, the facts, the lines, and the
 * totals of a document, where its owner's frame puts them and as the tenant's settings say. It is what
 * a simple form prints with, and the skeleton an advanced form starts from.
 */
export const templateOfSimple = (build: SimpleBuild): FormTemplate => {
  const { form } = build

  return {
    format: 1,
    contract: form.contract,
    language: form.language,
    accent: form.look.accent,
    ...(form.look.font === "sans" ? undefined : { text: { font: form.look.font } }),
    styles: [
      { id: "title", name: "Judul", text: { size: 17, bold: true, align: "end", lineHeight: 1.2 } },
      { id: "strong", name: "Nama pengirim", text: { size: 13, bold: true } },
      { id: "small", name: "Kecil", text: { size: 8, color: quiet } },
    ],
    sections: [
      {
        id: "main",
        name: "Isi",
        paper: paperFor(form),
        gap: spacing[form.look.density].gap,
        masters: [pageFooter(build, "footer")],
        children: [
          heading(build),
          parties(build),
          ...table(build),
          ...inWords(build),
          ...notePart(build),
          ...closingParts(build),
        ],
      },
      ...termsSection(build),
    ],
  }
}

/** The template of an owner's frame as a tenant first finds it. */
export const standardTemplate = (contract: DocumentContract, frame: FormFrame): FormTemplate =>
  templateOfSimple({ contract, frame, form: startingForm(contract, frame) })
