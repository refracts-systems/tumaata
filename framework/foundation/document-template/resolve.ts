import * as Predicate from "effect/Predicate"

import {
  type DocumentContract,
  type DocumentData,
  type DocumentField,
  type DocumentValue,
  fieldAt,
} from "./data-contract.ts"
import {
  compareDecimals,
  defaultFormat,
  type DocumentLanguage,
  formatValue,
  sumDecimals,
} from "./format.ts"
import {
  accentColor,
  type Box,
  type Condition,
  defaultTextStyle,
  type FieldFormat,
  type FormTemplate,
  type LocalizedText,
  paperOf,
  type Run,
  type Section,
  type TableNode,
  type TemplateNode,
  type TextStyle,
  type TextStyleChange,
} from "./template.ts"

/**
 * Turns a template and the facts of one document into the resolved document the engine lays out:
 * words, sizes, and colours, with no field, condition, or list left in it. The designer, the
 * browser, and a server call this one function, so they agree on what a document says.
 */

type TableOf = typeof TableNode.Type

/** One place in the data: the item of the innermost list first, the document last. */
interface Place {
  readonly fields: ReadonlyArray<ReadonlyArray<DocumentField>>
  readonly data: ReadonlyArray<DocumentData>
}

interface Context {
  readonly language: DocumentLanguage
  readonly currency: string
  readonly base: TextStyle
  readonly styles: ReadonlyMap<string, TextStyleChange>
  readonly names: boolean
}

export interface ResolvedRun {
  readonly text?: string
  readonly page?: "number" | "total"
  readonly bold?: boolean
  readonly italic?: boolean
  readonly underline?: boolean
  readonly color?: string
}

/** What `document.typ` reads. Its shape is private to the engine and has no compatibility promise. */
export interface ResolvedDocument {
  readonly title: string
  readonly author: string
  readonly language: DocumentLanguage
  readonly mark: string | null
  readonly sections: ReadonlyArray<object>
}

const isData = (value: DocumentValue | undefined): value is DocumentData =>
  Predicate.isObject(value) && !Array.isArray(value)

/** The value a path names, seen from the innermost item that has its first name. */
const valueAt = (place: Place, path: string): DocumentValue | undefined => {
  const [first, ...rest] = path.split(".")
  const depth = place.fields.findIndex((fields) => fields.some((field) => field.name === first))
  let found: DocumentValue | undefined = place.data[depth]?.[first!]

  for (const name of rest) found = isData(found) ? found[name] : undefined

  return found
}

const textAt = (place: Place, path: string) => {
  const value = valueAt(place, path)

  return Predicate.isString(value) || Predicate.isNumber(value) ? String(value) : ""
}

const listAt = (place: Place, path: string): ReadonlyArray<Place> => {
  const field = fieldAt(place.fields, path)
  const value = valueAt(place, path)

  if (field?.type !== "list" || !Array.isArray(value)) return []

  return value.map((item: DocumentData) => ({
    fields: [field.fields, ...place.fields],
    data: [item, ...place.data],
  }))
}

const holds = (place: Place, test: Condition["tests"][number]) => {
  const actual = textAt(place, test.field)
  const expected = test.value ?? ""

  if (test.is === "present") return actual !== ""

  if (test.is === "empty") return actual === ""
  const order = compareDecimals(actual, expected)

  if (test.is === "above") return order === 1

  if (test.is === "below") return order === -1
  const same = order === undefined ? actual === expected : order === 0

  return test.is === "equals" ? same : !same
}

/** Whether a node prints. */
const prints = (place: Place, condition: Condition | undefined) => {
  if (condition === undefined) return true

  return condition.match === "all"
    ? condition.tests.every((test) => holds(place, test))
    : condition.tests.some((test) => holds(place, test))
}

const localized = (text: LocalizedText, { language }: Context) =>
  language === "en" ? (text.en ?? text.id) : text.id

const fieldText = (
  place: Place,
  path: string,
  format: FieldFormat | undefined,
  context: Context,
) => {
  const field = fieldAt(place.fields, path)

  if (context.names && field !== undefined) return `{${localized(field.label, context)}}`
  const value = textAt(place, path)
  const type = field?.type

  if (value === "" || type === undefined || type === "group" || type === "list") return ""

  return formatValue(value, format ?? defaultFormat(type), context)
}

const resolveRun = (run: Run, place: Place, context: Context): ResolvedRun => {
  const { bold, italic, underline, color } = run

  const look = {
    ...(bold === undefined ? undefined : { bold }),
    ...(italic === undefined ? undefined : { italic }),
    ...(underline === undefined ? undefined : { underline }),
    ...(color === undefined ? undefined : { color }),
  }

  if ("page" in run) return { page: run.page, ...look }

  return {
    text:
      "text" in run
        ? localized(run.text, context)
        : fieldText(place, run.field, run.format, context),
    ...look,
  }
}

const resolveRuns = (runs: ReadonlyArray<Run>, place: Place, context: Context) => {
  const resolved = runs.map((run) => resolveRun(run, place, context))

  // The engine joins the runs, so an empty text is one empty run.
  return resolved.length === 0 ? [{ text: "" }] : resolved
}

const words = (text: LocalizedText, context: Context): ReadonlyArray<ResolvedRun> => [
  { text: localized(text, context) },
]

const styleOf = (node: TemplateNode, context: Context): TextStyle => ({
  ...context.base,
  ...(node.style === undefined ? undefined : context.styles.get(node.style)),
  ...node.text,
})

const resolveBox = (box: Box | undefined) =>
  box === undefined
    ? {}
    : {
        fill: box.fill ?? null,
        border: box.border ?? null,
        radius: box.radius ?? 0,
        padding: box.padding ?? null,
      }

/** An amount of the carried line, written as every other amount of the document. */
const carryFormat = (context: Context) => ({
  prefix: "",
  suffix: "",
  decimals: 2,
  group: context.language === "id" ? "." : ",",
  decimal: context.language === "id" ? "," : ".",
})

const subtotalRow = (
  { label, field }: { readonly label: LocalizedText; readonly field: string },
  items: ReadonlyArray<Place>,
  context: Context,
) => {
  const sum = sumDecimals(items.map((item) => textAt(item, field)))

  return {
    kind: "subtotal",
    label: words(label, context),
    value: [{ text: formatValue(sum, { kind: "money", currency: "none", decimals: 2 }, context) }],
  }
}

/** Items with the same value beside each other, in the order they came. */
const groupsOf = (items: ReadonlyArray<Place>, field: string) => {
  const groups: Place[][] = []
  let current: string | undefined

  for (const item of items) {
    const key = textAt(item, field)

    if (key !== current) groups.push([])
    current = key
    groups.at(-1)!.push(item)
  }

  return groups
}

const itemRow = (node: TableOf, columns: TableOf["columns"], item: Place, context: Context) => {
  const note = node.note === undefined ? [] : resolveRuns(node.note, item, context)

  return {
    kind: "row",
    cells: columns.map((column) => resolveRuns(column.runs, item, context)),
    // A note without words takes no line.
    note: note.some((run) => run.text !== undefined && run.text.trim() !== "") ? note : null,
    carry: node.carry === undefined ? null : textAt(item, node.carry.field) || "0",
  }
}

const tableRows = (
  node: TableOf,
  columns: TableOf["columns"],
  items: ReadonlyArray<Place>,
  context: Context,
): ReadonlyArray<object> => {
  const { group } = node

  const rowsOf = (some: ReadonlyArray<Place>) =>
    some.map((item) => itemRow(node, columns, item, context))

  if (group === undefined) return rowsOf(items)

  return groupsOf(items, group.field).flatMap((some) => [
    { kind: "group", label: resolveRuns(group.runs, some[0]!, context) },
    ...rowsOf(some),
    ...(group.subtotal === undefined ? [] : [subtotalRow(group.subtotal, some, context)]),
  ])
}

const totalRows = (node: TableOf, place: Place, context: Context) =>
  (node.totals ?? []).flatMap((total) =>
    prints(place, total.when)
      ? {
          kind: "total",
          label: words(total.label, context),
          value: [{ text: fieldText(place, total.field, total.format, context) }],
        }
      : [],
  )

const carryOf = (carry: NonNullable<TableOf["carry"]>, style: TextStyle, context: Context) => ({
  forward: localized(carry.forward, context),
  brought: localized(carry.brought, context),
  format: carryFormat(context),
  style: { ...style, italic: true },
})

const resolveTable = (node: TableOf, place: Place, context: Context, instance: string) => {
  const style = styleOf(node, context)
  const columns = node.columns.filter((column) => prints(place, column.when))
  const items = listAt(place, node.list)

  return {
    instance,
    columns: columns.map((column) => ({
      width: column.width,
      header: words(column.header, context),
      style: { ...style, ...column.text },
      headerStyle: {
        ...style,
        bold: true,
        ...node.header?.text,
        align: column.text?.align ?? style.align,
      },
    })),
    header: node.header !== undefined,
    repeatHeader: node.header?.repeat ?? false,
    headerBox: resolveBox(node.header?.box),
    lines: node.lines,
    stripe: node.stripe ?? null,
    cellPadding: node.padding,
    splitRows: node.splitRows ?? false,
    noteStyle: { ...style, italic: true, size: Math.max(4, style.size - 1) },
    groupStyle: { ...style, bold: true, align: "start" },
    totalStyle: { ...style, bold: true },
    rows: [
      ...tableRows(node, columns, items, context),
      ...(items.length === 0 ? [] : totalRows(node, place, context)),
    ],
    empty: words(node.empty ?? { id: "" }, context),
    ...(node.carry === undefined ? undefined : { carry: carryOf(node.carry, style, context) }),
  }
}

type Leaf = Exclude<TemplateNode, { readonly kind: "group" }>

interface Seen {
  readonly place: Place
  readonly context: Context
  readonly instance: string
  readonly style: TextStyle
}

type LeafResolvers = {
  readonly [Kind in Leaf["kind"]]: (
    node: Extract<Leaf, { readonly kind: Kind }>,
    seen: Seen,
  ) => object
}

/** What each kind adds to the parts every node has, such as its `width` in a row; no name is used twice. */
const leaves: LeafResolvers = {
  text: (node, { place, context }) => ({ runs: resolveRuns(node.runs, place, context) }),
  field: (node, { place, context, style }) => ({
    label: words(node.label, context),
    labelAt: node.labelAt,
    labelWidth: node.labelWidth ?? 30,
    labelStyle: { ...style, bold: false, ...node.labelText },
    value: [{ text: fieldText(place, node.field, node.format, context) }],
  }),
  image: (node, { context }) => ({
    image: node.image ?? null,
    wide: node.wide,
    high: node.high,
    fit: node.fit,
    align: node.align ?? "start",
    alt: localized(node.alt, context),
  }),
  barcode: (node, { place }) => {
    const value = textAt(place, node.field)

    return {
      symbology: node.symbology,
      value,
      wide: node.wide,
      high: node.high,
      align: node.align ?? "start",
      ...(node.caption === true ? { caption: value } : undefined),
    }
  },
  line: (node) => ({ stroke: node.stroke, vertical: node.vertical ?? false }),
  ellipse: (node) => ({ stroke: node.stroke ?? null, fill: node.fill ?? null }),
  space: (node) => ({ height: node.high }),
  signature: (node, { place, context }) => ({
    role: resolveRuns(node.role, place, context),
    name: resolveRuns(node.signer, place, context),
    space: node.space,
  }),
  table: (node, { place, context, instance }) => resolveTable(node, place, context, instance),
  page_break: () => ({}),
}

const resolveLeaf = <Kind extends Leaf["kind"]>(
  node: Extract<Leaf, { readonly kind: Kind }> & { readonly kind: Kind },
  seen: Seen,
) => leaves[node.kind](node, seen)

const resolvePlacement = (at: TemplateNode["at"]) =>
  at === undefined
    ? null
    : {
        x: at.x,
        y: at.y,
        width: at.width,
        height: at.height ?? null,
        rotate: at.rotate ?? 0,
        vertical: at.vertical ?? "top",
      }

const resolveCommon = (node: TemplateNode, context: Context) => ({
  id: node.id,
  kind: node.kind,
  style: styleOf(node, context),
  box: resolveBox(node.box),
  at: resolvePlacement(node.at),
  width: node.width ?? null,
  above: node.above ?? 0,
  below: node.below ?? 0,
  keep: node.keep ?? false,
  keepWithNext: node.keepWithNext ?? false,
  breakBefore: node.breakBefore ?? false,
})

const resolveGroup = (
  node: Extract<TemplateNode, { readonly kind: "group" }>,
  place: Place,
  context: Context,
  instance: string,
) => {
  const places = node.repeat === undefined ? [place] : listAt(place, node.repeat)

  return places.map((inner, index) => ({
    ...resolveCommon(node, context),
    layout: node.layout,
    gap: node.gap ?? 0,
    rowGap: 0,
    columns: node.columns ?? 2,
    height: node.high ?? 0,
    children: resolveNodes(node.children, inner, context, `${instance}/${index}`),
  }))
}

const resolveNode = (
  node: TemplateNode,
  place: Place,
  context: Context,
  instance: string,
): ReadonlyArray<object> => {
  if (node.hidden === true || !prints(place, node.when)) return []

  if (node.kind === "group") return resolveGroup(node, place, context, instance)

  // A code without a value has nothing to encode.
  if (node.kind === "barcode" && textAt(place, node.field) === "") return []
  const seen = { place, context, instance, style: styleOf(node, context) }

  return [{ ...resolveCommon(node, context), ...resolveLeaf(node, seen) }]
}

const resolveNodes = (
  nodes: ReadonlyArray<TemplateNode>,
  place: Place,
  context: Context,
  instance: string,
): ReadonlyArray<object> =>
  nodes.flatMap((node) => resolveNode(node, place, context, `${instance}/${node.id}`))

const resolveSection = (section: Section, place: Place, context: Context) => ({
  page: {
    ...paperOf(section.paper),
    margin: section.paper.margin,
    firstTop: section.paper.firstTop ?? 0,
  },
  gap: section.gap ?? 0,
  masters: section.masters.map((master) => ({
    on: master.on,
    children: resolveNodes(master.children, place, context, master.id),
  })),
  children: resolveNodes(section.children, place, context, section.id),
})

const partyLanguage = (contract: DocumentContract, data: DocumentData): DocumentLanguage => {
  const place: Place = { fields: [contract.fields], data: [data] }

  return contract.language !== undefined && textAt(place, contract.language) === "en" ? "en" : "id"
}

export interface ResolveOptions {
  /** The status its owner prints across every page, such as DRAFT. A template cannot remove it. */
  readonly mark?: LocalizedText
  /** Prints the name of each field in place of its value, for a person who designs the template. */
  readonly names?: boolean
  /** The color of the company that prints; without it, the template's own. */
  readonly accent?: string
}

const colorKeys = new Set(["color", "fill", "stripe"])

/** The template with the color of the company in every place that names it. */
const withAccent = (template: FormTemplate, accent: string): FormTemplate =>
  JSON.parse(JSON.stringify(template), (key, value) =>
    colorKeys.has(key) && value === accentColor ? accent : value,
  )

export const resolveTemplate = (
  contract: DocumentContract,
  source: FormTemplate,
  data: DocumentData,
  options: ResolveOptions = {},
): ResolvedDocument => {
  const template = withAccent(source, options.accent ?? source.accent ?? defaultTextStyle.color)
  const place: Place = { fields: [contract.fields], data: [data] }
  const language = template.language === "party" ? partyLanguage(contract, data) : template.language

  const context: Context = {
    language,
    currency: textAt(place, contract.currency),
    base: { ...defaultTextStyle, ...template.text },
    styles: new Map(template.styles.map((style) => [style.id, style.text])),
    names: options.names === true,
  }

  return {
    title: textAt(place, contract.title),
    author: textAt(place, contract.author),
    language,
    mark: options.mark === undefined ? null : localized(options.mark, context),
    sections: template.sections
      .filter((section) => prints(place, section.when))
      .map((section) => resolveSection(section, place, context)),
  }
}
