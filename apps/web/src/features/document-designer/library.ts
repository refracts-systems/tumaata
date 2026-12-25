import type {
  DocumentContract,
  DocumentField,
  FormTemplate,
  LocalizedText,
  MasterPage,
  Section,
  TemplateNode,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { choicesOf, isList, isValue, newId, type NodeKind, scopeOf } from "./model.ts"

/** What the designer adds to a template, ready to print before anything is filled in. */

const ink = "#1d1d1b"
const thin = { width: 0.75, color: ink, dash: "solid" } as const

export const objectKinds = [
  "text",
  "field",
  "table",
  "image",
  "barcode",
  "line",
  "rectangle",
  "ellipse",
  "signature",
  "space",
  "page_break",
  "flow",
  "row",
  "columns",
  "positioned",
  "repeat",
] as const

export type ObjectKind = (typeof objectKinds)[number]

interface Making {
  readonly contract: DocumentContract
  readonly template: FormTemplate
  /** The lists repeated over where the node will stand. */
  readonly lists: ReadonlyArray<string>
}

const columnFormat = (field: DocumentField) =>
  field.type === "money"
    ? { format: { kind: "money" as const, currency: "none" as const, decimals: 2 as const } }
    : undefined

const isFigure = (field: DocumentField) => field.type === "money" || field.type === "number"

/** A table of the first values of a list; amounts stand at the end of their column. */
export const tableFor = ({ contract, template, lists }: Making, list: string): TemplateNode => {
  const scope = scopeOf(contract, [...lists, list])
  const own = choicesOf(scope.slice(0, 1)).filter(isValue).slice(0, 5)
  const id = newId(template, "table")

  return {
    id,
    kind: "table",
    list,
    columns: own.map(({ path, label, field }, index) => ({
      id: `${id}-${index + 1}`,
      header: label,
      width: index === 0 ? { unit: "share", value: 1 } : { unit: "content" },
      runs: [{ field: path, ...columnFormat(field) }],
      ...(isFigure(field) ? { text: { align: "end" as const } } : undefined),
    })),
    header: { repeat: true },
    lines: { kind: "rows", stroke: { width: 0.4, color: "#c9c5bb", dash: "solid" } },
    padding: { x: 1.5, y: 1.2 },
  }
}

/** A labelled value, or a table when the field is a list. */
export const nodeForField = (making: Making, path: string): TemplateNode | undefined => {
  const choice = choicesOf(scopeOf(making.contract, making.lists)).find((one) => one.path === path)

  if (choice === undefined) return undefined

  if (isList(choice)) return tableFor(making, path)

  return {
    id: newId(making.template, "field"),
    kind: "field",
    label: choice.field.label,
    labelAt: "start",
    labelWidth: 32,
    field: path,
  }
}

const group = (
  layout: "flow" | "row" | "columns" | "positioned",
): ((id: string) => TemplateNode) => {
  const extra = layout === "positioned" ? { high: 30 } : { gap: layout === "flow" ? 1 : 6 }

  return (id) => ({ id, kind: "group", layout, children: [], ...extra })
}

const words = (id: string, en: string): LocalizedText => ({ id, en })

const plain: Partial<Record<ObjectKind, (id: string) => TemplateNode>> = {
  text: (id) => ({ id, kind: "text", runs: [{ text: words("Teks", "Text") }] }),
  image: (id) => ({
    id,
    kind: "image",
    wide: 40,
    high: 20,
    fit: "contain",
    alt: words("Logo", "Logo"),
  }),
  line: (id) => ({ id, kind: "line", stroke: thin }),
  rectangle: (id) => ({
    id,
    kind: "group",
    layout: "positioned",
    high: 20,
    children: [],
    box: { border: { top: thin, right: thin, bottom: thin, left: thin } },
  }),
  ellipse: (id) => ({ id, kind: "ellipse", stroke: thin }),
  space: (id) => ({ id, kind: "space", high: 5 }),
  page_break: (id) => ({ id, kind: "page_break" }),
  flow: group("flow"),
  row: group("row"),
  columns: group("columns"),
  positioned: group("positioned"),
}

/** The first value of a scope, which every released document has. */
const firstValue = ({ contract, lists }: Making) =>
  choicesOf(scopeOf(contract, lists)).find(isValue)?.path ?? contract.title

const bound: Partial<Record<ObjectKind, (id: string, making: Making) => TemplateNode | undefined>> =
  {
    field: (_, making) => nodeForField(making, firstValue(making)),
    barcode: (id, { contract }) => ({
      id,
      kind: "barcode",
      symbology: "qr",
      field: contract.title,
      wide: 25,
      high: 25,
    }),
    signature: (id, { contract }) => ({
      id,
      kind: "signature",
      role: [{ text: words("Hormat kami,", "Sincerely,") }],
      signer: [{ field: contract.author }],
      space: 18,
    }),
    table: (_, making) => {
      const list = choicesOf(scopeOf(making.contract, making.lists)).find(isList)

      return list === undefined ? undefined : tableFor(making, list.path)
    },
    repeat: (id, making) => {
      const list = choicesOf(scopeOf(making.contract, making.lists)).find(isList)

      return list === undefined
        ? undefined
        : { id, kind: "group", layout: "flow", gap: 1, repeat: list.path, children: [] }
    },
  }

const prefixes = new Map<ObjectKind, string>([
  ["rectangle", "box"],
  ["flow", "group"],
  ["row", "group"],
  ["columns", "group"],
  ["positioned", "group"],
  ["repeat", "group"],
  ["page_break", "break"],
])

/** A new node, or undefined when the document type has no list to repeat here. */
export const makeObject = (kind: ObjectKind, making: Making): TemplateNode | undefined => {
  const id = newId(making.template, prefixes.get(kind) ?? kind)

  return plain[kind]?.(id) ?? bound[kind]?.(id, making)
}

export const makeSection = (template: FormTemplate, name: string): Section => ({
  id: newId(template, "section"),
  name,
  paper: template.sections.at(-1)!.paper,
  gap: 5,
  masters: [],
  children: [],
})

export const makeMaster = (template: FormTemplate, name: string): MasterPage => ({
  id: newId(template, "page"),
  name,
  on: "all",
  children: [],
})

/** The kinds a style of letters applies to. */
export const hasText = (kind: NodeKind) =>
  kind === "text" ||
  kind === "field" ||
  kind === "table" ||
  kind === "signature" ||
  kind === "group"
