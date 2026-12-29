import type { TemplateProblem } from "./check.ts"
import { type DocumentContract, fieldAt, type FieldScope } from "./data-contract.ts"
import {
  accentColor,
  childrenOf,
  defaultTextStyle,
  type FieldFormat,
  type FormTemplate,
  type Placement,
  type Run,
  type TemplateNode,
  type TextStyleChange,
} from "./template.ts"

/**
 * What a printed document must keep readable (ADR-0271): every word stands out from what is behind it,
 * and every number, date, and code that must be read exactly is printed in black.
 */

/** The least contrast of a word, as WCAG 2.2 AA asks for small text. */
const readable = 4.5

/** The least contrast of a value that must be read exactly: black on white or on a light tint. */
const exactContrast = 12

const paper = "#ffffff"

const channels = (color: string) =>
  [1, 3, 5].map((start) => Number.parseInt(color.slice(start, start + 2), 16))

const luminance = (color: string) => {
  const [red = 0, green = 0, blue = 0] = channels(color).map((channel) => {
    const part = channel / 255

    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
  })

  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

/** From 1, the same color, to 21, black on white. */
export const contrastOf = (one: string, other: string) => {
  const [dark = 0, light = 0] = [luminance(one), luminance(other)].toSorted((a, b) => a - b)

  return (light + 0.05) / (dark + 0.05)
}

/** Whether words in this color can be read on white paper, and white words on this color. */
export const isReadableAccent = (color: string) => contrastOf(color, paper) >= readable

const isBlack = (color: string) => Math.max(...channels(color)) <= 0x33

/** A company may choose any readable color later, so a form is checked with the palest one. */
const palestAccent = "#767676"

const solid = (color: string) => (color === accentColor ? palestAccent : color)

type Report = (kind: TemplateProblem["kind"], node: string, detail: string) => void

/** The colors that can be behind a word. */
type Grounds = ReadonlyArray<string>

const right = ({ x, width }: Placement) => x + width

const bottom = ({ y, height }: Placement) => (height === undefined ? Infinity : y + height)

const touches = (one: Placement, other: Placement) =>
  one.x < right(other) && other.x < right(one) && one.y < bottom(other) && other.y < bottom(one)

/** Without a height a node grows, so only its top is known to be inside. */
const covers = (under: Placement, over: Placement) =>
  under.x <= over.x &&
  under.y <= over.y &&
  right(under) >= right(over) &&
  bottom(under) >= (over.height === undefined ? over.y : bottom(over))

const fillOf = (node: TemplateNode) =>
  node.box?.fill ?? (node.kind === "ellipse" ? node.fill : undefined)

/** What is behind a placed node: the filled parts below it, and its parent where they end. */
const groundsAt = (node: TemplateNode, below: ReadonlyArray<TemplateNode>, parent: Grounds) => {
  const { at } = node

  if (at === undefined) return parent

  let grounds = parent

  for (const other of below) {
    const fill = fillOf(other)

    if (fill !== undefined && other.at !== undefined && touches(other.at, at)) {
      grounds = covers(other.at, at) && other.kind !== "ellipse" ? [fill] : [...grounds, fill]
    }
  }

  return grounds
}

type Table = Extract<TemplateNode, { readonly kind: "table" }>

type Field = Extract<TemplateNode, { readonly kind: "field" }>

/** Everything but names and descriptions: amounts, numbers, dates, words of an amount, marked codes. */
const isExact = (scope: FieldScope, path: string, format?: FieldFormat) => {
  const field = fieldAt(scope, path)

  if (field?.type !== "text" && field?.type !== "code") return true

  return field.exact === true || format?.kind === "words"
}

/** The fields inside a list, before those around it. */
const rowsOf = (scope: FieldScope, path: string): FieldScope => {
  const list = fieldAt(scope, path)

  return [list?.type === "list" ? list.fields : [], ...scope]
}

const amountsOf = ({ totals = [], group, carry }: Table) => [
  ...totals.map(({ field }) => field),
  ...[group?.subtotal, carry].flatMap((amount) => amount?.field ?? []),
]

/** Every word a template prints too pale, and every exact value that it prints in a color. */
export const checkLegibility = (
  contract: DocumentContract,
  template: FormTemplate,
): ReadonlyArray<TemplateProblem> => {
  const problems = new Map<string, TemplateProblem>()
  const styles = new Map(template.styles.map((style) => [style.id, style.text]))

  // A color is reported once for a part, also when many of its words have it.
  const report: Report = (kind, node, detail) => {
    problems.set([kind, node, detail].join("\n"), { kind, node, detail })
  }

  const colorOf = (node: TemplateNode, ...changes: ReadonlyArray<TextStyleChange | undefined>) =>
    [
      template.text,
      node.style === undefined ? undefined : styles.get(node.style),
      node.text,
      ...changes,
    ].reduce((color, change) => change?.color ?? color, defaultTextStyle.color)

  const checkWords = (node: string, color: string, grounds: Grounds) => {
    if (grounds.some((ground) => contrastOf(solid(color), solid(ground)) < readable)) {
      report("too_pale", node, color)
    }
  }

  const checkValue = (
    scope: FieldScope,
    node: string,
    path: string,
    color: string,
    grounds: Grounds,
    format?: FieldFormat,
  ) => {
    if (!isExact(scope, path, format)) return checkWords(node, color, grounds)

    const isLight = grounds.every(
      (ground) => contrastOf(solid(color), solid(ground)) >= exactContrast,
    )

    if (!isBlack(solid(color)) || !isLight) report("not_black", node, path)
  }

  const checkRuns = (
    scope: FieldScope,
    node: string,
    runs: ReadonlyArray<Run>,
    color: string,
    grounds: Grounds,
  ) => {
    for (const run of runs) {
      const own = run.color ?? color

      if ("field" in run) checkValue(scope, node, run.field, own, grounds, run.format)
      else if (!("text" in run) || run.text.id.trim() !== "") checkWords(node, own, grounds)
    }
  }

  const checkHeader = (table: Table, grounds: Grounds) => {
    if (table.header === undefined) return
    const { text, box } = table.header
    const behind = box?.fill === undefined ? grounds : [box.fill]

    for (const { id } of table.columns) checkWords(id, colorOf(table, text), behind)
  }

  const checkTable = (table: Table, scope: FieldScope, grounds: Grounds) => {
    const rows = rowsOf(scope, table.list)
    const color = colorOf(table)
    const cells = table.stripe === undefined ? grounds : [...grounds, table.stripe]

    checkHeader(table, grounds)

    for (const column of table.columns) {
      checkRuns(rows, column.id, column.runs, colorOf(table, column.text), cells)
    }

    checkRuns(rows, table.id, table.note ?? [], color, cells)
    checkRuns(rows, table.id, table.group?.runs ?? [], color, grounds)

    for (const field of amountsOf(table)) checkValue(rows, table.id, field, color, grounds)
  }

  const checkField = (node: Field, scope: FieldScope, grounds: Grounds) => {
    if (node.labelAt !== "none") checkWords(node.id, colorOf(node, node.labelText), grounds)
    checkValue(scope, node.id, node.field, colorOf(node), grounds, node.format)
  }

  const checkNode = (node: TemplateNode, scope: FieldScope, behind: Grounds) => {
    const grounds = node.box?.fill === undefined ? behind : [node.box.fill]
    const color = colorOf(node)

    switch (node.kind) {
      case "text":
        return checkRuns(scope, node.id, node.runs, color, grounds)

      case "field":
        return checkField(node, scope, grounds)

      case "signature":
        return checkRuns(scope, node.id, [...node.role, ...node.signer], color, grounds)

      case "table":
        return checkTable(node, scope, grounds)

      case "group": {
        const inside = node.repeat === undefined ? scope : rowsOf(scope, node.repeat)

        return checkNodes(childrenOf(node), inside, grounds)
      }
    }
  }

  const checkNodes = (nodes: ReadonlyArray<TemplateNode>, scope: FieldScope, grounds: Grounds) => {
    for (const [index, node] of nodes.entries()) {
      if (node.hidden !== true) {
        checkNode(node, scope, groundsAt(node, nodes.slice(0, index), grounds))
      }
    }
  }

  for (const { masters, children } of template.sections) {
    for (const nodes of [...masters.map((master) => master.children), children]) {
      checkNodes(nodes, [contract.fields], [paper])
    }
  }

  return [...problems.values()]
}
